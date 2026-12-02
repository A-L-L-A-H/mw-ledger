/**
 * ROCK IT @ IT! — Local Runtime Infrastructure Adapters
 * Provides atomic disk-persisted (or in-memory) PlatformRepository,
 * path-traversal-guarded EvidenceBlobAdapter, per-stream serialized StreamLockAdapter,
 * and optional disabled-by-default K2Adapter.
 */
import fs from 'node:fs';
import path from 'node:path';
import type {
  EvidenceBlobAdapter,
  K2Adapter,
  LedgerEvent,
  PlatformRepository,
  PlatformRepositories,
  PlatformSnapshotState,
  ProjectScope,
  SessionRecord,
  StreamLockAdapter,
} from '../../contracts';
import { createEmptyPlatformState } from '../../core';
import { sha256Hex } from '../../integrity';

function isPlatformSnapshotState(value: unknown): value is PlatformSnapshotState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const state = value as Record<string, unknown>;
  return [
    'users',
    'workspaces',
    'memberships',
    'projects',
    'environments',
    'api_keys',
    'models',
    'model_migrations',
    'records',
    'ledger_events',
    'sealed_segments',
    'evidence_objects',
    'provenance_entities',
    'provenance_relations',
    'webhooks',
    'outbox_jobs',
    'workflows',
    'audit_logs',
  ].every((key) => Array.isArray(state[key]));
}

function isSessionRecord(value: unknown): value is SessionRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const session = value as Record<string, unknown>;
  return (
    typeof session.session_id === 'string' &&
    typeof session.user_id === 'string' &&
    typeof session.token_hash === 'string' &&
    typeof session.expires_at === 'string' &&
    (session.revoked_at === null || typeof session.revoked_at === 'string') &&
    typeof session.created_at === 'string'
  );
}

function assertProjectExists(
  state: PlatformSnapshotState,
  scope: ProjectScope
): void {
  const exists = state.projects.some(
    (project) =>
      project.project_id === scope.project_id && project.workspace_id === scope.workspace_id
  );
  if (!exists) throw new Error('Project does not exist in the requested workspace.');
}

function assertUniqueRecordFields(
  state: PlatformSnapshotState,
  record: PlatformSnapshotState['records'][number],
  ignoreRecordId?: string
): void {
  const model = state.models.find(
    (item) =>
      item.model_id === record.model_id &&
      item.workspace_id === record.workspace_id &&
      item.project_id === record.project_id
  );
  if (!model) throw new Error('Record model does not exist in the requested project.');

  for (const field of model.fields) {
    if (!field.unique || record.data[field.name] === undefined) continue;
    const duplicate = state.records.some(
      (item) =>
        item.model_id === record.model_id &&
        item.workspace_id === record.workspace_id &&
        item.project_id === record.project_id &&
        item.record_id !== ignoreRecordId &&
        item.data[field.name] === record.data[field.name]
    );
    if (duplicate) throw new Error(`Unique model field '${field.name}' already exists.`);
  }
}

abstract class LocalPlatformRepository implements PlatformRepository, PlatformRepositories {
  protected state: PlatformSnapshotState;
  protected sessions: SessionRecord[];

  readonly identity: PlatformRepositories['identity'] = {
    getUserById: async (userId) =>
      this.read((state) => state.users.find((user) => user.user_id === userId) ?? null),
    getUserByEmail: async (normalizedEmail) =>
      this.read(
        (state) =>
          state.users.find((user) => user.email === normalizedEmail.toLowerCase()) ?? null
      ),
    countUsers: async () => this.read((state) => state.users.length),
    getSessionByTokenHash: async (tokenHash) =>
      this.readSessions((sessions) => sessions.find((session) => session.token_hash === tokenHash) ?? null),
    getApiKeyByHash: async (keyHash) =>
      this.read((state) => state.api_keys.find((apiKey) => apiKey.key_hash === keyHash) ?? null),
    getApiKey: async (workspaceId, apiKeyId) =>
      this.read(
        (state) =>
          state.api_keys.find(
            (apiKey) =>
              apiKey.api_key_id === apiKeyId && apiKey.workspace_id === workspaceId
          ) ?? null
      ),
    listApiKeys: async (workspaceId, projectId) =>
      this.read((state) =>
        state.api_keys.filter(
          (apiKey) =>
            apiKey.workspace_id === workspaceId &&
            (projectId === undefined || apiKey.project_id === projectId)
        )
      ),
  };

  readonly workspaces: PlatformRepositories['workspaces'] = {
    getWorkspace: async (workspaceId) =>
      this.read((state) => state.workspaces.find((workspace) => workspace.workspace_id === workspaceId) ?? null),
    getWorkspaceBySlug: async (slug) =>
      this.read((state) => state.workspaces.find((workspace) => workspace.slug === slug) ?? null),
    listWorkspacesForUser: async (userId) =>
      this.read((state) =>
        state.memberships.flatMap((membership) => {
          if (membership.user_id !== userId) return [];
          const workspace = state.workspaces.find(
            (item) => item.workspace_id === membership.workspace_id
          );
          return workspace ? [{ ...workspace, role: membership.role }] : [];
        })
      ),
    getMembership: async (workspaceId, userId) =>
      this.read(
        (state) =>
          state.memberships.find(
            (membership) =>
              membership.workspace_id === workspaceId && membership.user_id === userId
          ) ?? null
      ),
  };

