/**
 * ROCK IT @ IT! — Core Domain Contracts & Interfaces
 * Version: v1
 * Zero Cloudflare runtime dependencies; shared across domain engines, adapters, SDK, and UI.
 */

export const CONTRACT_VERSION = 'v1' as const;

export const EVENT_CLASSIFICATIONS = [
  'observation',
  'testimony',
  'claim',
  'interpretation',
  'decision',
  'correction',
  'system_event',
] as const;

export type EventClassification = (typeof EVENT_CLASSIFICATIONS)[number];

export const ATTESTATION_TYPES = [
  'actor_signature',
  'application_signature',
  'platform_receipt_attestation',
  'segment_integrity_proof',
] as const;

export type AttestationType = (typeof ATTESTATION_TYPES)[number];

export const ROLES = ['owner', 'admin', 'builder', 'auditor', 'viewer'] as const;
export type MemberRole = (typeof ROLES)[number];

export const FIELD_TYPES = [
  'string',
  'number',
  'boolean',
  'datetime',
  'enum',
  'json',
  'relation',
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export interface UserAccount {
  user_id: string;
  email: string;
  display_name: string;
  password_hash: string;
  password_salt: string;
  is_platform_admin: boolean;
  created_at: string;
}

export interface PublicUser {
  user_id: string;
  email: string;
  display_name: string;
  is_platform_admin: boolean;
  created_at: string;
}

export interface Workspace {
  workspace_id: string;
  slug: string;
  name: string;
  description: string;
  owner_user_id: string;
  created_at: string;
}

export interface WorkspaceMembership {
  membership_id: string;
  workspace_id: string;
  user_id: string;
  role: MemberRole;
  created_at: string;
}

export interface Project {
  project_id: string;
  workspace_id: string;
  slug: string;
  name: string;
  description: string;
  ecosystem_app: string;
  created_at: string;
}

export interface EnvironmentConfig {
  environment_id: string;
  project_id: string;
  workspace_id: string;
  name: 'development' | 'staging' | 'production';
  retention_days_default: number;
  signing_key_id: string;
  k2_mirror_enabled: boolean;
  created_at: string;
}

export interface ApiKeyRecord {
  api_key_id: string;
  workspace_id: string;
  project_id: string | null;
  name: string;
  prefix: string;
  key_hash: string;
  role: MemberRole;
  scopes: string[];
  created_by: string;
  created_at: string;
  rotated_from_id: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
}

export interface AuthContext {
  kind: 'session' | 'api_key';
  actor_id: string;
  email?: string;
  display_name?: string;
  is_platform_admin: boolean;
  workspace_id?: string;
  project_id?: string | null;
  role?: MemberRole;
  scopes: string[];
}

export interface ModelFieldDefinition {
  name: string;
  type: FieldType;
  required: boolean;
  unique?: boolean;
  indexed?: boolean;
  description?: string;
  enum_values?: string[];
  min_length?: number;
  max_length?: number;
  min_value?: number;
  max_value?: number;
  pattern?: string;
  relation_model?: string;
  read_roles?: MemberRole[];
  write_roles?: MemberRole[];
}

export interface ModelIndexDefinition {
  name: string;
  fields: string[];
  unique: boolean;
}

export interface ModelPermissionPolicy {
  read: MemberRole[];
  create: MemberRole[];
  update: MemberRole[];
  delete: MemberRole[];
}

export interface ModelDefinition {
  model_id: string;
  workspace_id: string;
  project_id: string;
  slug: string;
  name: string;
  description: string;
  version: number;
  fields: ModelFieldDefinition[];
  indexes: ModelIndexDefinition[];
  permissions: ModelPermissionPolicy;
  created_at: string;
  updated_at: string;
}

export interface ModelMigrationEntry {
  migration_id: string;
  model_id: string;
  workspace_id: string;
  project_id: string;
  version: number;
  summary: string;
  schema_snapshot: ModelDefinition;
  created_by: string;
  created_at: string;
}

export interface DynamicRecord {
  record_id: string;
  workspace_id: string;
  project_id: string;
  model_id: string;
  model_slug: string;
  schema_version: number;
  data: Record<string, unknown>;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface LedgerEvent {
  event_id: string;
  tenant_id: string;
  project_id: string;
  stream_id: string;
  sequence_number: number;
  event_type: string;
  actor_id: string;
  source: string;
  occurred_at: string;
  recorded_at: string;
  classification: EventClassification;
  schema_version: string;
  idempotency_key: string;
  payload: Record<string, unknown>;
  evidence_references: string[];
  previous_hash: string;
  event_hash: string;
  signature: string;
  key_id: string;
  attestation_type: AttestationType;
  actor_signature?: string;
  application_signature?: string;
  corrects_event_id?: string | null;
}

export interface AppendEventInput {
  event_id?: string;
  tenant_id: string;
  project_id: string;
  stream_id: string;
  event_type: string;
  actor_id: string;
  source: string;
  occurred_at?: string;
  classification: EventClassification;
  schema_version?: string;
  idempotency_key?: string;
  payload: Record<string, unknown>;
  evidence_references?: string[];
  actor_signature?: string;
  application_signature?: string;
  corrects_event_id?: string | null;
}

export interface SigningKeyPublicInfo {
  key_id: string;
  algorithm: 'Ed25519';
  public_key_pem: string;
  created_at: string;
  active: boolean;
}

export interface SealedSegmentManifest {
  segment_id: string;
  tenant_id: string;
  project_id: string;
  stream_id: string;
  start_sequence: number;
  end_sequence: number;
  event_count: number;
  first_event_hash: string;
  last_event_hash: string;
  merkle_root: string;
  archive_key: string;
  archive_sha256: string;
  sealed_at: string;
  attestation_type: 'segment_integrity_proof';
  key_id: string;
  signature: string;
  verified_archive: boolean;
}

export interface VerificationIssue {
  code:
    | 'SEQUENCE_GAP'
    | 'SEQUENCE_DUPLICATE'
    | 'PREVIOUS_HASH_MISMATCH'
    | 'EVENT_HASH_MISMATCH'
    | 'SIGNATURE_INVALID'
    | 'KEY_NOT_FOUND'
    | 'MERKLE_ROOT_MISMATCH'
    | 'ARCHIVE_DIGEST_MISMATCH'
    | 'ARCHIVE_MISSING'
    | 'MANIFEST_SIGNATURE_INVALID';
  sequence_number?: number;
  event_id?: string;
  message: string;
}

export interface StreamVerificationReport {
  tenant_id: string;
  project_id: string;
  stream_id: string;
  checked_at: string;
  event_count: number;
  valid: boolean;
  sequence_continuous: boolean;
  hash_chain_valid: boolean;
  signatures_valid: boolean;
  merkle_root: string | null;
  issues: VerificationIssue[];
  note: string;
}

export interface EvidenceObject {
  evidence_id: string;
  workspace_id: string;
  project_id: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  sha256: string;
  storage_key: string;
  retention_policy: 'none' | '30d' | '90d' | '365d' | 'legal_hold';
  retention_until: string | null;
  classification: EventClassification;
  description: string;
  linked_event_ids: string[];
  linked_entity_ids: string[];
  uploaded_by: string;
  created_at: string;
}

export interface ProvenanceEntity {
  entity_id: string;
  workspace_id: string;
  project_id: string;
  kind: 'source' | 'actor' | 'subject' | 'artifact' | 'decision';
  name: string;
  external_ref: string;
  is_derived: boolean;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface ProvenanceRelation {
  relation_id: string;
  workspace_id: string;
  project_id: string;
  from_id: string;
  to_id: string;
  relation_type:
    | 'recorded_by'
    | 'cites_evidence'
    | 'corrects'
    | 'derived_from'
    | 'applies_to'
    | 'approved_by';
  evidence_id: string | null;
  event_id: string | null;
  is_derived: boolean;
  created_at: string;
}

export interface WebhookSubscription {
  webhook_id: string;
  workspace_id: string;
  project_id: string;
  name: string;
  target_url: string;
  event_types: string[];
  secret_hint: string;
  active: boolean;
  max_retries: number;
  created_at: string;
}

export interface OutboxJob {
  job_id: string;
  workspace_id: string;
  project_id: string;
  kind: 'webhook_delivery' | 'segment_archive' | 'k2_mirror' | 'workflow_trigger';
  idempotency_key: string;
  payload: Record<string, unknown>;
  status: 'pending' | 'delivered' | 'retrying' | 'dead_letter';
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface WorkflowInstance {
  workflow_id: string;
  workspace_id: string;
  project_id: string;
  name: string;
  trigger_event_id: string | null;
  status: 'pending_approval' | 'approved' | 'rejected' | 'completed';
  current_step: string;
  steps: Array<{
    step_id: string;
    label: string;
    requires_human_approval: boolean;
    status: 'pending' | 'approved' | 'rejected' | 'completed';
    decided_by: string | null;
    decided_at: string | null;
    note: string | null;
  }>;
  created_at: string;
  updated_at: string;
}

export interface AuditLogEntry {
  audit_id: string;
  workspace_id: string | null;
  project_id: string | null;
  actor_id: string;
  action: string;
  resource_type: string;
  resource_id: string;
  outcome: 'allowed' | 'denied' | 'error';
  detail: string;
  created_at: string;
}

/**
 * Infrastructure Adapter Interfaces
 * Domain engines depend ONLY on these interfaces, never directly on Cloudflare or Node APIs.
 */

export interface EvidenceBlobAdapter {
  putObject(key: string, data: Uint8Array): Promise<{ sha256: string; size_bytes: number }>;
  getObject(key: string): Promise<Uint8Array | null>;
  headObject(key: string): Promise<{ exists: boolean; size_bytes?: number }>;
  deleteObject(key: string): Promise<void>;
}

export interface StreamLockAdapter {
  withStreamLock<T>(partitionKey: string, fn: () => Promise<T>): Promise<T>;
}

export interface K2Adapter {
  readonly enabled: boolean;
  readonly statusNote: string;
  mirrorEvent(event: LedgerEvent): Promise<{ mirrored: boolean; reason?: string }>;
}

export interface SessionRecord {
  session_id: string;
  user_id: string;
  token_hash: string;
  expires_at: string;
  revoked_at: string | null;
  created_at: string;
}

export interface ProjectScope {
  workspace_id: string;
  project_id: string;
}

export interface PageRequest {
  limit?: number;
  offset?: number;
}

export interface Page<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

export interface RecordFilter {
  field: string;
  op: 'eq' | 'neq' | 'contains' | 'gt' | 'lt';
  value: string | number | boolean;
}

export interface DynamicRecordQuery extends PageRequest {
  filters?: RecordFilter[];
  sort_by?: string;
  sort_dir?: 'asc' | 'desc';
}

export interface LedgerReadQuery extends PageRequest {
  stream_id?: string;
  classification?: EventClassification;
}

export interface LedgerStreamSummary {
  stream_id: string;
  event_count: number;
  latest_sequence: number;
  latest_hash: string;
  last_recorded_at: string;
  sealed_segments: number;
}

export interface ProjectAnalyticsSnapshot {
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
  events_by_classification: Partial<Record<EventClassification, number>>;
}

export interface LedgerAppendProjection {
  event: LedgerEvent;
  linked_evidence_ids: string[];
  correction_relation: ProvenanceRelation | null;
  outbox_jobs: OutboxJob[];
}

export type VerifiedSealedSegmentManifest = Omit<SealedSegmentManifest, 'verified_archive'> & {
  verified_archive: true;
};

export interface OutboxJobTransition {
  workspace_id: string;
  project_id: string;
  job_id: string;
  expected_statuses: OutboxJob['status'][];
  status: OutboxJob['status'];
  attempts: number;
  last_error: string | null;
  updated_at: string;
}

export interface IdentityReadRepository {
  getUserById(userId: string): Promise<UserAccount | null>;
  getUserByEmail(normalizedEmail: string): Promise<UserAccount | null>;
  countUsers(): Promise<number>;
  getSessionByTokenHash(tokenHash: string): Promise<SessionRecord | null>;
  getApiKeyByHash(keyHash: string): Promise<ApiKeyRecord | null>;
  getApiKey(workspaceId: string, apiKeyId: string): Promise<ApiKeyRecord | null>;
  listApiKeys(workspaceId: string, projectId?: string): Promise<ApiKeyRecord[]>;
}

export interface WorkspaceReadRepository {
  getWorkspace(workspaceId: string): Promise<Workspace | null>;
  getWorkspaceBySlug(slug: string): Promise<Workspace | null>;
  listWorkspacesForUser(userId: string): Promise<Array<Workspace & { role: MemberRole }>>;
  getMembership(workspaceId: string, userId: string): Promise<WorkspaceMembership | null>;
}

export interface ProjectReadRepository {
  getProject(scope: ProjectScope): Promise<Project | null>;
  getProjectBySlug(workspaceId: string, slug: string): Promise<Project | null>;
  listProjects(workspaceId: string, projectId?: string): Promise<Project[]>;
  listEnvironments(scope: ProjectScope): Promise<EnvironmentConfig[]>;
}

export interface ModelReadRepository {
  getModelById(scope: ProjectScope, modelId: string): Promise<ModelDefinition | null>;
  getModelBySlug(scope: ProjectScope, slug: string): Promise<ModelDefinition | null>;
  listModels(scope: ProjectScope): Promise<ModelDefinition[]>;
  listMigrations(scope: ProjectScope): Promise<ModelMigrationEntry[]>;
}

export interface RecordReadRepository {
  getRecord(scope: ProjectScope, modelId: string, recordId: string): Promise<DynamicRecord | null>;
  queryRecords(
    scope: ProjectScope,
    modelId: string,
    query: DynamicRecordQuery
  ): Promise<Page<DynamicRecord>>;
}

export interface LedgerReadRepository {
  getEventByIdempotencyKey(
    scope: ProjectScope,
    streamId: string,
    idempotencyKey: string
  ): Promise<LedgerEvent | null>;
  getEvent(scope: ProjectScope, eventId: string): Promise<LedgerEvent | null>;
  listEvents(scope: ProjectScope, query?: LedgerReadQuery): Promise<LedgerEvent[]>;
  listStreams(scope: ProjectScope): Promise<LedgerStreamSummary[]>;
  getSegment(scope: ProjectScope, segmentId: string): Promise<SealedSegmentManifest | null>;
  listSegments(scope: ProjectScope, streamId?: string): Promise<SealedSegmentManifest[]>;
}

export interface EvidenceReadRepository {
  getEvidence(scope: ProjectScope, evidenceId: string): Promise<EvidenceObject | null>;
  listEvidence(scope: ProjectScope): Promise<EvidenceObject[]>;
}

export interface ProvenanceReadRepository {
  listEntities(scope: ProjectScope): Promise<ProvenanceEntity[]>;
  listRelations(scope: ProjectScope): Promise<ProvenanceRelation[]>;
}

export interface AutomationReadRepository {
  getWebhook(scope: ProjectScope, webhookId: string): Promise<WebhookSubscription | null>;
  listWebhooks(scope: ProjectScope): Promise<WebhookSubscription[]>;
  getOutboxJob(scope: ProjectScope, jobId: string): Promise<OutboxJob | null>;
  listOutboxJobs(scope: ProjectScope): Promise<OutboxJob[]>;
  getWorkflow(scope: ProjectScope, workflowId: string): Promise<WorkflowInstance | null>;
  listWorkflows(scope: ProjectScope): Promise<WorkflowInstance[]>;
}

export interface AuditReadRepository {
  listAuditLogs(
    scope: { workspace_id: string; project_id?: string },
    page?: PageRequest
  ): Promise<Page<AuditLogEntry>>;
}

export interface AnalyticsReadRepository {
  getProjectSnapshot(scope: ProjectScope): Promise<ProjectAnalyticsSnapshot>;
}

/**
 * Named multi-row writes are transaction boundaries. Implementations must either
 * commit the entire operation or reject without reporting a partial success.
 */
export interface PlatformTransactions {
  createFirstAdmin(
    user: UserAccount,
    audit: AuditLogEntry
  ): Promise<'created' | 'already_initialized'>;
  createUserWithAudit(user: UserAccount, audit: AuditLogEntry): Promise<void>;
  createSession(session: SessionRecord): Promise<void>;
  revokeSession(userId: string, sessionId: string, revokedAt: string): Promise<boolean>;
  createApiKeyWithAudit(input: {
    apiKey: ApiKeyRecord;
    revokeApiKeyId?: string;
    audit: AuditLogEntry;
  }): Promise<void>;
  touchApiKey(workspaceId: string, apiKeyId: string, usedAt: string): Promise<boolean>;
  revokeApiKeyWithAudit(input: {
    workspaceId: string;
    apiKeyId: string;
    revokedAt: string;
    audit: AuditLogEntry;
  }): Promise<ApiKeyRecord | null>;
  createWorkspaceWithOwner(input: {
    workspace: Workspace;
    ownerMembership: WorkspaceMembership;
  }): Promise<void>;
  upsertMembership(membership: WorkspaceMembership): Promise<WorkspaceMembership>;
  createProjectWithEnvironments(input: {
    project: Project;
    environments: EnvironmentConfig[];
  }): Promise<void>;
  createModelWithMigration(input: {
    model: ModelDefinition;
    migration: ModelMigrationEntry;
  }): Promise<void>;
  updateModelWithMigration(input: {
    model: ModelDefinition;
    migration: ModelMigrationEntry;
  }): Promise<void>;
  createRecord(record: DynamicRecord): Promise<void>;
  updateRecord(record: DynamicRecord): Promise<boolean>;
  deleteRecord(scope: ProjectScope, modelId: string, recordId: string): Promise<boolean>;
  appendLedgerProjection(input: LedgerAppendProjection): Promise<void>;
  saveVerifiedSegment(segment: VerifiedSealedSegmentManifest): Promise<void>;
  createEvidenceMetadata(evidence: EvidenceObject): Promise<void>;
  createProvenanceEntity(entity: ProvenanceEntity): Promise<void>;
  createProvenanceRelation(relation: ProvenanceRelation): Promise<void>;
  createWebhook(webhook: WebhookSubscription): Promise<void>;
  deleteWebhook(scope: ProjectScope, webhookId: string): Promise<boolean>;
  enqueueOutboxJob(job: OutboxJob): Promise<{ job: OutboxJob; inserted: boolean }>;
  transitionOutboxJob(input: OutboxJobTransition): Promise<OutboxJob | null>;
  replayOutboxJob(
    scope: ProjectScope,
    jobId: string,
    updatedAt: string
  ): Promise<OutboxJob | null>;
  createWorkflow(workflow: WorkflowInstance): Promise<void>;
  decideWorkflowStep(input: {
    scope: ProjectScope;
    workflowId: string;
    actorId: string;
    decision: 'approved' | 'rejected';
    note: string | null;
    decidedAt: string;
  }): Promise<WorkflowInstance | null>;
  appendAuditLog(entry: AuditLogEntry): Promise<void>;
}

export interface PlatformRepositories {
  identity: IdentityReadRepository;
  workspaces: WorkspaceReadRepository;
  projects: ProjectReadRepository;
  models: ModelReadRepository;
  records: RecordReadRepository;
  ledger: LedgerReadRepository;
  evidence: EvidenceReadRepository;
  provenance: ProvenanceReadRepository;
  automation: AutomationReadRepository;
  audit: AuditReadRepository;
  analytics: AnalyticsReadRepository;
  transactions: PlatformTransactions;
}

export interface PlatformSnapshotState {
  users: UserAccount[];
  workspaces: Workspace[];
  memberships: WorkspaceMembership[];
  projects: Project[];
  environments: EnvironmentConfig[];
  api_keys: ApiKeyRecord[];
  models: ModelDefinition[];
  model_migrations: ModelMigrationEntry[];
  records: DynamicRecord[];
  ledger_events: LedgerEvent[];
  sealed_segments: SealedSegmentManifest[];
  evidence_objects: EvidenceObject[];
  provenance_entities: ProvenanceEntity[];
  provenance_relations: ProvenanceRelation[];
  webhooks: WebhookSubscription[];
  outbox_jobs: OutboxJob[];
  workflows: WorkflowInstance[];
  audit_logs: AuditLogEntry[];
}

/**
 * @deprecated Local compatibility only during the async repository migration.
 * Cloudflare production persistence must implement PlatformRepositories instead.
 */
export interface PlatformRepository {
  readState(): PlatformSnapshotState;
  mutateState<T>(mutator: (state: PlatformSnapshotState) => T): T;
}
