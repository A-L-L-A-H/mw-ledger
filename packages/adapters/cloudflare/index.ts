/**
 * ROCK IT @ IT! — Cloudflare Infrastructure Adapters
 * Implements:
 * 1. LedgerStreamDO (SQLite-backed Durable Object for ordered per-stream writes & transactional outbox)
 * 2. R2EvidenceBlobAdapter (R2 bucket adapter for Evidence Vault & sealed ledger segments)
 * 3. CloudflareK2Adapter (Optional K2 public beta mirror, never source of truth)
 */
import type {
  AnalyticsEngineDataset,
  D1Database,
  D1PreparedStatement,
  DurableObjectNamespace,
  DurableObjectState,
  KVNamespace,
  Queue,
  R2Bucket,
  SqlStorage,
} from '@cloudflare/workers-types';
import type {
  ApiKeyRecord,
  AuditLogEntry,
  DynamicRecord,
  EnvironmentConfig,
  EvidenceBlobAdapter,
  EvidenceObject,
  K2Adapter,
  LedgerEvent,
  LedgerStreamSummary,
  MemberRole,
  ModelDefinition,
  ModelMigrationEntry,
  OutboxJob,
  OutboxJobTransition,
  Page,
  PageRequest,
  PlatformRepositories,
  Project,
  ProjectScope,
  ProvenanceEntity,
  ProvenanceRelation,
  SealedSegmentManifest,
  SessionRecord,
  UserAccount,
  VerifiedSealedSegmentManifest,
  WebhookSubscription,
  WorkflowInstance,
  Workspace,
  WorkspaceMembership,
} from '../../contracts';

export interface CloudflareBindings {
  DB: D1Database;
  EVIDENCE_VAULT: R2Bucket;
  LEDGER_STREAM: DurableObjectNamespace;
  LEDGER_OUTBOX: Queue;
  CONFIG_KV: KVNamespace;
  METRICS?: AnalyticsEngineDataset;
  ROCKIT_SESSION_SECRET?: string;
  ROCKIT_SIGNING_PRIVATE_KEY_PEM?: string;
  ROCKIT_SIGNING_KEY_ID?: string;
  BUILD_COMMIT?: string;
  K2_ENABLED?: string;
  K2_ENDPOINT?: string;
  K2_API_TOKEN?: string;
}

async function webCryptoSha256Hex(data: Uint8Array): Promise<string> {
  const buf = new Uint8Array(data).buffer;
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export class R2EvidenceBlobAdapter implements EvidenceBlobAdapter {
  constructor(private readonly bucket: R2Bucket) {}

  async putObject(key: string, data: Uint8Array): Promise<{ sha256: string; size_bytes: number }> {
    const sha256 = await webCryptoSha256Hex(data);
    await this.bucket.put(key, data, {
      customMetadata: { sha256 },
    });
    return { sha256, size_bytes: data.byteLength };
  }

  async getObject(key: string): Promise<Uint8Array | null> {
    const obj = await this.bucket.get(key);
    if (!obj) return null;
    const arr = await obj.arrayBuffer();
    return new Uint8Array(arr);
  }

  async headObject(key: string): Promise<{ exists: boolean; size_bytes?: number }> {
    const head = await this.bucket.head(key);
    if (!head) return { exists: false };
    return { exists: true, size_bytes: head.size };
  }

  async deleteObject(key: string): Promise<void> {
    await this.bucket.delete(key);
  }
}

export class CloudflareK2Adapter implements K2Adapter {
  public readonly enabled: boolean;
  public readonly statusNote: string;

  constructor(private readonly env: Pick<CloudflareBindings, 'K2_ENABLED' | 'K2_ENDPOINT' | 'K2_API_TOKEN'>) {
    this.enabled = env.K2_ENABLED === 'true' && Boolean(env.K2_ENDPOINT);
    this.statusNote = this.enabled
      ? 'Optional K2 public beta mirror active (non-authoritative).'
      : 'K2 adapter disabled; primary ledger persists solely on Durable Objects SQLite, D1, and R2.';
  }

  async mirrorEvent(event: LedgerEvent): Promise<{ mirrored: boolean; reason?: string }> {
    if (!this.enabled || !this.env.K2_ENDPOINT) {
      return { mirrored: false, reason: 'K2 disabled' };
    }
    try {
      const res = await fetch(this.env.K2_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(this.env.K2_API_TOKEN ? { Authorization: `Bearer ${this.env.K2_API_TOKEN}` } : {}),
        },
        body: JSON.stringify({
          event_id: event.event_id,
          stream_id: event.stream_id,
          sequence_number: event.sequence_number,
          event_hash: event.event_hash,
          recorded_at: event.recorded_at,
        }),
      });
      return { mirrored: res.ok, reason: res.ok ? 'mirrored' : `HTTP ${res.status}` };
    } catch {
      return { mirrored: false, reason: 'K2 endpoint unreachable; primary ledger unaffected' };
    }
  }
}

/**
 * SQLite-backed Durable Object for single-writer serialized Raqib–Atid ledger sequencing.
 * Enforces unique event_id, idempotency_key deduplication, monotonic sequence_number,
 * and transactional outbox persistence within SQLite before asynchronous Queue dispatch.
 */
export class LedgerStreamDO {
  private readonly sql: SqlStorage;
  private readonly env: CloudflareBindings;

  constructor(state: DurableObjectState, env: CloudflareBindings) {
    this.sql = state.storage.sql;
    this.env = env;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS stream_events (
        sequence_number INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT NOT NULL UNIQUE,
        idempotency_key TEXT NOT NULL UNIQUE,
        event_hash TEXT NOT NULL,
        previous_hash TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        recorded_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS transactional_outbox (
        outbox_id TEXT PRIMARY KEY,
        event_id TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        dispatched_at TEXT,
        created_at TEXT NOT NULL
      );
    `);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === 'POST' && url.pathname === '/append') {
      const body = (await request.json()) as {
        event_id: string;
        idempotency_key: string;
        event_hash: string;
        previous_hash: string;
        payload_json: string;
        recorded_at: string;
      };

      const existing = this.sql
        .exec('SELECT sequence_number, event_id, event_hash, previous_hash, payload_json, recorded_at FROM stream_events WHERE idempotency_key = ?', body.idempotency_key)
        .toArray();
      if (existing.length > 0) {
        return Response.json({ idempotent_replay: true, row: existing[0] }, { status: 200 });
      }

      const lastRow = this.sql
        .exec('SELECT sequence_number, event_hash FROM stream_events ORDER BY sequence_number DESC LIMIT 1')
        .toArray()[0] as { sequence_number: number; event_hash: string } | undefined;

      const expectedPrevious = lastRow?.event_hash ?? '0'.repeat(64);
      const nextSeq = (lastRow?.sequence_number ?? 0) + 1;

      // Write event + transactional outbox atomically inside Durable Object SQLite
      this.sql.exec(
        'INSERT INTO stream_events (sequence_number, event_id, idempotency_key, event_hash, previous_hash, payload_json, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        nextSeq,
        body.event_id,
        body.idempotency_key,
        body.event_hash,
        expectedPrevious,
        body.payload_json,
        body.recorded_at
      );

      const outboxId = `obx_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
      this.sql.exec(
        'INSERT INTO transactional_outbox (outbox_id, event_id, payload_json, created_at) VALUES (?, ?, ?, ?)',
        outboxId,
        body.event_id,
        body.payload_json,
        body.recorded_at
      );

      // Best-effort async publish to Cloudflare Queue (retries via alarm/sweep if queue call fails)
      if (this.env.LEDGER_OUTBOX) {
        try {
          await this.env.LEDGER_OUTBOX.send({
            outbox_id: outboxId,
            event_id: body.event_id,
            sequence_number: nextSeq,
          });
          this.sql.exec(
            'UPDATE transactional_outbox SET dispatched_at = ? WHERE outbox_id = ?',
            new Date().toISOString(),
            outboxId
          );
        } catch {
          // Outbox row remains undispatched for durable retry
        }
      }

      return Response.json(
        {
          idempotent_replay: false,
          sequence_number: nextSeq,
          previous_hash: expectedPrevious,
          outbox_id: outboxId,
        },
        { status: 201 }
      );
    }

    if (request.method === 'GET' && url.pathname === '/events') {
      const rows = this.sql
        .exec('SELECT sequence_number, event_id, idempotency_key, event_hash, previous_hash, payload_json, recorded_at FROM stream_events ORDER BY sequence_number ASC')
        .toArray();
      return Response.json({ events: rows });
    }

    return new Response('Method Not Allowed', { status: 405 });
  }
}

type UserRow = Omit<UserAccount, 'is_platform_admin'> & { is_platform_admin: number };
type MembershipRow = Omit<WorkspaceMembership, 'role'> & { role: string };
type EnvironmentRow = Omit<EnvironmentConfig, 'k2_mirror_enabled'> & {
  k2_mirror_enabled: number;
};
type ApiKeyRow = Omit<ApiKeyRecord, 'role' | 'scopes'> & {
  role: string;
  scopes_json: string;
};
type ModelRow = Omit<ModelDefinition, 'fields' | 'indexes' | 'permissions'> & {
  fields_json: string;
  indexes_json: string;
  permissions_json: string;
};
type MigrationRow = Omit<ModelMigrationEntry, 'schema_snapshot'> & {
  schema_snapshot_json: string;
};
type RecordRow = Omit<DynamicRecord, 'data'> & { data_json: string };
type LedgerEventRow = Omit<
  LedgerEvent,
  'payload' | 'evidence_references' | 'actor_signature' | 'application_signature' | 'corrects_event_id'