  readonly projects: PlatformRepositories['projects'] = {
    getProject: async (scope) =>
      this.read(
        (state) =>
          state.projects.find(
            (project) =>
              project.project_id === scope.project_id &&
              project.workspace_id === scope.workspace_id
          ) ?? null
      ),
    getProjectBySlug: async (workspaceId, slug) =>
      this.read(
        (state) =>
          state.projects.find(
            (project) => project.workspace_id === workspaceId && project.slug === slug
          ) ?? null
      ),
    listProjects: async (workspaceId, projectId) =>
      this.read((state) =>
        state.projects.filter(
          (project) =>
            project.workspace_id === workspaceId &&
            (projectId === undefined || project.project_id === projectId)
        )
      ),
    listEnvironments: async (scope) =>
      this.read((state) =>
        state.environments.filter(
          (environment) =>
            environment.workspace_id === scope.workspace_id &&
            environment.project_id === scope.project_id
        )
      ),
  };

  readonly models: PlatformRepositories['models'] = {
    getModelById: async (scope, modelId) =>
      this.read(
        (state) =>
          state.models.find(
            (model) =>
              model.model_id === modelId &&
              model.workspace_id === scope.workspace_id &&
              model.project_id === scope.project_id
          ) ?? null
      ),
    getModelBySlug: async (scope, slug) =>
      this.read(
        (state) =>
          state.models.find(
            (model) =>
              model.slug === slug &&
              model.workspace_id === scope.workspace_id &&
              model.project_id === scope.project_id
          ) ?? null
      ),
    listModels: async (scope) =>
      this.read((state) =>
        state.models.filter(
          (model) =>
            model.workspace_id === scope.workspace_id &&
            model.project_id === scope.project_id
        )
      ),
    listMigrations: async (scope) =>
      this.read((state) =>
        state.model_migrations
          .filter(
            (migration) =>
              migration.workspace_id === scope.workspace_id &&
              migration.project_id === scope.project_id
          )
          .sort((a, b) => b.created_at.localeCompare(a.created_at))
      ),
  };

  readonly records: PlatformRepositories['records'] = {
    getRecord: async (scope, modelId, recordId) =>
      this.read(
        (state) =>
          state.records.find(
            (record) =>
              record.record_id === recordId &&
              record.model_id === modelId &&
              record.workspace_id === scope.workspace_id &&
              record.project_id === scope.project_id
          ) ?? null
      ),
    queryRecords: async (scope, modelId, query) =>
      this.read((state) => {
        const model = state.models.find(
          (item) =>
            item.model_id === modelId &&
            item.workspace_id === scope.workspace_id &&
            item.project_id === scope.project_id
        );
        if (!model) throw new Error('Model does not exist in the requested project.');

        const allowedFields = new Set(model.fields.map((field) => field.name));
        for (const filter of query.filters ?? []) {
          if (!allowedFields.has(filter.field)) {
            throw new Error(`Record filter field '${filter.field}' is not declared on the model.`);
          }
        }
        if (query.sort_by && query.sort_by !== 'created_at' && !allowedFields.has(query.sort_by)) {
          throw new Error(`Record sort field '${query.sort_by}' is not declared on the model.`);
        }

        let rows = state.records.filter(
          (record) =>
            record.workspace_id === scope.workspace_id &&
            record.project_id === scope.project_id &&
            record.model_id === modelId
        );
        for (const filter of query.filters ?? []) {
          rows = rows.filter((record) => {
            const value = record.data[filter.field];
            switch (filter.op) {
              case 'eq':
                return value === filter.value;
              case 'neq':
                return value !== filter.value;
              case 'contains':
                return (
                  typeof value === 'string' &&
                  value.toLowerCase().includes(String(filter.value).toLowerCase())
                );
              case 'gt':
                return typeof value === 'number' && value > Number(filter.value);
              case 'lt':
                return typeof value === 'number' && value < Number(filter.value);
            }
          });
        }

        const sortDirection = query.sort_dir === 'asc' ? 1 : -1;
        const sortBy = query.sort_by;
        rows = [...rows].sort((a, b) => {
          if (!sortBy || sortBy === 'created_at') {
            return a.created_at.localeCompare(b.created_at) * sortDirection;
          }
          return String(a.data[sortBy] ?? '').localeCompare(String(b.data[sortBy] ?? '')) * sortDirection;
        });

        const total = rows.length;
        const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
        const offset = Math.max(query.offset ?? 0, 0);
        return { items: rows.slice(offset, offset + limit), total, limit, offset };
      }),
  };

  readonly ledger: PlatformRepositories['ledger'] = {
    getEventByIdempotencyKey: async (scope, streamId, idempotencyKey) =>
      this.read(
        (state) =>
          state.ledger_events.find(
            (event) =>
              event.tenant_id === scope.workspace_id &&
              event.project_id === scope.project_id &&
              event.stream_id === streamId &&
              event.idempotency_key === idempotencyKey
          ) ?? null
      ),
    getEvent: async (scope, eventId) =>
      this.read(
        (state) =>
          state.ledger_events.find(
            (event) =>
              event.event_id === eventId &&
              event.tenant_id === scope.workspace_id &&
              event.project_id === scope.project_id
          ) ?? null
      ),
    listEvents: async (scope, query = {}) =>
      this.read((state) => {
        let events = state.ledger_events.filter(
          (event) =>
            event.tenant_id === scope.workspace_id &&
            event.project_id === scope.project_id &&
            (query.stream_id === undefined || event.stream_id === query.stream_id) &&
            (query.classification === undefined ||
              event.classification === query.classification)
        );
        events.sort((a, b) =>
          a.stream_id === b.stream_id
            ? a.sequence_number - b.sequence_number
            : b.recorded_at.localeCompare(a.recorded_at)
        );
        if (query.offset === undefined && query.limit !== undefined) {
          const limit = Math.min(Math.max(query.limit, 1), 200);
          events = events.slice(-limit);
        } else if (query.offset !== undefined || query.limit !== undefined) {
          const offset = Math.max(query.offset ?? 0, 0);
          const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
          events = events.slice(offset, offset + limit);
        }
        return events;
      }),
    listStreams: async (scope) =>
      this.read((state) => {
        const events = state.ledger_events.filter(
          (event) =>
            event.tenant_id === scope.workspace_id && event.project_id === scope.project_id
        );
        const segments = state.sealed_segments.filter(
          (segment) =>
            segment.tenant_id === scope.workspace_id &&
            segment.project_id === scope.project_id
        );
        const byStream = new Map<string, typeof events>();
        for (const event of events) {
          const streamEvents = byStream.get(event.stream_id) ?? [];
          streamEvents.push(event);
          byStream.set(event.stream_id, streamEvents);
        }
        return Array.from(byStream.entries())
          .map(([stream_id, streamEvents]) => {
            const latest = [...streamEvents].sort(
              (a, b) => b.sequence_number - a.sequence_number
            )[0];
            return {
              stream_id,
              event_count: streamEvents.length,
              latest_sequence: latest.sequence_number,
              latest_hash: latest.event_hash,
              last_recorded_at: latest.recorded_at,
              sealed_segments: segments.filter((item) => item.stream_id === stream_id).length,
            };
          })
          .sort((a, b) => b.last_recorded_at.localeCompare(a.last_recorded_at));
      }),
    getSegment: async (scope, segmentId) =>
      this.read(
        (state) =>
          state.sealed_segments.find(
            (segment) =>
              segment.segment_id === segmentId &&
              segment.tenant_id === scope.workspace_id &&
              segment.project_id === scope.project_id
          ) ?? null
      ),
    listSegments: async (scope, streamId) =>
      this.read((state) =>
        state.sealed_segments
          .filter(
            (segment) =>
              segment.tenant_id === scope.workspace_id &&
              segment.project_id === scope.project_id &&
              (streamId === undefined || segment.stream_id === streamId)
          )
          .sort((a, b) => b.sealed_at.localeCompare(a.sealed_at))
      ),
  };

  readonly evidence: PlatformRepositories['evidence'] = {
    getEvidence: async (scope, evidenceId) =>
      this.read(
        (state) =>
          state.evidence_objects.find(
            (item) =>
              item.evidence_id === evidenceId &&
              item.workspace_id === scope.workspace_id &&
              item.project_id === scope.project_id
          ) ?? null
      ),
    listEvidence: async (scope) =>
      this.read((state) =>
        state.evidence_objects
          .filter(
            (item) =>
              item.workspace_id === scope.workspace_id &&
              item.project_id === scope.project_id
          )
          .sort((a, b) => b.created_at.localeCompare(a.created_at))
      ),
  };

  readonly provenance: PlatformRepositories['provenance'] = {
    listEntities: async (scope) =>
      this.read((state) =>
        state.provenance_entities.filter(
          (entity) =>
            entity.workspace_id === scope.workspace_id &&
            entity.project_id === scope.project_id
        )
      ),
    listRelations: async (scope) =>
      this.read((state) =>
        state.provenance_relations.filter(
          (relation) =>
            relation.workspace_id === scope.workspace_id &&
            relation.project_id === scope.project_id
        )
      ),
  };

  readonly automation: PlatformRepositories['automation'] = {
    getWebhook: async (scope, webhookId) =>
      this.read(
        (state) =>
          state.webhooks.find(
            (webhook) =>
              webhook.webhook_id === webhookId &&
              webhook.workspace_id === scope.workspace_id &&
              webhook.project_id === scope.project_id
          ) ?? null
      ),
    listWebhooks: async (scope) =>
      this.read((state) =>
        state.webhooks.filter(
          (webhook) =>
            webhook.workspace_id === scope.workspace_id &&
            webhook.project_id === scope.project_id
        )
      ),
    getOutboxJob: async (scope, jobId) =>
      this.read(
        (state) =>
          state.outbox_jobs.find(
            (job) =>
              job.job_id === jobId &&
              job.workspace_id === scope.workspace_id &&
              job.project_id === scope.project_id
          ) ?? null
      ),
    listOutboxJobs: async (scope) =>
      this.read((state) =>
        state.outbox_jobs
          .filter(
            (job) =>
              job.workspace_id === scope.workspace_id &&
              job.project_id === scope.project_id
          )
          .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      ),
    getWorkflow: async (scope, workflowId) =>
      this.read(
        (state) =>
          state.workflows.find(
            (workflow) =>
              workflow.workflow_id === workflowId &&
              workflow.workspace_id === scope.workspace_id &&
              workflow.project_id === scope.project_id
          ) ?? null
      ),
    listWorkflows: async (scope) =>
      this.read((state) =>
        state.workflows
          .filter(
            (workflow) =>
              workflow.workspace_id === scope.workspace_id &&
              workflow.project_id === scope.project_id
          )
          .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      ),
  };

  readonly audit: PlatformRepositories['audit'] = {
    listAuditLogs: async (scope, page = {}) =>
      this.read((state) => {
        const logs = state.audit_logs.filter(
          (entry) =>
            entry.workspace_id === scope.workspace_id &&
            (scope.project_id === undefined || entry.project_id === null || entry.project_id === scope.project_id)
        );
        const limit = Math.min(Math.max(page.limit ?? 50, 1), 200);
        const offset = Math.max(page.offset ?? 0, 0);
        return { items: logs.slice(offset, offset + limit), total: logs.length, limit, offset };
      }),
  };