> & {
  payload_json: string;
  evidence_references_json: string;
  actor_signature: string | null;
  application_signature: string | null;
  corrects_event_id: string | null;
};
type SegmentRow = Omit<SealedSegmentManifest, 'verified_archive'> & {
  verified_archive: number;
};
type EvidenceRow = Omit<EvidenceObject, 'linked_event_ids' | 'linked_entity_ids'> & {
  linked_event_ids_json: string;
  linked_entity_ids_json: string;
};
type EntityRow = Omit<ProvenanceEntity, 'is_derived' | 'metadata'> & {
  is_derived: number;
  metadata_json: string;
};
type RelationRow = Omit<ProvenanceRelation, 'is_derived'> & { is_derived: number };
type WebhookRow = Omit<WebhookSubscription, 'event_types' | 'active'> & {
  event_types_json: string;
  active: number;
};
type OutboxRow = Omit<OutboxJob, 'payload'> & { payload_json: string };
type WorkflowRow = Omit<WorkflowInstance, 'steps'> & { steps_json: string };
type AuditRow = AuditLogEntry;

const USER_COLUMNS =
  'user_id, email, display_name, password_hash, password_salt, is_platform_admin, created_at';
const WORKSPACE_COLUMNS =
  'workspace_id, slug, name, description, owner_user_id, created_at';
const MEMBERSHIP_COLUMNS =
  'membership_id, workspace_id, user_id, role, created_at';
const PROJECT_COLUMNS =
  'project_id, workspace_id, slug, name, description, ecosystem_app, created_at';
const ENVIRONMENT_COLUMNS =
  'environment_id, project_id, workspace_id, name, retention_days_default, signing_key_id, k2_mirror_enabled, created_at';
const API_KEY_COLUMNS =
  'api_key_id, workspace_id, project_id, name, prefix, key_hash, role, scopes_json, created_by, created_at, rotated_from_id, revoked_at, last_used_at';
const MODEL_COLUMNS =
  'model_id, workspace_id, project_id, slug, name, description, version, fields_json, indexes_json, permissions_json, created_at, updated_at';
const MIGRATION_COLUMNS =
  'migration_id, model_id, workspace_id, project_id, version, summary, schema_snapshot_json, created_by, created_at';
const RECORD_COLUMNS =
  'record_id, workspace_id, project_id, model_id, model_slug, schema_version, data_json, created_by, created_at, updated_at';
const EVENT_COLUMNS =
  'event_id, tenant_id, project_id, stream_id, sequence_number, event_type, actor_id, source, occurred_at, recorded_at, classification, schema_version, idempotency_key, payload_json, evidence_references_json, previous_hash, event_hash, signature, key_id, attestation_type, actor_signature, application_signature, corrects_event_id';
const SEGMENT_COLUMNS =
  'segment_id, tenant_id, project_id, stream_id, start_sequence, end_sequence, event_count, first_event_hash, last_event_hash, merkle_root, archive_key, archive_sha256, sealed_at, attestation_type, key_id, signature, verified_archive';
const EVIDENCE_COLUMNS =
  'evidence_id, workspace_id, project_id, filename, content_type, size_bytes, sha256, storage_key, retention_policy, retention_until, classification, description, linked_event_ids_json, linked_entity_ids_json, uploaded_by, created_at';
const ENTITY_COLUMNS =
  'entity_id, workspace_id, project_id, kind, name, external_ref, is_derived, metadata_json, created_at';
const RELATION_COLUMNS =
  'relation_id, workspace_id, project_id, from_id, to_id, relation_type, evidence_id, event_id, is_derived, created_at';
const WEBHOOK_COLUMNS =
  'webhook_id, workspace_id, project_id, name, target_url, event_types_json, secret_hint, active, max_retries, created_at';
const OUTBOX_COLUMNS =
  'job_id, workspace_id, project_id, kind, idempotency_key, payload_json, status, attempts, max_attempts, last_error, created_at, updated_at';
const WORKFLOW_COLUMNS =
  'workflow_id, workspace_id, project_id, name, trigger_event_id, status, current_step, steps_json, created_at, updated_at';
const AUDIT_COLUMNS =
  'audit_id, workspace_id, project_id, actor_id, action, resource_type, resource_id, outcome, detail, created_at';

function decodeJson<T>(value: string): T {
  return JSON.parse(value) as T;
}

function sqlBoolean(value: number): boolean {
  return value === 1;
}

function mapUser(row: UserRow): UserAccount {
  return { ...row, is_platform_admin: sqlBoolean(row.is_platform_admin) };
}

function mapMembership(row: MembershipRow): WorkspaceMembership {
  return { ...row, role: row.role as MemberRole };
}

function mapEnvironment(row: EnvironmentRow): EnvironmentConfig {
  return { ...row, k2_mirror_enabled: sqlBoolean(row.k2_mirror_enabled) };
}

function mapApiKey(row: ApiKeyRow): ApiKeyRecord {
  const { scopes_json, ...rest } = row;
  return { ...rest, role: row.role as MemberRole, scopes: decodeJson<string[]>(scopes_json) };
}

function mapModel(row: ModelRow): ModelDefinition {
  const { fields_json, indexes_json, permissions_json, ...rest } = row;
  return {
    ...rest,
    fields: decodeJson<ModelDefinition['fields']>(fields_json),
    indexes: decodeJson<ModelDefinition['indexes']>(indexes_json),
    permissions: decodeJson<ModelDefinition['permissions']>(permissions_json),
  };
}

function mapMigration(row: MigrationRow): ModelMigrationEntry {
  const { schema_snapshot_json, ...rest } = row;
  return { ...rest, schema_snapshot: decodeJson<ModelDefinition>(schema_snapshot_json) };
}

function mapRecord(row: RecordRow): DynamicRecord {
  const { data_json, ...rest } = row;
  return { ...rest, data: decodeJson<Record<string, unknown>>(data_json) };
}

function mapLedgerEvent(row: LedgerEventRow): LedgerEvent {
  const {
    payload_json,
    evidence_references_json,
    actor_signature,
    application_signature,
    corrects_event_id,
    ...rest
  } = row;
  return {
    ...rest,
    payload: decodeJson<Record<string, unknown>>(payload_json),
    evidence_references: decodeJson<string[]>(evidence_references_json),
    ...(actor_signature === null ? {} : { actor_signature }),
    ...(application_signature === null ? {} : { application_signature }),
    ...(corrects_event_id === null ? {} : { corrects_event_id }),
  };
}

function mapSegment(row: SegmentRow): SealedSegmentManifest {
  return { ...row, verified_archive: sqlBoolean(row.verified_archive) };
}

function mapEvidence(row: EvidenceRow): EvidenceObject {
  const { linked_event_ids_json, linked_entity_ids_json, ...rest } = row;
  return {
    ...rest,
    linked_event_ids: decodeJson<string[]>(linked_event_ids_json),
    linked_entity_ids: decodeJson<string[]>(linked_entity_ids_json),
  };
}

function mapEntity(row: EntityRow): ProvenanceEntity {
  const { is_derived, metadata_json, ...rest } = row;
  return {
    ...rest,
    is_derived: sqlBoolean(is_derived),
    metadata: decodeJson<Record<string, unknown>>(metadata_json),
  };
}

function mapRelation(row: RelationRow): ProvenanceRelation {
  return { ...row, is_derived: sqlBoolean(row.is_derived) };
}

function mapWebhook(row: WebhookRow): WebhookSubscription {
  const { event_types_json, active, ...rest } = row;
  return {
    ...rest,
    event_types: decodeJson<string[]>(event_types_json),
    active: sqlBoolean(active),
  };
}

function mapOutboxJob(row: OutboxRow): OutboxJob {
  const { payload_json, ...rest } = row;
  return { ...rest, payload: decodeJson<Record<string, unknown>>(payload_json) };
}

function mapWorkflow(row: WorkflowRow): WorkflowInstance {
  const { steps_json, ...rest } = row;
  return { ...rest, steps: decodeJson<WorkflowInstance['steps']>(steps_json) };
}

function toBool(value: boolean): number {
  return value ? 1 : 0;
}

function prepared(
  db: D1Database,
  sql: string,
  values: unknown[] = []
): D1PreparedStatement {
  return db.prepare(sql).bind(...values);
}

async function selectOne<T>(
  db: D1Database,
  sql: string,
  values: unknown[] = []
): Promise<T | null> {
  return prepared(db, sql, values).first<T>();
}

async function selectMany<T>(
  db: D1Database,
  sql: string,
  values: unknown[] = []
): Promise<T[]> {
  const result = await prepared(db, sql, values).all<T>();
  return result.results;
}

function auditValues(entry: AuditLogEntry): unknown[] {
  return [
    entry.audit_id,
    entry.workspace_id,
    entry.project_id,
    entry.actor_id,
    entry.action,
    entry.resource_type,
    entry.resource_id,
    entry.outcome,
    entry.detail,
    entry.created_at,
  ];
}