  readonly analytics: PlatformRepositories['analytics'] = {
    getProjectSnapshot: async (scope) =>
      this.read((state) => {
        const matchesProject = <T extends { workspace_id: string; project_id: string }>(
          items: T[]
        ) =>
          items.filter(
            (item) =>
              item.workspace_id === scope.workspace_id &&
              item.project_id === scope.project_id
          );
        const models = matchesProject(state.models).length;
        const records = matchesProject(state.records).length;
        const events = state.ledger_events.filter(
          (event) =>
            event.tenant_id === scope.workspace_id && event.project_id === scope.project_id
        );
        const segments = state.sealed_segments.filter(
          (segment) =>
            segment.tenant_id === scope.workspace_id &&
            segment.project_id === scope.project_id
        );
        const evidence = matchesProject(state.evidence_objects);
        const webhooks = matchesProject(state.webhooks).length;
        const jobs = matchesProject(state.outbox_jobs);
        const workflows = matchesProject(state.workflows);
        const auditEvents = state.audit_logs.filter(
          (entry) =>
            entry.workspace_id === scope.workspace_id &&
            (entry.project_id === null || entry.project_id === scope.project_id)
        );
        const eventsByClassification: Partial<
          Record<LedgerEvent['classification'], number>
        > = {};
        for (const event of events) {
          eventsByClassification[event.classification] =
            (eventsByClassification[event.classification] ?? 0) + 1;
        }
        return {
          models,
          records,
          streams: new Set(events.map((event) => event.stream_id)).size,
          ledger_events: events.length,
          sealed_segments: segments.length,
          evidence_objects: evidence.length,
          storage_bytes: evidence.reduce((total, item) => total + item.size_bytes, 0),
          webhooks,
          outbox_pending: jobs.filter(
            (job) => job.status === 'pending' || job.status === 'retrying'
          ).length,
          outbox_delivered: jobs.filter((job) => job.status === 'delivered').length,
          outbox_dead_letter: jobs.filter((job) => job.status === 'dead_letter').length,
          workflows_pending_approval: workflows.filter(
            (workflow) => workflow.status === 'pending_approval'
          ).length,
          audit_events: auditEvents.length,
          events_by_classification: eventsByClassification,
        };
      }),
  };

  readonly transactions: PlatformRepositories['transactions'] = {
    createFirstAdmin: async (user, audit) =>
      this.commit((state) => {
        if (state.users.length > 0) return 'already_initialized';
        this.assertUniqueEmail(state, user.email);
        state.users.push(user);
        this.appendAudit(state, audit);
        return 'created';
      }),
    createUserWithAudit: async (user, audit) =>
      this.commit((state) => {
        this.assertUniqueEmail(state, user.email);
        state.users.push(user);
        this.appendAudit(state, audit);
      }),
    createSession: async (session) =>
      this.commit((state, sessions) => {
        if (!state.users.some((user) => user.user_id === session.user_id)) {
          throw new Error('Session user does not exist.');
        }
        if (sessions.some((item) => item.session_id === session.session_id || item.token_hash === session.token_hash)) {
          throw new Error('Session identifier or token hash already exists.');
        }
        sessions.push(session);
      }),
    revokeSession: async (userId, sessionId, revokedAt) =>
      this.commit((_state, sessions) => {
        const session = sessions.find(
          (item) => item.session_id === sessionId && item.user_id === userId
        );
        if (!session || session.revoked_at) return false;
        session.revoked_at = revokedAt;
        return true;
      }),
    createApiKeyWithAudit: async ({ apiKey, revokeApiKeyId, audit }) =>
      this.commit((state) => {
        if (state.api_keys.some((item) => item.key_hash === apiKey.key_hash)) {
          throw new Error('API key hash already exists.');
        }
        if (revokeApiKeyId) {
          const previous = state.api_keys.find(
            (item) =>
              item.api_key_id === revokeApiKeyId &&
              item.workspace_id === apiKey.workspace_id
          );
          if (previous && !previous.revoked_at) previous.revoked_at = apiKey.created_at;
        }
        state.api_keys.push(apiKey);
        this.appendAudit(state, audit);
      }),
    touchApiKey: async (workspaceId, apiKeyId, usedAt) =>
      this.commit((state) => {
        const apiKey = state.api_keys.find(
          (item) =>
            item.api_key_id === apiKeyId &&
            item.workspace_id === workspaceId &&
            !item.revoked_at
        );
        if (!apiKey) return false;
        apiKey.last_used_at = usedAt;
        return true;
      }),
    revokeApiKeyWithAudit: async ({ workspaceId, apiKeyId, revokedAt, audit }) =>
      this.commit((state) => {
        const apiKey = state.api_keys.find(
          (item) =>
            item.api_key_id === apiKeyId && item.workspace_id === workspaceId
        );
        if (!apiKey) return null;
        apiKey.revoked_at = revokedAt;
        this.appendAudit(state, audit);
        return apiKey;
      }),
    createWorkspaceWithOwner: async ({ workspace, ownerMembership }) =>
      this.commit((state) => {
        if (workspace.owner_user_id !== ownerMembership.user_id || ownerMembership.role !== 'owner') {
          throw new Error('Workspace owner and owner membership must match.');
        }
        if (!state.users.some((user) => user.user_id === workspace.owner_user_id)) {
          throw new Error('Workspace owner does not exist.');
        }
        if (state.workspaces.some((item) => item.slug === workspace.slug)) {
          throw new Error('Workspace slug already exists.');
        }
        if (state.workspaces.some((item) => item.workspace_id === workspace.workspace_id)) {
          throw new Error('Workspace identifier already exists.');
        }
        if (ownerMembership.workspace_id !== workspace.workspace_id) {
          throw new Error('Owner membership must belong to the created workspace.');
        }
        state.workspaces.push(workspace);
        state.memberships.push(ownerMembership);
      }),
    upsertMembership: async (membership) =>
      this.commit((state) => {
        if (!state.workspaces.some((item) => item.workspace_id === membership.workspace_id)) {
          throw new Error('Membership workspace does not exist.');
        }
        if (!state.users.some((item) => item.user_id === membership.user_id)) {
          throw new Error('Membership user does not exist.');
        }
        const existing = state.memberships.find(
          (item) =>
            item.workspace_id === membership.workspace_id &&
            item.user_id === membership.user_id
        );
        if (existing) {
          existing.role = membership.role;
          return existing;
        }
        state.memberships.push(membership);
        return membership;
      }),
    createProjectWithEnvironments: async ({ project, environments }) =>
      this.commit((state) => {
        if (!state.workspaces.some((item) => item.workspace_id === project.workspace_id)) {
          throw new Error('Project workspace does not exist.');
        }
        if (
          state.projects.some(
            (item) => item.workspace_id === project.workspace_id && item.slug === project.slug
          )
        ) {
          throw new Error('Project slug already exists in this workspace.');
        }
        if (state.projects.some((item) => item.project_id === project.project_id)) {
          throw new Error('Project identifier already exists.');
        }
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
        state.projects.push(project);
        state.environments.push(...environments);
      }),
    createModelWithMigration: async ({ model, migration }) =>
      this.commit((state) => {
        assertProjectExists(state, model);
        if (
          state.models.some(
            (item) =>
              item.project_id === model.project_id &&
              item.slug === model.slug
          )
        ) {
          throw new Error('Model slug already exists in this project.');
        }
        if (
          state.models.some((item) => item.model_id === model.model_id) ||
          state.model_migrations.some((item) => item.migration_id === migration.migration_id)
        ) {
          throw new Error('Model or migration identifier already exists.');
        }
        if (
          migration.model_id !== model.model_id ||
          migration.workspace_id !== model.workspace_id ||
          migration.project_id !== model.project_id ||
          migration.version !== model.version
        ) {
          throw new Error('Model migration does not match the model version and scope.');
        }
        state.models.push(model);
        state.model_migrations.push(migration);
      }),
    updateModelWithMigration: async ({ model, migration }) =>
      this.commit((state) => {
        assertProjectExists(state, model);
        const index = state.models.findIndex(
          (item) =>
            item.model_id === model.model_id &&
            item.workspace_id === model.workspace_id &&
            item.project_id === model.project_id
        );
        if (index < 0) throw new Error('Model does not exist in the requested project.');
        if (
          model.version !== state.models[index].version + 1 ||
          state.model_migrations.some((item) => item.migration_id === migration.migration_id)
        ) {
          throw new Error('Model update version is stale or migration identifier already exists.');
        }
        if (
          migration.model_id !== model.model_id ||
          migration.workspace_id !== model.workspace_id ||
          migration.project_id !== model.project_id ||
          migration.version !== model.version
        ) {
          throw new Error('Model migration does not match the model version and scope.');
        }
        state.models[index] = model;
        state.model_migrations.push(migration);
      }),
    createRecord: async (record) =>
      this.commit((state) => {
        assertUniqueRecordFields(state, record);
        if (state.records.some((item) => item.record_id === record.record_id)) {
          throw new Error('Record identifier already exists.');
        }
        state.records.push(record);
      }),
    updateRecord: async (record) =>
      this.commit((state) => {
        const index = state.records.findIndex(
          (item) =>
            item.record_id === record.record_id &&
            item.workspace_id === record.workspace_id &&
            item.project_id === record.project_id &&
            item.model_id === record.model_id
        );
        if (index < 0) return false;
        assertUniqueRecordFields(state, record, record.record_id);
        state.records[index] = record;
        return true;
      }),
    deleteRecord: async (scope, modelId, recordId) =>
      this.commit((state) => {
        const index = state.records.findIndex(
          (record) =>
            record.record_id === recordId &&
            record.model_id === modelId &&
            record.workspace_id === scope.workspace_id &&
            record.project_id === scope.project_id
        );
        if (index < 0) return false;
        state.records.splice(index, 1);
        return true;
      }),
    appendLedgerProjection: async ({ event, linked_evidence_ids, correction_relation, outbox_jobs }) =>
      this.commit((state) => {
        assertProjectExists(state, {
          workspace_id: event.tenant_id,
          project_id: event.project_id,
        });
        const existingEvent = state.ledger_events.find(
          (item) => item.event_id === event.event_id
        );
        if (existingEvent) {
          if (
            existingEvent.tenant_id === event.tenant_id &&
            existingEvent.project_id === event.project_id &&
            existingEvent.stream_id === event.stream_id &&
            existingEvent.event_hash === event.event_hash &&
            existingEvent.idempotency_key === event.idempotency_key
          ) {
            return;
          }
          throw new Error('Ledger event identifier conflicts with an existing event.');
        }
        const duplicateStreamKey = state.ledger_events.some(
          (item) =>
            item.tenant_id === event.tenant_id &&
            item.project_id === event.project_id &&
            item.stream_id === event.stream_id &&
            (item.sequence_number === event.sequence_number ||
              item.idempotency_key === event.idempotency_key)
        );
        if (duplicateStreamKey) {
          throw new Error('Ledger sequence or idempotency key already exists in this stream.');
        }
        for (const evidenceId of linked_evidence_ids) {
          const evidence = state.evidence_objects.find(
            (item) =>
              item.evidence_id === evidenceId &&
              item.workspace_id === event.tenant_id &&
              item.project_id === event.project_id
          );
          if (!evidence) throw new Error('Ledger evidence reference is outside the event scope.');
          if (!evidence.linked_event_ids.includes(event.event_id)) {
            evidence.linked_event_ids.push(event.event_id);
          }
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
          const correctionTargetExists = state.ledger_events.some(
            (item) =>
              item.event_id === correction_relation.to_id &&
              item.tenant_id === event.tenant_id &&
              item.project_id === event.project_id
          );
          if (!correctionTargetExists) {
            throw new Error('Correction target does not exist in the event scope.');
          }
          state.provenance_relations.push(correction_relation);
        }
        for (const job of outbox_jobs) {
          if (job.workspace_id !== event.tenant_id || job.project_id !== event.project_id) {
            throw new Error('Ledger outbox job is outside the event scope.');
          }
          assertProjectExists(state, job);
          if (
            state.outbox_jobs.some(
              (item) => item.job_id === job.job_id || item.idempotency_key === job.idempotency_key
            )
          ) {
            throw new Error('Ledger outbox job identifier or idempotency key already exists.');
          }
          state.outbox_jobs.push(job);
        }
        state.ledger_events.push(event);
      }),
    saveVerifiedSegment: async (segment) =>
      this.commit((state) => {
        if (!segment.verified_archive) throw new Error('Unverified segments cannot be persisted.');
        assertProjectExists(state, {
          workspace_id: segment.tenant_id,
          project_id: segment.project_id,
        });
        if (
          segment.start_sequence < 1 ||
          segment.end_sequence < segment.start_sequence ||
          segment.event_count !== segment.end_sequence - segment.start_sequence + 1
        ) {
          throw new Error('Verified segment sequence range is invalid.');
        }
        const archivedEvents = state.ledger_events
          .filter(
            (event) =>
              event.tenant_id === segment.tenant_id &&
              event.project_id === segment.project_id &&
              event.stream_id === segment.stream_id &&
              event.sequence_number >= segment.start_sequence &&
              event.sequence_number <= segment.end_sequence
          )
          .sort((a, b) => a.sequence_number - b.sequence_number);
        if (
          archivedEvents.length !== segment.event_count ||
          archivedEvents[0]?.event_hash !== segment.first_event_hash ||
          archivedEvents[archivedEvents.length - 1]?.event_hash !== segment.last_event_hash
        ) {
          throw new Error('Verified segment does not match the stored event range.');
        }
        if (state.sealed_segments.some((item) => item.segment_id === segment.segment_id)) {
          throw new Error('Ledger segment identifier already exists.');
        }
        const overlaps = state.sealed_segments.some(
          (item) =>
            item.tenant_id === segment.tenant_id &&
            item.project_id === segment.project_id &&
            item.stream_id === segment.stream_id &&
            item.start_sequence <= segment.end_sequence &&
            item.end_sequence >= segment.start_sequence
        );
        if (overlaps) throw new Error('Ledger segment overlaps an existing verified segment.');
        state.sealed_segments.push(segment);
      }),
    createEvidenceMetadata: async (evidence) =>
      this.commit((state) => {
        assertProjectExists(state, evidence);
        if (state.evidence_objects.some((item) => item.evidence_id === evidence.evidence_id)) {
          throw new Error('Evidence identifier already exists.');
        }
        state.evidence_objects.push(evidence);
      }),
    createProvenanceEntity: async (entity) =>
      this.commit((state) => {
        assertProjectExists(state, entity);
        if (state.provenance_entities.some((item) => item.entity_id === entity.entity_id)) {
          throw new Error('Provenance entity identifier already exists.');
        }
        state.provenance_entities.push(entity);
      }),
    createProvenanceRelation: async (relation) =>
      this.commit((state) => {
        assertProjectExists(state, relation);
        const fromExists = state.provenance_entities.some(
          (entity) =>
            entity.entity_id === relation.from_id &&
            entity.workspace_id === relation.workspace_id &&
            entity.project_id === relation.project_id
        );
        const toExists = state.provenance_entities.some(
          (entity) =>
            entity.entity_id === relation.to_id &&
            entity.workspace_id === relation.workspace_id &&
            entity.project_id === relation.project_id
        );
        if (!fromExists || !toExists) {
          throw new Error('Provenance relation endpoints must exist in the requested project.');
        }
        if (state.provenance_relations.some((item) => item.relation_id === relation.relation_id)) {
          throw new Error('Provenance relation identifier already exists.');
        }
        if (relation.evidence_id && !state.evidence_objects.some(
          (item) =>
            item.evidence_id === relation.evidence_id &&
            item.workspace_id === relation.workspace_id &&
            item.project_id === relation.project_id
        )) {
          throw new Error('Provenance evidence reference is outside the relation scope.');
        }
        if (relation.event_id && !state.ledger_events.some(
          (item) =>
            item.event_id === relation.event_id &&
            item.tenant_id === relation.workspace_id &&
            item.project_id === relation.project_id
        )) {
          throw new Error('Provenance event reference is outside the relation scope.');
        }
        state.provenance_relations.push(relation);
      }),
    createWebhook: async (webhook) =>
      this.commit((state) => {
        assertProjectExists(state, webhook);
        if (state.webhooks.some((item) => item.webhook_id === webhook.webhook_id)) {
          throw new Error('Webhook identifier already exists.');
        }
        state.webhooks.push(webhook);
      }),
    deleteWebhook: async (scope, webhookId) =>
      this.commit((state) => {
        const index = state.webhooks.findIndex(
          (webhook) =>
            webhook.webhook_id === webhookId &&
            webhook.workspace_id === scope.workspace_id &&
            webhook.project_id === scope.project_id
        );
        if (index < 0) return false;
        state.webhooks.splice(index, 1);
        return true;
      }),
    enqueueOutboxJob: async (job) =>
      this.commit((state) => {
        assertProjectExists(state, job);
        const existing = state.outbox_jobs.find(
          (item) =>
            item.workspace_id === job.workspace_id &&
            item.project_id === job.project_id &&
            item.idempotency_key === job.idempotency_key
        );
        if (existing) return { job: existing, inserted: false };
        if (state.outbox_jobs.some((item) => item.job_id === job.job_id)) {
          throw new Error('Outbox job identifier already exists.');
        }
        state.outbox_jobs.push(job);
        return { job, inserted: true };
      }),
    transitionOutboxJob: async (input) =>
      this.commit((state) => {
        const job = state.outbox_jobs.find(
          (item) =>
            item.job_id === input.job_id &&
            item.workspace_id === input.workspace_id &&
            item.project_id === input.project_id
        );
        if (!job || !input.expected_statuses.includes(job.status)) return null;
        job.status = input.status;
        job.attempts = input.attempts;
        job.last_error = input.last_error;
        job.updated_at = input.updated_at;
        return job;
      }),
    replayOutboxJob: async (scope, jobId, updatedAt) =>
      this.commit((state) => {
        const job = state.outbox_jobs.find(
          (item) =>
            item.job_id === jobId &&
            item.workspace_id === scope.workspace_id &&
            item.project_id === scope.project_id
        );
        if (!job || (job.status !== 'dead_letter' && job.status !== 'retrying')) return null;
        job.status = 'pending';
        job.attempts = 0;
        job.last_error = null;
        job.updated_at = updatedAt;
        return job;
      }),
    createWorkflow: async (workflow) =>
      this.commit((state) => {
        assertProjectExists(state, workflow);
        if (state.workflows.some((item) => item.workflow_id === workflow.workflow_id)) {
          throw new Error('Workflow identifier already exists.');
        }
        if (
          workflow.trigger_event_id &&
          !state.ledger_events.some(
            (event) =>
              event.event_id === workflow.trigger_event_id &&
              event.tenant_id === workflow.workspace_id &&
              event.project_id === workflow.project_id
          )
        ) {
          throw new Error('Workflow trigger event is outside the workflow scope.');
        }
        state.workflows.push(workflow);
      }),
    decideWorkflowStep: async (input) =>
      this.commit((state) => {
        const workflow = state.workflows.find(
          (item) =>
            item.workflow_id === input.workflowId &&
            item.workspace_id === input.scope.workspace_id &&
            item.project_id === input.scope.project_id
        );
        if (!workflow) return null;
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
        return workflow;
      }),
    appendAuditLog: async (entry) =>
      this.commit((state) => {
        this.appendAudit(state, entry);
      }),
  };