function insertAudit(db: D1Database, entry: AuditLogEntry): D1PreparedStatement {
  return prepared(
    db,
    `INSERT INTO audit_logs (${AUDIT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    auditValues(entry)
  );
}

export class D1PlatformRepository implements PlatformRepositories {
  constructor(private readonly db: D1Database) {}

  readonly identity: PlatformRepositories['identity'] = {
    getUserById: async (userId) => {
      const row = await selectOne<UserRow>(
        this.db,
        `SELECT ${USER_COLUMNS} FROM users WHERE user_id = ?`,
        [userId]
      );
      return row ? mapUser(row) : null;
    },
    getUserByEmail: async (normalizedEmail) => {
      const row = await selectOne<UserRow>(
        this.db,
        `SELECT ${USER_COLUMNS} FROM users WHERE email = ?`,
        [normalizedEmail.toLowerCase()]
      );
      return row ? mapUser(row) : null;
    },
    countUsers: async () => {
      const row = await selectOne<{ count: number }>(this.db, 'SELECT COUNT(*) AS count FROM users');
      return row?.count ?? 0;
    },
    getSessionByTokenHash: async (tokenHash) =>
      selectOne<SessionRecord>(
        this.db,
        'SELECT session_id, user_id, token_hash, expires_at, revoked_at, created_at FROM sessions WHERE token_hash = ?',
        [tokenHash]
      ),
    getApiKeyByHash: async (keyHash) => {
      const row = await selectOne<ApiKeyRow>(
        this.db,
        `SELECT ${API_KEY_COLUMNS} FROM api_keys WHERE key_hash = ?`,
        [keyHash]
      );
      return row ? mapApiKey(row) : null;
    },
    getApiKey: async (workspaceId, apiKeyId) => {
      const row = await selectOne<ApiKeyRow>(
        this.db,
        `SELECT ${API_KEY_COLUMNS} FROM api_keys WHERE workspace_id = ? AND api_key_id = ?`,
        [workspaceId, apiKeyId]
      );
      return row ? mapApiKey(row) : null;
    },
    listApiKeys: async (workspaceId, projectId) => {
      const rows = await selectMany<ApiKeyRow>(
        this.db,
        `SELECT ${API_KEY_COLUMNS} FROM api_keys
         WHERE workspace_id = ? AND (? IS NULL OR project_id = ?)
         ORDER BY created_at DESC`,
        [workspaceId, projectId ?? null, projectId ?? null]
      );
      return rows.map(mapApiKey);
    },
  };

  readonly workspaces: PlatformRepositories['workspaces'] = {
    getWorkspace: (workspaceId) =>
      selectOne<Workspace>(
        this.db,
        `SELECT ${WORKSPACE_COLUMNS} FROM workspaces WHERE workspace_id = ?`,
        [workspaceId]
      ),
    getWorkspaceBySlug: (slug) =>
      selectOne<Workspace>(this.db, `SELECT ${WORKSPACE_COLUMNS} FROM workspaces WHERE slug = ?`, [
        slug,
      ]),
    listWorkspacesForUser: async (userId) =>
      selectMany<Workspace & { role: MemberRole }>(
        this.db,
        `SELECT w.workspace_id, w.slug, w.name, w.description, w.owner_user_id, w.created_at,
                m.role
         FROM workspace_memberships AS m
         JOIN workspaces AS w ON w.workspace_id = m.workspace_id
         WHERE m.user_id = ?
         ORDER BY w.created_at`,
        [userId]
      ),
    getMembership: async (workspaceId, userId) => {
      const row = await selectOne<MembershipRow>(
        this.db,
        `SELECT ${MEMBERSHIP_COLUMNS} FROM workspace_memberships
         WHERE workspace_id = ? AND user_id = ?`,
        [workspaceId, userId]
      );
      return row ? mapMembership(row) : null;
    },
  };

  readonly projects: PlatformRepositories['projects'] = {
    getProject: (scope) =>
      selectOne<Project>(
        this.db,
        `SELECT ${PROJECT_COLUMNS} FROM projects
         WHERE workspace_id = ? AND project_id = ?`,
        [scope.workspace_id, scope.project_id]
      ),
    getProjectBySlug: (workspaceId, slug) =>
      selectOne<Project>(
        this.db,
        `SELECT ${PROJECT_COLUMNS} FROM projects WHERE workspace_id = ? AND slug = ?`,
        [workspaceId, slug]
      ),
    listProjects: (workspaceId, projectId) =>
      selectMany<Project>(
        this.db,
        `SELECT ${PROJECT_COLUMNS} FROM projects
         WHERE workspace_id = ? AND (? IS NULL OR project_id = ?)
         ORDER BY created_at`,
        [workspaceId, projectId ?? null, projectId ?? null]
      ),
    listEnvironments: async (scope) => {
      const rows = await selectMany<EnvironmentRow>(
        this.db,
        `SELECT ${ENVIRONMENT_COLUMNS} FROM environments
         WHERE workspace_id = ? AND project_id = ? ORDER BY name`,
        [scope.workspace_id, scope.project_id]
      );
      return rows.map(mapEnvironment);
    },
  };

  readonly models: PlatformRepositories['models'] = {
    getModelById: async (scope, modelId) => {
      const row = await selectOne<ModelRow>(
        this.db,
        `SELECT ${MODEL_COLUMNS} FROM models
         WHERE workspace_id = ? AND project_id = ? AND model_id = ?`,
        [scope.workspace_id, scope.project_id, modelId]
      );
      return row ? mapModel(row) : null;
    },
    getModelBySlug: async (scope, slug) => {
      const row = await selectOne<ModelRow>(
        this.db,
        `SELECT ${MODEL_COLUMNS} FROM models
         WHERE workspace_id = ? AND project_id = ? AND slug = ?`,
        [scope.workspace_id, scope.project_id, slug]
      );
      return row ? mapModel(row) : null;
    },
    listModels: async (scope) => {
      const rows = await selectMany<ModelRow>(
        this.db,
        `SELECT ${MODEL_COLUMNS} FROM models
         WHERE workspace_id = ? AND project_id = ? ORDER BY created_at`,
        [scope.workspace_id, scope.project_id]
      );
      return rows.map(mapModel);
    },
    listMigrations: async (scope) => {
      const rows = await selectMany<MigrationRow>(
        this.db,
        `SELECT ${MIGRATION_COLUMNS} FROM model_migrations
         WHERE workspace_id = ? AND project_id = ? ORDER BY created_at DESC`,
        [scope.workspace_id, scope.project_id]
      );
      return rows.map(mapMigration);
    },
  };

  readonly records: PlatformRepositories['records'] = {
    getRecord: async (scope, modelId, recordId) => {
      const row = await selectOne<RecordRow>(
        this.db,
        `SELECT ${RECORD_COLUMNS} FROM dynamic_records
         WHERE workspace_id = ? AND project_id = ? AND model_id = ? AND record_id = ?`,
        [scope.workspace_id, scope.project_id, modelId, recordId]
      );
      return row ? mapRecord(row) : null;
    },
    queryRecords: async (scope, modelId, query) => {
      const modelRow = await selectOne<ModelRow>(
        this.db,
        `SELECT ${MODEL_COLUMNS} FROM models
         WHERE workspace_id = ? AND project_id = ? AND model_id = ?`,
        [scope.workspace_id, scope.project_id, modelId]
      );
      if (!modelRow) throw new Error('Model does not exist in the requested project.');
      const model = mapModel(modelRow);
      const allowedFields = new Set(model.fields.map((field) => field.name));
      for (const filter of query.filters ?? []) {
        if (!allowedFields.has(filter.field)) {
          throw new Error(`Record filter field '${filter.field}' is not declared on the model.`);
        }
      }
      if (query.sort_by && query.sort_by !== 'created_at' && !allowedFields.has(query.sort_by)) {
        throw new Error(`Record sort field '${query.sort_by}' is not declared on the model.`);
      }

      const conditions = ['workspace_id = ?', 'project_id = ?', 'model_id = ?'];
      const values: unknown[] = [scope.workspace_id, scope.project_id, modelId];
      for (const filter of query.filters ?? []) {
        const path = `$."${filter.field.replaceAll('"', '\\"')}"`;
        const fieldType = model.fields.find((field) => field.name === filter.field)?.type;
        switch (filter.op) {
          case 'eq':
          case 'neq':
            conditions.push(`json_extract(data_json, ?) ${filter.op === 'eq' ? '=' : '!='} ?`);
            values.push(path, filter.value);
            break;
          case 'contains':
            conditions.push(`instr(lower(CAST(json_extract(data_json, ?) AS TEXT)), lower(?)) > 0`);
            values.push(path, String(filter.value));
            break;
          case 'gt':
          case 'lt':
            if (fieldType !== 'number') {
              conditions.push('0');
              break;
            }
            conditions.push(
              `json_type(data_json, ?) IN ('integer', 'real') AND CAST(json_extract(data_json, ?) AS REAL) ${filter.op === 'gt' ? '>' : '<'} ?`
            );
            values.push(path, path, Number(filter.value));
            break;
        }
      }
      const where = conditions.join(' AND ');
      const countRow = await selectOne<{ count: number }>(
        this.db,
        `SELECT COUNT(*) AS count FROM dynamic_records WHERE ${where}`,
        values
      );
      const total = countRow?.count ?? 0;
      const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
      const offset = Math.max(query.offset ?? 0, 0);
      const sortPath =
        query.sort_by && query.sort_by !== 'created_at'
          ? `$."${query.sort_by.replaceAll('"', '\\"')}"`
          : null;
      const orderBy = sortPath
        ? `json_extract(data_json, ?) ${query.sort_dir === 'asc' ? 'ASC' : 'DESC'}`
        : `created_at ${query.sort_dir === 'asc' ? 'ASC' : 'DESC'}`;
      const recordRows = await selectMany<RecordRow>(
        this.db,
        `SELECT ${RECORD_COLUMNS} FROM dynamic_records
         WHERE ${where} ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
        sortPath ? [...values, sortPath, limit, offset] : [...values, limit, offset]
      );
      return { items: recordRows.map(mapRecord), total, limit, offset };
    },
  };

  readonly ledger: PlatformRepositories['ledger'] = {
    getEventByIdempotencyKey: async (scope, streamId, idempotencyKey) => {
      const row = await selectOne<LedgerEventRow>(
        this.db,
        `SELECT ${EVENT_COLUMNS} FROM ledger_events_index
         WHERE tenant_id = ? AND project_id = ? AND stream_id = ? AND idempotency_key = ?`,
        [scope.workspace_id, scope.project_id, streamId, idempotencyKey]
      );
      return row ? mapLedgerEvent(row) : null;
    },
    getEvent: async (scope, eventId) => {
      const row = await selectOne<LedgerEventRow>(
        this.db,
        `SELECT ${EVENT_COLUMNS} FROM ledger_events_index
         WHERE tenant_id = ? AND project_id = ? AND event_id = ?`,
        [scope.workspace_id, scope.project_id, eventId]
      );
      return row ? mapLedgerEvent(row) : null;
    },
    listEvents: async (scope, query = {}) => {
      const conditions = ['tenant_id = ?', 'project_id = ?'];
      const values: unknown[] = [scope.workspace_id, scope.project_id];
      if (query.stream_id !== undefined) {
        conditions.push('stream_id = ?');
        values.push(query.stream_id);
      }
      if (query.classification !== undefined) {
        conditions.push('classification = ?');
        values.push(query.classification);
      }
      const where = conditions.join(' AND ');
      let sql = `SELECT ${EVENT_COLUMNS} FROM ledger_events_index WHERE ${where}`;
      const params = [...values];
      if (query.offset === undefined && query.limit !== undefined) {
        const limit = Math.min(Math.max(query.limit, 1), 200);
        if (query.stream_id !== undefined) {
          sql = `SELECT ${EVENT_COLUMNS} FROM (
            SELECT ${EVENT_COLUMNS} FROM ledger_events_index
            WHERE ${where} ORDER BY sequence_number DESC LIMIT ?
          ) ORDER BY sequence_number ASC`;
          params.push(limit);
        } else {
          sql += ' ORDER BY recorded_at DESC LIMIT ?';
          params.push(limit);
        }
      } else {
        sql += query.stream_id !== undefined
          ? ' ORDER BY sequence_number ASC'
          : ' ORDER BY recorded_at DESC, stream_id ASC, sequence_number ASC';
        if (query.offset !== undefined || query.limit !== undefined) {
          params.push(Math.min(Math.max(query.limit ?? 50, 1), 200));
          params.push(Math.max(query.offset ?? 0, 0));
          sql += ' LIMIT ? OFFSET ?';
        }
      }
      const rows = await selectMany<LedgerEventRow>(this.db, sql, params);
      return rows.map(mapLedgerEvent);
    },
    listStreams: async (scope) => {
      const rows = await selectMany<LedgerStreamSummary>(
        this.db,
        `SELECT events.stream_id, events.event_count, events.latest_sequence,
                latest.event_hash AS latest_hash, latest.recorded_at AS last_recorded_at,
                (SELECT COUNT(*) FROM ledger_sealed_segments AS segments
                 WHERE segments.tenant_id = events.tenant_id
                   AND segments.project_id = events.project_id
                   AND segments.stream_id = events.stream_id) AS sealed_segments
         FROM (
           SELECT tenant_id, project_id, stream_id, COUNT(*) AS event_count,
                  MAX(sequence_number) AS latest_sequence
           FROM ledger_events_index
           WHERE tenant_id = ? AND project_id = ?
           GROUP BY tenant_id, project_id, stream_id
         ) AS events
         JOIN ledger_events_index AS latest
           ON latest.tenant_id = events.tenant_id
          AND latest.project_id = events.project_id
          AND latest.stream_id = events.stream_id
          AND latest.sequence_number = events.latest_sequence
         ORDER BY latest.recorded_at DESC`,
        [scope.workspace_id, scope.project_id]
      );
      return rows;
    },
    getSegment: async (scope, segmentId) => {
      const row = await selectOne<SegmentRow>(
        this.db,
        `SELECT ${SEGMENT_COLUMNS} FROM ledger_sealed_segments
         WHERE tenant_id = ? AND project_id = ? AND segment_id = ?`,
        [scope.workspace_id, scope.project_id, segmentId]
      );
      return row ? mapSegment(row) : null;
    },
    listSegments: async (scope, streamId) => {
      const rows = await selectMany<SegmentRow>(
        this.db,
        `SELECT ${SEGMENT_COLUMNS} FROM ledger_sealed_segments
         WHERE tenant_id = ? AND project_id = ? AND (? IS NULL OR stream_id = ?)
         ORDER BY sealed_at DESC`,
        [scope.workspace_id, scope.project_id, streamId ?? null, streamId ?? null]
      );
      return rows.map(mapSegment);
    },
  };

  readonly evidence: PlatformRepositories['evidence'] = {
    getEvidence: async (scope, evidenceId) => {
      const row = await selectOne<EvidenceRow>(
        this.db,
        `SELECT ${EVIDENCE_COLUMNS} FROM evidence_objects
         WHERE workspace_id = ? AND project_id = ? AND evidence_id = ?`,
        [scope.workspace_id, scope.project_id, evidenceId]
      );
      return row ? mapEvidence(row) : null;
    },
    listEvidence: async (scope) => {
      const rows = await selectMany<EvidenceRow>(
        this.db,
        `SELECT ${EVIDENCE_COLUMNS} FROM evidence_objects
         WHERE workspace_id = ? AND project_id = ? ORDER BY created_at DESC`,
        [scope.workspace_id, scope.project_id]
      );
      return rows.map(mapEvidence);
    },
  };

  readonly provenance: PlatformRepositories['provenance'] = {
    listEntities: async (scope) => {
      const rows = await selectMany<EntityRow>(
        this.db,
        `SELECT ${ENTITY_COLUMNS} FROM provenance_entities
         WHERE workspace_id = ? AND project_id = ?`,
        [scope.workspace_id, scope.project_id]
      );
      return rows.map(mapEntity);
    },
    listRelations: async (scope) => {
      const rows = await selectMany<RelationRow>(
        this.db,
        `SELECT ${RELATION_COLUMNS} FROM provenance_relations
         WHERE workspace_id = ? AND project_id = ?`,
        [scope.workspace_id, scope.project_id]
      );
      return rows.map(mapRelation);
    },
  };

  readonly automation: PlatformRepositories['automation'] = {
    getWebhook: async (scope, webhookId) => {
      const row = await selectOne<WebhookRow>(
        this.db,
        `SELECT ${WEBHOOK_COLUMNS} FROM webhooks
         WHERE workspace_id = ? AND project_id = ? AND webhook_id = ?`,
        [scope.workspace_id, scope.project_id, webhookId]
      );
      return row ? mapWebhook(row) : null;
    },
    listWebhooks: async (scope) => {
      const rows = await selectMany<WebhookRow>(
        this.db,
        `SELECT ${WEBHOOK_COLUMNS} FROM webhooks
         WHERE workspace_id = ? AND project_id = ? ORDER BY created_at`,
        [scope.workspace_id, scope.project_id]
      );
      return rows.map(mapWebhook);
    },
    getOutboxJob: async (scope, jobId) => {
      const row = await selectOne<OutboxRow>(
        this.db,
        `SELECT ${OUTBOX_COLUMNS} FROM outbox_jobs
         WHERE workspace_id = ? AND project_id = ? AND job_id = ?`,
        [scope.workspace_id, scope.project_id, jobId]
      );
      return row ? mapOutboxJob(row) : null;
    },
    listOutboxJobs: async (scope) => {
      const rows = await selectMany<OutboxRow>(
        this.db,
        `SELECT ${OUTBOX_COLUMNS} FROM outbox_jobs
         WHERE workspace_id = ? AND project_id = ? ORDER BY updated_at DESC`,
        [scope.workspace_id, scope.project_id]
      );
      return rows.map(mapOutboxJob);
    },
    getWorkflow: async (scope, workflowId) => {
      const row = await selectOne<WorkflowRow>(
        this.db,
        `SELECT ${WORKFLOW_COLUMNS} FROM workflows
         WHERE workspace_id = ? AND project_id = ? AND workflow_id = ?`,
        [scope.workspace_id, scope.project_id, workflowId]
      );
      return row ? mapWorkflow(row) : null;
    },
    listWorkflows: async (scope) => {
      const rows = await selectMany<WorkflowRow>(
        this.db,
        `SELECT ${WORKFLOW_COLUMNS} FROM workflows
         WHERE workspace_id = ? AND project_id = ? ORDER BY updated_at DESC`,
        [scope.workspace_id, scope.project_id]
      );
      return rows.map(mapWorkflow);
    },
  };

  readonly audit: PlatformRepositories['audit'] = {
    listAuditLogs: async (
      scope: { workspace_id: string; project_id?: string },
      page: PageRequest = {}
    ): Promise<Page<AuditLogEntry>> => {
      const limit = Math.min(Math.max(page.limit ?? 50, 1), 200);
      const offset = Math.max(page.offset ?? 0, 0);
      const projectCondition =
        scope.project_id === undefined
          ? ''
          : ' AND (project_id IS NULL OR project_id = ?)';
      const values =
        scope.project_id === undefined
          ? [scope.workspace_id]
          : [scope.workspace_id, scope.project_id];
      const countRow = await selectOne<{ count: number }>(
        this.db,
        `SELECT COUNT(*) AS count FROM audit_logs
         WHERE workspace_id = ?${projectCondition}`,
        values
      );
      const rows = await selectMany<AuditRow>(
        this.db,
        `SELECT ${AUDIT_COLUMNS} FROM audit_logs
         WHERE workspace_id = ?${projectCondition}
         ORDER BY created_at DESC LIMIT ? OFFSET ?`,
        [...values, limit, offset]
      );
      return { items: rows, total: countRow?.count ?? 0, limit, offset };
    },
  };

  readonly analytics: PlatformRepositories['analytics'] = {
    getProjectSnapshot: async (scope) => {
      const values = [scope.workspace_id, scope.project_id];
      const row = await selectOne<{
        models: number;
        records: number;
        streams: number;
        ledger_events: number;
        sealed_segments: number;
        evidence_objects: number;
        storage_bytes: number;
        webhooks: number;
        outbox_pending: number;
        outbox_delivered: number;
        outbox_dead_letter: number;
        workflows_pending_approval: number;
        audit_events: number;
      }>(
        this.db,
        `SELECT
          (SELECT COUNT(*) FROM models WHERE workspace_id = ? AND project_id = ?) AS models,
          (SELECT COUNT(*) FROM dynamic_records WHERE workspace_id = ? AND project_id = ?) AS records,
          (SELECT COUNT(DISTINCT stream_id) FROM ledger_events_index WHERE tenant_id = ? AND project_id = ?) AS streams,
          (SELECT COUNT(*) FROM ledger_events_index WHERE tenant_id = ? AND project_id = ?) AS ledger_events,
          (SELECT COUNT(*) FROM ledger_sealed_segments WHERE tenant_id = ? AND project_id = ?) AS sealed_segments,
          (SELECT COUNT(*) FROM evidence_objects WHERE workspace_id = ? AND project_id = ?) AS evidence_objects,
          (SELECT COALESCE(SUM(size_bytes), 0) FROM evidence_objects WHERE workspace_id = ? AND project_id = ?) AS storage_bytes,
          (SELECT COUNT(*) FROM webhooks WHERE workspace_id = ? AND project_id = ?) AS webhooks,
          (SELECT COUNT(*) FROM outbox_jobs WHERE workspace_id = ? AND project_id = ? AND status IN ('pending', 'retrying')) AS outbox_pending,
          (SELECT COUNT(*) FROM outbox_jobs WHERE workspace_id = ? AND project_id = ? AND status = 'delivered') AS outbox_delivered,
          (SELECT COUNT(*) FROM outbox_jobs WHERE workspace_id = ? AND project_id = ? AND status = 'dead_letter') AS outbox_dead_letter,
          (SELECT COUNT(*) FROM workflows WHERE workspace_id = ? AND project_id = ? AND status = 'pending_approval') AS workflows_pending_approval,
          (SELECT COUNT(*) FROM audit_logs WHERE workspace_id = ? AND (project_id IS NULL OR project_id = ?)) AS audit_events`,
        Array.from({ length: 13 }, () => values).flat()
      );
      const classificationRows = await selectMany<{
        classification: LedgerEvent['classification'];
        count: number;
      }>(
        this.db,
        `SELECT classification, COUNT(*) AS count FROM ledger_events_index
         WHERE tenant_id = ? AND project_id = ? GROUP BY classification`,
        values
      );
      const eventsByClassification: Partial<Record<LedgerEvent['classification'], number>> = {};
      for (const item of classificationRows) {
        eventsByClassification[item.classification] = item.count;
      }
      return {
        models: row?.models ?? 0,
        records: row?.records ?? 0,
        streams: row?.streams ?? 0,
        ledger_events: row?.ledger_events ?? 0,
        sealed_segments: row?.sealed_segments ?? 0,
        evidence_objects: row?.evidence_objects ?? 0,
        storage_bytes: row?.storage_bytes ?? 0,
        webhooks: row?.webhooks ?? 0,
        outbox_pending: row?.outbox_pending ?? 0,
        outbox_delivered: row?.outbox_delivered ?? 0,
        outbox_dead_letter: row?.outbox_dead_letter ?? 0,
        workflows_pending_approval: row?.workflows_pending_approval ?? 0,
        audit_events: row?.audit_events ?? 0,
        events_by_classification: eventsByClassification,
      };
    },
  };

  readonly transactions: PlatformRepositories['transactions'] = {
    createFirstAdmin: async (user, audit) => {
      if (!user.is_platform_admin) throw new Error('The first account must be a platform admin.');
      const results = await this.db.batch([
        prepared(
          this.db,
          `INSERT INTO users (${USER_COLUMNS})
           SELECT ?, ?, ?, ?, ?, 1, ?
           WHERE NOT EXISTS (SELECT 1 FROM users)`,
          [
            user.user_id,
            user.email.toLowerCase(),
            user.display_name,
            user.password_hash,
            user.password_salt,
            user.created_at,
          ]
        ),
        prepared(
          this.db,
          `INSERT INTO audit_logs (${AUDIT_COLUMNS})
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
           WHERE changes() = 1`,
          auditValues(audit)
        ),
      ]);
      return results[0]?.meta.changes === 1 ? 'created' : 'already_initialized';
    },
    createUserWithAudit: async (user, audit) => {
      await this.db.batch([
        prepared(
          this.db,
          `INSERT INTO users (${USER_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            user.user_id,
            user.email.toLowerCase(),
            user.display_name,
            user.password_hash,
            user.password_salt,
            toBool(user.is_platform_admin),
            user.created_at,
          ]
        ),
        insertAudit(this.db, audit),
      ]);
    },
    createSession: async (session) => {
      await prepared(
        this.db,
        `INSERT INTO sessions
         (session_id, user_id, token_hash, expires_at, revoked_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          session.session_id,
          session.user_id,
          session.token_hash,
          session.expires_at,
          session.revoked_at,
          session.created_at,
        ]
      ).run();
    },
    revokeSession: async (userId, sessionId, revokedAt) => {
      const result = await prepared(
        this.db,
        `UPDATE sessions SET revoked_at = ?
         WHERE user_id = ? AND session_id = ? AND revoked_at IS NULL`,
        [revokedAt, userId, sessionId]
      ).run();
      return result.meta.changes === 1;
    },
    createApiKeyWithAudit: async ({ apiKey, revokeApiKeyId, audit }) => {
      if (apiKey.project_id !== null) {
        const project = await selectOne<{ project_id: string }>(
          this.db,
          `SELECT project_id FROM projects
           WHERE workspace_id = ? AND project_id = ?`,
          [apiKey.workspace_id, apiKey.project_id]
        );
        if (!project) throw new Error('API key project is outside its workspace.');
      }
      const statements: D1PreparedStatement[] = [];
      if (revokeApiKeyId) {
        statements.push(
          prepared(
            this.db,
            `UPDATE api_keys SET revoked_at = ?
             WHERE workspace_id = ? AND api_key_id = ? AND revoked_at IS NULL`,
            [apiKey.created_at, apiKey.workspace_id, revokeApiKeyId]
          )
        );
      }
      statements.push(
        prepared(
          this.db,
          `INSERT INTO api_keys (${API_KEY_COLUMNS})
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            apiKey.api_key_id,
            apiKey.workspace_id,
            apiKey.project_id,
            apiKey.name,
            apiKey.prefix,
            apiKey.key_hash,
            apiKey.role,
            JSON.stringify(apiKey.scopes),
            apiKey.created_by,
            apiKey.created_at,
            apiKey.rotated_from_id,
            apiKey.revoked_at,
            apiKey.last_used_at,
          ]
        ),
        insertAudit(this.db, audit)
      );
      await this.db.batch(statements);
    },
    touchApiKey: async (workspaceId, apiKeyId, usedAt) => {
      const result = await prepared(
        this.db,
        `UPDATE api_keys SET last_used_at = ?
         WHERE workspace_id = ? AND api_key_id = ? AND revoked_at IS NULL`,
        [usedAt, workspaceId, apiKeyId]
      ).run();
      return result.meta.changes === 1;
    },
    revokeApiKeyWithAudit: async ({ workspaceId, apiKeyId, revokedAt, audit }) => {
      const results = await this.db.batch([
        prepared(
          this.db,
          `UPDATE api_keys SET revoked_at = ?
           WHERE workspace_id = ? AND api_key_id = ?`,
          [revokedAt, workspaceId, apiKeyId]
        ),
        prepared(
          this.db,
          `INSERT INTO audit_logs (${AUDIT_COLUMNS})
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
           WHERE changes() = 1`,
          auditValues(audit)
        ),
      ]);
      if (results[0]?.meta.changes !== 1) return null;
      const row = await selectOne<ApiKeyRow>(
        this.db,
        `SELECT ${API_KEY_COLUMNS} FROM api_keys
         WHERE workspace_id = ? AND api_key_id = ?`,
        [workspaceId, apiKeyId]
      );
      return row ? mapApiKey(row) : null;
    },
    createWorkspaceWithOwner: async ({ workspace, ownerMembership }) => {
      if (
        workspace.owner_user_id !== ownerMembership.user_id ||
        ownerMembership.role !== 'owner' ||
        ownerMembership.workspace_id !== workspace.workspace_id
      ) {
        throw new Error('Workspace owner and owner membership must match.');
      }
      await this.db.batch([
        prepared(
          this.db,
          `INSERT INTO workspaces (${WORKSPACE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?)`,
          [
            workspace.workspace_id,
            workspace.slug,
            workspace.name,
            workspace.description,
            workspace.owner_user_id,
            workspace.created_at,
          ]
        ),
        prepared(
          this.db,
          `INSERT INTO workspace_memberships (${MEMBERSHIP_COLUMNS})
           VALUES (?, ?, ?, ?, ?)`,
          [
            ownerMembership.membership_id,
            ownerMembership.workspace_id,
            ownerMembership.user_id,
            ownerMembership.role,
            ownerMembership.created_at,
          ]
        ),
      ]);
    },
    upsertMembership: async (membership) => {
      await prepared(
        this.db,
        `INSERT INTO workspace_memberships (${MEMBERSHIP_COLUMNS})
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(workspace_id, user_id) DO UPDATE SET role = excluded.role`,
        [
          membership.membership_id,
          membership.workspace_id,
          membership.user_id,
          membership.role,
          membership.created_at,
        ]
      ).run();
      const row = await selectOne<MembershipRow>(
        this.db,
        `SELECT ${MEMBERSHIP_COLUMNS} FROM workspace_memberships
         WHERE workspace_id = ? AND user_id = ?`,
        [membership.workspace_id, membership.user_id]
      );
      if (!row) throw new Error('Membership upsert did not persist a row.');
      return mapMembership(row);
    },
    createProjectWithEnvironments: async ({ project, environments }) => {
      const names = new Set<string>();
      for (const environment of environments) {
        if (
          environment.workspace_id !== project.workspace_id ||
          environment.project_id !== project.project_id ||
          names.has(environment.name)
        ) {
          throw new Error('Project environments must have matching scope and unique names.');
        }
        names.add(environment.name);
      }
      const statements = [
        prepared(
          this.db,
          `INSERT INTO projects (${PROJECT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            project.project_id,
            project.workspace_id,
            project.slug,
            project.name,
            project.description,
            project.ecosystem_app,
            project.created_at,
          ]
        ),
        ...environments.map((environment) =>
          prepared(
            this.db,
            `INSERT INTO environments (${ENVIRONMENT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              environment.environment_id,
              environment.project_id,
              environment.workspace_id,
              environment.name,
              environment.retention_days_default,
              environment.signing_key_id,
              toBool(environment.k2_mirror_enabled),
              environment.created_at,
            ]
          )
        ),
      ];
      await this.db.batch(statements);
    },
    createModelWithMigration: async ({ model, migration }) => {
      this.assertModelMigrationPair(model, migration);
      const results = await this.db.batch([
        this.insertModel(model),
        this.insertModelMigrationAfterPreviousWrite(migration),
      ]);
      if (results[0]?.meta.changes !== 1 || results[1]?.meta.changes !== 1) {
        throw new Error('Model project does not exist in the requested workspace.');
      }
    },
    updateModelWithMigration: async ({ model, migration }) => {
      this.assertModelMigrationPair(model, migration);
      const results = await this.db.batch([
        prepared(
          this.db,
          `UPDATE models SET slug = ?, name = ?, description = ?, version = ?,
             fields_json = ?, indexes_json = ?, permissions_json = ?, updated_at = ?
           WHERE workspace_id = ? AND project_id = ? AND model_id = ? AND version = ?`,
          [
            model.slug,
            model.name,
            model.description,
            model.version,
            JSON.stringify(model.fields),
            JSON.stringify(model.indexes),
            JSON.stringify(model.permissions),
            model.updated_at,
            model.workspace_id,
            model.project_id,
            model.model_id,
            model.version - 1,
          ]
        ),
        prepared(
          this.db,
          `INSERT INTO model_migrations (${MIGRATION_COLUMNS})
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() = 1`,
          [
            migration.migration_id,
            migration.model_id,
            migration.workspace_id,
            migration.project_id,
            migration.version,
            migration.summary,
            JSON.stringify(migration.schema_snapshot),
            migration.created_by,
            migration.created_at,
          ]
        ),
      ]);
      if (results[0]?.meta.changes !== 1 || results[1]?.meta.changes !== 1) {
        throw new Error('Model update version is stale or model does not exist in the requested project.');
      }
    },
    createRecord: async (record) => {
      const guard = await this.recordUniqueGuard(record, record.record_id);
      const result = await prepared(
        this.db,
        `INSERT INTO dynamic_records (${RECORD_COLUMNS})
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE ${guard.condition}`,
        [
          record.record_id,
          record.workspace_id,
          record.project_id,
          record.model_id,
          record.model_slug,
          record.schema_version,
          JSON.stringify(record.data),
          record.created_by,
          record.created_at,
          record.updated_at,
          ...guard.values,
        ]
      ).run();
      if (result.meta.changes !== 1) {
        throw new Error('Record model does not exist or a unique model field already exists.');
      }
    },
    updateRecord: async (record) => {
      const guard = await this.recordUniqueGuard(record, record.record_id);
      const result = await prepared(
        this.db,
        `UPDATE dynamic_records SET model_slug = ?, schema_version = ?, data_json = ?,
           created_by = ?, created_at = ?, updated_at = ?
         WHERE workspace_id = ? AND project_id = ? AND model_id = ? AND record_id = ?
           AND ${guard.condition}`,
        [
          record.model_slug,
          record.schema_version,
          JSON.stringify(record.data),
          record.created_by,
          record.created_at,
          record.updated_at,
          record.workspace_id,
          record.project_id,
          record.model_id,
          record.record_id,
          ...guard.values,
        ]
      ).run();
      if (result.meta.changes === 1) return true;
      const exists = await selectOne<{ record_id: string }>(
        this.db,
        `SELECT record_id FROM dynamic_records
         WHERE workspace_id = ? AND project_id = ? AND model_id = ? AND record_id = ?`,
        [record.workspace_id, record.project_id, record.model_id, record.record_id]
      );
      if (!exists) return false;
      throw new Error('A unique model field already exists or the model scope is invalid.');
    },
    deleteRecord: async (scope, modelId, recordId) => {
      const result = await prepared(
        this.db,
        `DELETE FROM dynamic_records
         WHERE workspace_id = ? AND project_id = ? AND model_id = ? AND record_id = ?`,
        [scope.workspace_id, scope.project_id, modelId, recordId]
      ).run();
      return result.meta.changes === 1;
    },
    appendLedgerProjection: async ({ event, linked_evidence_ids, correction_relation, outbox_jobs }) => {
      const existing = await selectOne<LedgerEventRow>(
        this.db,
        `SELECT ${EVENT_COLUMNS} FROM ledger_events_index WHERE event_id = ?`,
        [event.event_id]
      );
      if (existing) {
        const stored = mapLedgerEvent(existing);
        if (
          stored.tenant_id === event.tenant_id &&
          stored.project_id === event.project_id &&
          stored.stream_id === event.stream_id &&
          stored.event_hash === event.event_hash &&
          stored.idempotency_key === event.idempotency_key
        ) {
          return;
        }
        throw new Error('Ledger event identifier conflicts with an existing event.');
      }

      const project = await selectOne<{ project_id: string }>(
        this.db,
        `SELECT project_id FROM projects WHERE workspace_id = ? AND project_id = ?`,
        [event.tenant_id, event.project_id]
      );
      if (!project) throw new Error('Project does not exist in the requested workspace.');

      for (const evidenceId of linked_evidence_ids) {
        const evidence = await selectOne<{ evidence_id: string }>(
          this.db,
          `SELECT evidence_id FROM evidence_objects
           WHERE workspace_id = ? AND project_id = ? AND evidence_id = ?`,
          [event.tenant_id, event.project_id, evidenceId]
        );
        if (!evidence) throw new Error('Ledger evidence reference is outside the event scope.');
      }

      if (correction_relation) {
        if (
          correction_relation.workspace_id !== event.tenant_id ||
          correction_relation.project_id !== event.project_id ||
          correction_relation.from_id !== event.event_id ||
          correction_relation.event_id !== event.event_id ||
          correction_relation.to_id !== event.corrects_event_id
        ) {
          throw new Error('Correction relation is outside the event scope.');
        }
        const target = await selectOne<{ event_id: string }>(
          this.db,
          `SELECT event_id FROM ledger_events_index
           WHERE tenant_id = ? AND project_id = ? AND event_id = ?`,
          [event.tenant_id, event.project_id, correction_relation.to_id]
        );
        if (!target) throw new Error('Correction target does not exist in the event scope.');
      }

      for (const job of outbox_jobs) {
        if (job.workspace_id !== event.tenant_id || job.project_id !== event.project_id) {
          throw new Error('Ledger outbox job is outside the event scope.');
        }
      }

      const statements: D1PreparedStatement[] = [
        prepared(
          this.db,
          `INSERT INTO ledger_events_index (${EVENT_COLUMNS})
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            event.event_id,
            event.tenant_id,
            event.project_id,
            event.stream_id,
            event.sequence_number,
            event.event_type,
            event.actor_id,
            event.source,
            event.occurred_at,
            event.recorded_at,
            event.classification,
            event.schema_version,
            event.idempotency_key,
            JSON.stringify(event.payload),
            JSON.stringify(event.evidence_references),
            event.previous_hash,
            event.event_hash,
            event.signature,
            event.key_id,
            event.attestation_type,
            event.actor_signature ?? null,
            event.application_signature ?? null,
            event.corrects_event_id ?? null,
          ]
        ),
        ...linked_evidence_ids.map((evidenceId) =>
          prepared(
            this.db,
            `UPDATE evidence_objects
             SET linked_event_ids_json = CASE
               WHEN EXISTS (
                 SELECT 1 FROM json_each(linked_event_ids_json) WHERE value = ?
               ) THEN linked_event_ids_json
               ELSE json_insert(linked_event_ids_json, '$[#]', ?)
             END
             WHERE workspace_id = ? AND project_id = ? AND evidence_id = ?`,
            [
              event.event_id,
              event.event_id,
              event.tenant_id,
              event.project_id,
              evidenceId,
            ]
          )
        ),
        ...outbox_jobs.map((job) =>
          prepared(
            this.db,
            `INSERT INTO outbox_jobs (${OUTBOX_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              job.job_id,
              job.workspace_id,
              job.project_id,
              job.kind,
              job.idempotency_key,
              JSON.stringify(job.payload),
              job.status,
              job.attempts,
              job.max_attempts,
              job.last_error,
              job.created_at,
              job.updated_at,
            ]
          )
        ),
      ];
      if (correction_relation) statements.push(this.insertProvenanceRelation(correction_relation));
      await this.db.batch(statements);
    },
    saveVerifiedSegment: async (segment: VerifiedSealedSegmentManifest) => {
      if (
        segment.start_sequence < 1 ||
        segment.end_sequence < segment.start_sequence ||
        segment.event_count !== segment.end_sequence - segment.start_sequence + 1
      ) {
        throw new Error('Verified segment sequence range is invalid.');
      }
      const result = await prepared(
        this.db,
        `INSERT INTO ledger_sealed_segments (${SEGMENT_COLUMNS})
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1
         WHERE EXISTS (
           SELECT 1 FROM projects WHERE workspace_id = ? AND project_id = ?
         )
         AND (
           SELECT COUNT(*) FROM ledger_events_index
           WHERE tenant_id = ? AND project_id = ? AND stream_id = ?
             AND sequence_number BETWEEN ? AND ?
         ) = ?
         AND (
           SELECT event_hash FROM ledger_events_index
           WHERE tenant_id = ? AND project_id = ? AND stream_id = ? AND sequence_number = ?
         ) = ?
         AND (
           SELECT event_hash FROM ledger_events_index
           WHERE tenant_id = ? AND project_id = ? AND stream_id = ? AND sequence_number = ?
         ) = ?
         AND NOT EXISTS (
           SELECT 1 FROM ledger_sealed_segments
           WHERE tenant_id = ? AND project_id = ? AND stream_id = ?
             AND start_sequence <= ? AND end_sequence >= ?
         )`,
        [
          segment.segment_id,
          segment.tenant_id,
          segment.project_id,
          segment.stream_id,
          segment.start_sequence,
          segment.end_sequence,
          segment.event_count,
          segment.first_event_hash,
          segment.last_event_hash,
          segment.merkle_root,
          segment.archive_key,
          segment.archive_sha256,
          segment.sealed_at,
          segment.attestation_type,
          segment.key_id,
          segment.signature,
          segment.tenant_id,
          segment.project_id,
          segment.tenant_id,
          segment.project_id,
          segment.stream_id,
          segment.start_sequence,
          segment.end_sequence,
          segment.event_count,
          segment.tenant_id,
          segment.project_id,
          segment.stream_id,
          segment.start_sequence,
          segment.first_event_hash,
          segment.tenant_id,
          segment.project_id,
          segment.stream_id,
          segment.end_sequence,
          segment.last_event_hash,
          segment.tenant_id,
          segment.project_id,
          segment.stream_id,
          segment.end_sequence,
          segment.start_sequence,
        ]
      ).run();
      if (result.meta.changes !== 1) {
        throw new Error('Verified segment does not match stored events or overlaps an existing segment.');
      }
    },
    createEvidenceMetadata: async (evidence) => {
      const result = await prepared(
        this.db,
        `INSERT INTO evidence_objects (${EVIDENCE_COLUMNS})
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE EXISTS (
           SELECT 1 FROM projects WHERE workspace_id = ? AND project_id = ?
         )`,
        [
          evidence.evidence_id,
          evidence.workspace_id,
          evidence.project_id,
          evidence.filename,
          evidence.content_type,
          evidence.size_bytes,
          evidence.sha256,
          evidence.storage_key,
          evidence.retention_policy,
          evidence.retention_until,
          evidence.classification,
          evidence.description,
          JSON.stringify(evidence.linked_event_ids),
          JSON.stringify(evidence.linked_entity_ids),
          evidence.uploaded_by,
          evidence.created_at,
          evidence.workspace_id,
          evidence.project_id,
        ]
      ).run();
      if (result.meta.changes !== 1) {
        throw new Error('Project does not exist in the requested workspace.');
      }
    },
    createProvenanceEntity: async (entity) => {
      const result = await prepared(
        this.db,
        `INSERT INTO provenance_entities (${ENTITY_COLUMNS})
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE EXISTS (
           SELECT 1 FROM projects WHERE workspace_id = ? AND project_id = ?
         )`,
        [
          entity.entity_id,
          entity.workspace_id,
          entity.project_id,
          entity.kind,
          entity.name,
          entity.external_ref,
          toBool(entity.is_derived),
          JSON.stringify(entity.metadata),
          entity.created_at,
          entity.workspace_id,
          entity.project_id,
        ]
      ).run();
      if (result.meta.changes !== 1) {
        throw new Error('Project does not exist in the requested workspace.');
      }
    },
    createProvenanceRelation: async (relation) => {
      const result = await prepared(
        this.db,
        `INSERT INTO provenance_relations (${RELATION_COLUMNS})
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE EXISTS (
           SELECT 1 FROM provenance_entities
           WHERE workspace_id = ? AND project_id = ? AND entity_id = ?
         )
         AND EXISTS (
           SELECT 1 FROM provenance_entities
           WHERE workspace_id = ? AND project_id = ? AND entity_id = ?
         )
         AND EXISTS (
           SELECT 1 FROM projects WHERE workspace_id = ? AND project_id = ?
         )
         AND (? IS NULL OR EXISTS (
           SELECT 1 FROM evidence_objects
           WHERE workspace_id = ? AND project_id = ? AND evidence_id = ?
         ))
         AND (? IS NULL OR EXISTS (
           SELECT 1 FROM ledger_events_index
           WHERE tenant_id = ? AND project_id = ? AND event_id = ?
         ))`,
        [
          relation.relation_id,
          relation.workspace_id,
          relation.project_id,
          relation.from_id,
          relation.to_id,
          relation.relation_type,
          relation.evidence_id,
          relation.event_id,
          toBool(relation.is_derived),
          relation.created_at,
          relation.workspace_id,
          relation.project_id,
          relation.from_id,
          relation.workspace_id,
          relation.project_id,
          relation.to_id,
          relation.workspace_id,
          relation.project_id,
          relation.evidence_id,
          relation.workspace_id,
          relation.project_id,
          relation.evidence_id,
          relation.event_id,
          relation.workspace_id,
          relation.project_id,
          relation.event_id,
        ]
      ).run();
      if (result.meta.changes !== 1) {
        throw new Error('Provenance references must exist in the requested project.');
      }
    },
    createWebhook: async (webhook) => {
      const result = await prepared(
        this.db,
        `INSERT INTO webhooks (${WEBHOOK_COLUMNS})
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE EXISTS (
           SELECT 1 FROM projects WHERE workspace_id = ? AND project_id = ?
         )`,
        [
          webhook.webhook_id,
          webhook.workspace_id,
          webhook.project_id,
          webhook.name,
          webhook.target_url,
          JSON.stringify(webhook.event_types),
          webhook.secret_hint,
          toBool(webhook.active),
          webhook.max_retries,
          webhook.created_at,
          webhook.workspace_id,
          webhook.project_id,
        ]
      ).run();
      if (result.meta.changes !== 1) {
        throw new Error('Project does not exist in the requested workspace.');
      }
    },
    deleteWebhook: async (scope, webhookId) => {
      const result = await prepared(
        this.db,
        `DELETE FROM webhooks
         WHERE workspace_id = ? AND project_id = ? AND webhook_id = ?`,
        [scope.workspace_id, scope.project_id, webhookId]
      ).run();
      return result.meta.changes === 1;
    },
    enqueueOutboxJob: async (job) => {
      const existing = await selectOne<OutboxRow>(
        this.db,
        `SELECT ${OUTBOX_COLUMNS} FROM outbox_jobs
         WHERE workspace_id = ? AND project_id = ? AND idempotency_key = ?`,
        [job.workspace_id, job.project_id, job.idempotency_key]
      );
      if (existing) return { job: mapOutboxJob(existing), inserted: false };
      const result = await prepared(
        this.db,
        `INSERT INTO outbox_jobs (${OUTBOX_COLUMNS})
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE EXISTS (
           SELECT 1 FROM projects WHERE workspace_id = ? AND project_id = ?
         )
         ON CONFLICT(idempotency_key) DO NOTHING`,
        [
          job.job_id,
          job.workspace_id,
          job.project_id,
          job.kind,
          job.idempotency_key,
          JSON.stringify(job.payload),
          job.status,
          job.attempts,
          job.max_attempts,
          job.last_error,
          job.created_at,
          job.updated_at,
          job.workspace_id,
          job.project_id,
        ]
      ).run();
      if (result.meta.changes === 1) return { job, inserted: true };
      const duplicate = await selectOne<OutboxRow>(
        this.db,
        `SELECT ${OUTBOX_COLUMNS} FROM outbox_jobs
         WHERE workspace_id = ? AND project_id = ? AND idempotency_key = ?`,
        [job.workspace_id, job.project_id, job.idempotency_key]
      );
      if (duplicate) return { job: mapOutboxJob(duplicate), inserted: false };
      throw new Error('Outbox idempotency key conflicts with another resource or project is missing.');
    },
    transitionOutboxJob: async (input: OutboxJobTransition) => {
      if (input.expected_statuses.length === 0) return null;
      const placeholders = input.expected_statuses.map(() => '?').join(', ');
      const row = await prepared(
        this.db,
        `UPDATE outbox_jobs SET status = ?, attempts = ?, last_error = ?, updated_at = ?
         WHERE workspace_id = ? AND project_id = ? AND job_id = ?
           AND status IN (${placeholders})
         RETURNING ${OUTBOX_COLUMNS}`,
        [
          input.status,
          input.attempts,
          input.last_error,
          input.updated_at,
          input.workspace_id,
          input.project_id,
          input.job_id,
          ...input.expected_statuses,
        ]
      ).first<OutboxRow>();
      return row ? mapOutboxJob(row) : null;
    },
    replayOutboxJob: async (scope, jobId, updatedAt) => {
      const row = await prepared(
        this.db,
        `UPDATE outbox_jobs
         SET status = 'pending', attempts = 0, last_error = NULL, updated_at = ?
         WHERE workspace_id = ? AND project_id = ? AND job_id = ?
           AND status IN ('dead_letter', 'retrying')
         RETURNING ${OUTBOX_COLUMNS}`,
        [updatedAt, scope.workspace_id, scope.project_id, jobId]
      ).first<OutboxRow>();
      return row ? mapOutboxJob(row) : null;
    },
    createWorkflow: async (workflow) => {
      const result = await prepared(
        this.db,
        `INSERT INTO workflows (${WORKFLOW_COLUMNS})
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE EXISTS (
           SELECT 1 FROM projects WHERE workspace_id = ? AND project_id = ?
         )
         AND (? IS NULL OR EXISTS (
           SELECT 1 FROM ledger_events_index
           WHERE tenant_id = ? AND project_id = ? AND event_id = ?
         ))`,
        [
          workflow.workflow_id,
          workflow.workspace_id,
          workflow.project_id,
          workflow.name,
          workflow.trigger_event_id,
          workflow.status,
          workflow.current_step,
          JSON.stringify(workflow.steps),
          workflow.created_at,
          workflow.updated_at,
          workflow.workspace_id,
          workflow.project_id,
          workflow.trigger_event_id,
          workflow.workspace_id,
          workflow.project_id,
          workflow.trigger_event_id,
        ]
      ).run();
      if (result.meta.changes !== 1) {
        throw new Error('Workflow project or trigger event is outside the workflow scope.');
      }
    },
    decideWorkflowStep: async (input) => {
      const stored = await selectOne<WorkflowRow>(
        this.db,
        `SELECT ${WORKFLOW_COLUMNS} FROM workflows
         WHERE workspace_id = ? AND project_id = ? AND workflow_id = ?`,
        [input.scope.workspace_id, input.scope.project_id, input.workflowId]
      );
      if (!stored) return null;
      const workflow = mapWorkflow(stored);
      const reviewStep = workflow.steps.find(
        (step) => step.requires_human_approval && step.status === 'pending'
      );
      if (!reviewStep) return null;
      reviewStep.status = input.decision;
      reviewStep.decided_by = input.actorId;
      reviewStep.decided_at = input.decidedAt;
      reviewStep.note = input.note;
      if (input.decision === 'approved') {
        const finalStep = workflow.steps[workflow.steps.length - 1];
        if (finalStep && finalStep.step_id !== reviewStep.step_id) {
          finalStep.status = 'completed';
          finalStep.decided_by = 'system';
          finalStep.decided_at = input.decidedAt;
          finalStep.note = 'Completed after human approval.';
        }
        workflow.status = 'completed';
        workflow.current_step = 'completed';
      } else {
        workflow.status = 'rejected';
        workflow.current_step = reviewStep.step_id;
      }
      workflow.updated_at = input.decidedAt;
      const result = await prepared(
        this.db,
        `UPDATE workflows SET status = ?, current_step = ?, steps_json = ?, updated_at = ?
         WHERE workspace_id = ? AND project_id = ? AND workflow_id = ? AND steps_json = ?`,
        [
          workflow.status,
          workflow.current_step,
          JSON.stringify(workflow.steps),
          workflow.updated_at,
          input.scope.workspace_id,
          input.scope.project_id,
          input.workflowId,
          stored.steps_json,
        ]
      ).run();
      return result.meta.changes === 1 ? workflow : null;
    },
    appendAuditLog: async (entry) => {
      await insertAudit(this.db, entry).run();
    },
  };

  private assertModelMigrationPair(
    model: ModelDefinition,
    migration: ModelMigrationEntry
  ): void {
    if (
      migration.model_id !== model.model_id ||
      migration.workspace_id !== model.workspace_id ||
      migration.project_id !== model.project_id ||
      migration.version !== model.version
    ) {
      throw new Error('Model migration does not match the model version and scope.');
    }
  }

  private insertModel(model: ModelDefinition): D1PreparedStatement {
    return prepared(
      this.db,
      `INSERT INTO models (${MODEL_COLUMNS})
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
       WHERE EXISTS (
         SELECT 1 FROM projects WHERE workspace_id = ? AND project_id = ?
       )`,
      [
        model.model_id,
        model.workspace_id,
        model.project_id,
        model.slug,
        model.name,
        model.description,
        model.version,
        JSON.stringify(model.fields),
        JSON.stringify(model.indexes),
        JSON.stringify(model.permissions),
        model.created_at,
        model.updated_at,
        model.workspace_id,
        model.project_id,
      ]
    );
  }

  private insertModelMigrationAfterPreviousWrite(
    migration: ModelMigrationEntry
  ): D1PreparedStatement {
    return prepared(
      this.db,
      `INSERT INTO model_migrations (${MIGRATION_COLUMNS})
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() = 1`,
      [
        migration.migration_id,
        migration.model_id,
        migration.workspace_id,
        migration.project_id,
        migration.version,
        migration.summary,
        JSON.stringify(migration.schema_snapshot),
        migration.created_by,
        migration.created_at,
      ]
    );
  }

  private insertProvenanceRelation(relation: ProvenanceRelation): D1PreparedStatement {
    return prepared(
      this.db,
      `INSERT INTO provenance_relations (${RELATION_COLUMNS})
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        relation.relation_id,
        relation.workspace_id,
        relation.project_id,
        relation.from_id,
        relation.to_id,
        relation.relation_type,
        relation.evidence_id,
        relation.event_id,
        toBool(relation.is_derived),
        relation.created_at,
      ]
    );
  }

  private async recordUniqueGuard(
    record: DynamicRecord,
    ignoreRecordId: string
  ): Promise<{ condition: string; values: unknown[] }> {
    const modelRow = await selectOne<ModelRow>(
      this.db,
      `SELECT ${MODEL_COLUMNS} FROM models
       WHERE workspace_id = ? AND project_id = ? AND model_id = ?`,
      [record.workspace_id, record.project_id, record.model_id]
    );
    if (!modelRow) {
      return {
        condition: '0',
        values: [],
      };
    }
    const model = mapModel(modelRow);
    const conditions = ['EXISTS (SELECT 1 FROM models WHERE workspace_id = ? AND project_id = ? AND model_id = ?)'];
    const values: unknown[] = [record.workspace_id, record.project_id, record.model_id];
    const dataJson = JSON.stringify(record.data);
    for (const field of model.fields) {
      if (!field.unique || record.data[field.name] === undefined) continue;
      const path = `$."${field.name.replaceAll('"', '\\"')}"`;
      conditions.push(
        `NOT EXISTS (
          SELECT 1 FROM dynamic_records AS existing
          WHERE existing.workspace_id = ? AND existing.project_id = ?
            AND existing.model_id = ? AND existing.record_id != ?
            AND json_type(existing.data_json, ?) IS json_type(?, ?)
            AND json_extract(existing.data_json, ?) IS json_extract(?, ?)
        )`
      );
      values.push(
        record.workspace_id,
        record.project_id,
        record.model_id,
        ignoreRecordId,
        path,
        dataJson,
        path,
        path,
        dataJson,
        path
      );
    }
    return { condition: conditions.join(' AND '), values };
  }
}