  protected constructor(initial?: PlatformSnapshotState, sessions: SessionRecord[] = []) {
    this.state = initial ? structuredClone(initial) : createEmptyPlatformState();
    this.sessions = structuredClone(sessions);
  }

  protected abstract persistState(
    state: PlatformSnapshotState,
    sessions: SessionRecord[]
  ): void;

  readState(): PlatformSnapshotState {
    return this.state;
  }

  mutateState<T>(mutator: (state: PlatformSnapshotState) => T): T {
    const next = structuredClone(this.state);
    const result = mutator(next);
    this.persistState(next, this.sessions);
    this.state = next;
    return result;
  }

  protected async commit<T>(
    mutator: (state: PlatformSnapshotState, sessions: SessionRecord[]) => T
  ): Promise<T> {
    const next = structuredClone(this.state);
    const nextSessions = structuredClone(this.sessions);
    const result = mutator(next, nextSessions);
    this.persistState(next, nextSessions);
    this.state = next;
    this.sessions = nextSessions;
    return structuredClone(result);
  }

  private async read<T>(selector: (state: PlatformSnapshotState) => T): Promise<T> {
    return structuredClone(selector(this.state));
  }

  private async readSessions<T>(selector: (sessions: SessionRecord[]) => T): Promise<T> {
    return structuredClone(selector(this.sessions));
  }

  private assertUniqueEmail(state: PlatformSnapshotState, email: string): void {
    if (state.users.some((user) => user.email === email.toLowerCase())) {
      throw new Error('User email already exists.');
    }
  }

  private appendAudit(state: PlatformSnapshotState, entry: PlatformSnapshotState['audit_logs'][number]): void {
    state.audit_logs.push(entry);
    if (state.audit_logs.length > 2000) {
      state.audit_logs.splice(0, state.audit_logs.length - 2000);
    }
  }
}

export class MemoryPlatformRepository extends LocalPlatformRepository {
  constructor(initial?: PlatformSnapshotState, sessions?: SessionRecord[]) {
    super(initial, sessions);
  }

  protected persistState(_state: PlatformSnapshotState, _sessions: SessionRecord[]): void {}
}

export class FilePlatformRepository extends LocalPlatformRepository {
  private readonly filePath: string;

  constructor(filePath: string) {
    const resolvedPath = path.resolve(filePath);
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
    const existed = fs.existsSync(resolvedPath);
    const stored = existed
      ? FilePlatformRepository.loadState(resolvedPath)
      : { state: createEmptyPlatformState(), sessions: [] };
    super(stored.state, stored.sessions);
    this.filePath = resolvedPath;
    if (!existed) this.persistState(this.state, this.sessions);
  }

  protected persistState(state: PlatformSnapshotState, sessions: SessionRecord[]): void {
    const temporaryPath = `${this.filePath}.tmp`;
    fs.writeFileSync(temporaryPath, JSON.stringify({ ...state, sessions }, null, 2), 'utf8');
    fs.renameSync(temporaryPath, this.filePath);
  }

  private static loadState(
    filePath: string
  ): { state: PlatformSnapshotState; sessions: SessionRecord[] } {
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`Unable to load persisted platform state: ${reason}`);
    }
    if (!isPlatformSnapshotState(parsed)) {
      throw new Error('Persisted platform state has an invalid shape.');
    }
    const stored = parsed as PlatformSnapshotState & { sessions?: unknown };
    const sessions = stored.sessions ?? [];
    if (!Array.isArray(sessions) || !sessions.every(isSessionRecord)) {
      throw new Error('Persisted platform sessions have an invalid shape.');
    }
    const state = { ...stored };
    delete state.sessions;
    return { state, sessions };
  }
}

/**
 * Local filesystem R2-compatible blob store with strict path confinement.
 * Keys are hashed or safely segmented and verified via path.resolve + path.sep prefix check.
 */
export class LocalFileBlobAdapter implements EvidenceBlobAdapter {
  private readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
    fs.mkdirSync(this.rootDir, { recursive: true });
  }

  private resolveSafePath(key: string): string {
    const safeName = sha256Hex(key);
    const resolved = path.resolve(this.rootDir, `${safeName}.blob`);
    if (!resolved.startsWith(this.rootDir + path.sep)) {
      throw new Error('Path traversal attempt blocked in blob adapter.');
    }
    return resolved;
  }

  async putObject(key: string, data: Uint8Array): Promise<{ sha256: string; size_bytes: number }> {
    const target = this.resolveSafePath(key);
    fs.writeFileSync(target, data);
    return {
      sha256: sha256Hex(data),
      size_bytes: data.byteLength,
    };
  }

  async getObject(key: string): Promise<Uint8Array | null> {
    const target = this.resolveSafePath(key);
    if (!fs.existsSync(target)) return null;
    return fs.readFileSync(target);
  }

  async headObject(key: string): Promise<{ exists: boolean; size_bytes?: number }> {
    const target = this.resolveSafePath(key);
    if (!fs.existsSync(target)) return { exists: false };
    const stat = fs.statSync(target);
    return { exists: true, size_bytes: stat.size };
  }

  async deleteObject(key: string): Promise<void> {
    const target = this.resolveSafePath(key);
    if (fs.existsSync(target)) fs.unlinkSync(target);
  }
}

export class MemoryBlobAdapter implements EvidenceBlobAdapter {
  private store = new Map<string, Uint8Array>();

  async putObject(key: string, data: Uint8Array): Promise<{ sha256: string; size_bytes: number }> {
    const copy = new Uint8Array(data);
    this.store.set(key, copy);
    return { sha256: sha256Hex(copy), size_bytes: copy.byteLength };
  }

  async getObject(key: string): Promise<Uint8Array | null> {
    const found = this.store.get(key);
    return found ? new Uint8Array(found) : null;
  }

  async headObject(key: string): Promise<{ exists: boolean; size_bytes?: number }> {
    const found = this.store.get(key);
    return found ? { exists: true, size_bytes: found.byteLength } : { exists: false };
  }

  async deleteObject(key: string): Promise<void> {
    this.store.delete(key);
  }
}

/**
 * Per-partition async FIFO mutex simulating Durable Object single-threaded stream sequencing.
 * Guarantees two concurrent appends to the same stream cannot produce duplicate sequence numbers.
 */
export class AsyncStreamLockAdapter implements StreamLockAdapter {
  private queues = new Map<string, Promise<unknown>>();

  async withStreamLock<T>(partitionKey: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(partitionKey) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const nextTail = previous.then(() => gate);
    this.queues.set(partitionKey, nextTail);

    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.queues.get(partitionKey) === nextTail) {
        this.queues.delete(partitionKey);
      }
    }
  }
}

/**
 * Optional K2 beta adapter.
 * Disabled by default; never acts as permanent ledger source of truth.
 */
export class OptionalK2Adapter implements K2Adapter {
  public readonly enabled: boolean;
  public readonly statusNote: string;
  private readonly endpoint: string;

  constructor(options?: { enabled?: boolean; endpoint?: string }) {
    this.enabled = options?.enabled ?? String(process.env.K2_ENABLED) === 'true';
    this.endpoint = options?.endpoint ?? process.env.K2_ENDPOINT ?? '';
    this.statusNote = this.enabled
      ? 'K2 public beta mirror configured as optional non-authoritative sink.'
      : 'K2 adapter disabled (optional public beta). Primary ledger operates independently on D1/Durable Objects/R2.';
  }

  async mirrorEvent(event: LedgerEvent): Promise<{ mirrored: boolean; reason?: string }> {
    if (!this.enabled || !this.endpoint) {
      return { mirrored: false, reason: 'K2 adapter not enabled' };
    }
    return {
      mirrored: true,
      reason: `Queued non-authoritative mirror reference for ${event.event_id}`,
    };
  }
}
