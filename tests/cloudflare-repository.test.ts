/// <reference types="@cloudflare/workers-types" />
/// <reference types="@cloudflare/vitest-plugin/types" />

import type { D1Migration } from '@cloudflare/vitest-plugin';
import type { D1Database } from '@cloudflare/workers-types';
import { env } from 'cloudflare:workers';
import { applyD1Migrations, reset } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import type {
  ApiKeyRecord,
  AuditLogEntry,
  DynamicRecord,
  EnvironmentConfig,
  EvidenceObject,
  LedgerAppendProjection,
  LedgerEvent,
  ModelDefinition,
  ModelMigrationEntry,
  OutboxJob,
  ProvenanceEntity,
  ProvenanceRelation,
  Project,
  SessionRecord,
  UserAccount,
  VerifiedSealedSegmentManifest,
  WebhookSubscription,
  WorkflowInstance,
  Workspace,
  WorkspaceMembership,
} from '../packages/contracts';
import { D1PlatformRepository } from '../packages/adapters/cloudflare';

declare global {
  namespace Cloudflare {
    interface Env {
      DB: D1Database;
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}

function makeUser(userId: string, isPlatformAdmin = false): UserAccount {
  return {
    user_id: userId,
    email: `${userId}@example.test`,
    display_name: userId,
    password_hash: 'test-hash',
    password_salt: 'test-salt',
    is_platform_admin: isPlatformAdmin,
    created_at: '2026-01-01T00:00:00.000Z',
  };
}

function makeAudit(auditId: string, actorId: string): AuditLogEntry {
  return {
    audit_id: auditId,
    workspace_id: null,
    project_id: null,
    actor_id: actorId,
    action: 'test.seed',
    resource_type: 'test',
    resource_id: auditId,
    outcome: 'allowed',
    detail: 'D1 repository test fixture',
    created_at: '2026-01-01T00:00:00.000Z',
  };
}

function makeWorkspace(
  workspaceId: string,
  ownerUserId: string,
  slug: string
): { workspace: Workspace; ownerMembership: WorkspaceMembership } {
  return {
    workspace: {
      workspace_id: workspaceId,
      slug,
      name: `Workspace ${slug}`,
      description: '',
      owner_user_id: ownerUserId,
      created_at: '2026-01-01T00:00:00.000Z',
    },
    ownerMembership: {
      membership_id: `mem_${workspaceId}`,
      workspace_id: workspaceId,
      user_id: ownerUserId,
      role: 'owner',
      created_at: '2026-01-01T00:00:00.000Z',
    },
  };
}

function makeProject(projectId: string, workspaceId: string, slug: string): Project {
  return {
    project_id: projectId,
    workspace_id: workspaceId,
    slug,
    name: slug,
    description: '',
    ecosystem_app: 'test',
    created_at: '2026-01-01T00:00:00.000Z',
  };
}

function makeModel(modelId: string, projectId: string, workspaceId: string): ModelDefinition {
  return {
    model_id: modelId,
    workspace_id: workspaceId,
    project_id: projectId,
    slug: 'unique-label',
    name: 'Unique label',
    description: '',
    version: 1,
    fields: [{ name: 'label', type: 'string', required: true, unique: true }],
    indexes: [],
    permissions: { read: ['owner'], create: ['owner'], update: ['owner'], delete: ['owner'] },
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  };
}

function makeMigration(model: ModelDefinition, migrationId: string): ModelMigrationEntry {
  return {
    migration_id: migrationId,
    model_id: model.model_id,
    workspace_id: model.workspace_id,
    project_id: model.project_id,
    version: model.version,
    summary: 'Initial model version',
    schema_snapshot: model,
    created_by: model.workspace_id,
    created_at: '2026-01-01T00:00:00.000Z',
  };
}

function makeRecord(
  recordId: string,
  model: ModelDefinition,
  label: string
): DynamicRecord {
  return {
    record_id: recordId,
    workspace_id: model.workspace_id,
    project_id: model.project_id,
    model_id: model.model_id,
    model_slug: model.slug,
    schema_version: model.version,
    data: { label },
    created_by: model.workspace_id,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  };
}

describe('D1PlatformRepository', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  });

  it('atomically claims bootstrap and persists rows across repository instances', async () => {
    const repository = new D1PlatformRepository(env.DB);
    const first = makeUser('usr_first', true);
    const competing = makeUser('usr_competing', true);
    const [firstResult, competingResult] = await Promise.all([
      repository.transactions.createFirstAdmin(first, makeAudit('aud_first', first.user_id)),
      repository.transactions.createFirstAdmin(
        competing,
        makeAudit('aud_competing', competing.user_id)
      ),
    ]);

    expect([firstResult, competingResult].filter((result) => result === 'created')).toHaveLength(1);
    expect([firstResult, competingResult].filter((result) => result === 'already_initialized')).toHaveLength(1);

    const reopenedRepository = new D1PlatformRepository(env.DB);
    const persistedUser = await reopenedRepository.identity.getUserById(
      firstResult === 'created' ? first.user_id : competing.user_id
    );
    expect(persistedUser?.is_platform_admin).toBe(true);
    const auditCount = await env.DB
      .prepare('SELECT COUNT(*) AS count FROM audit_logs')
      .first<{ count: number }>();
    expect(auditCount?.count).toBe(1);
    expect(await reopenedRepository.identity.countUsers()).toBe(1);
  });

  it('binds values and denies records from another workspace', async () => {
    const repository = new D1PlatformRepository(env.DB);
    const owner = makeUser('usr_first', true);
    const otherOwner = makeUser('usr_second');
    expect(
      await repository.transactions.createFirstAdmin(owner, makeAudit('aud_first', owner.user_id))
    ).toBe('created');
    await repository.transactions.createUserWithAudit(
      otherOwner,
      makeAudit('aud_second_user', otherOwner.user_id)
    );

    const workspaceA = makeWorkspace('wks_alpha', owner.user_id, 'alpha');
    const workspaceB = makeWorkspace('wks_beta', otherOwner.user_id, 'beta');
    await repository.transactions.createWorkspaceWithOwner(workspaceA);
    await repository.transactions.createWorkspaceWithOwner(workspaceB);

    const maliciousName = `Alpha'); DELETE FROM users; --`;
    const projectA = { ...makeProject('prj_alpha', 'wks_alpha', 'alpha'), name: maliciousName };
    const projectB = makeProject('prj_beta', 'wks_beta', 'beta');
    await repository.transactions.createProjectWithEnvironments({ project: projectA, environments: [] });
    await repository.transactions.createProjectWithEnvironments({ project: projectB, environments: [] });

    const modelA = makeModel('mdl_alpha', projectA.project_id, projectA.workspace_id);
    const modelB = makeModel('mdl_beta', projectB.project_id, projectB.workspace_id);
    await repository.transactions.createModelWithMigration({
      model: modelA,
      migration: makeMigration(modelA, 'mig_alpha'),
    });
    await repository.transactions.createModelWithMigration({
      model: modelB,
      migration: makeMigration(modelB, 'mig_beta'),
    });
    const recordB = makeRecord('rec_beta', modelB, 'beta-only');
    await repository.transactions.createRecord(recordB);

    expect(
      await repository.records.getRecord(
        { workspace_id: 'wks_alpha', project_id: 'prj_alpha' },
        modelB.model_id,
        recordB.record_id
      )
    ).toBeNull();
    expect((await repository.projects.getProject({ workspace_id: 'wks_alpha', project_id: 'prj_alpha' }))?.name)
      .toBe(maliciousName);
    expect(await repository.identity.countUsers()).toBe(2);
  });

  it('enforces model slug and dynamic field uniqueness', async () => {
    const repository = new D1PlatformRepository(env.DB);
    const owner = makeUser('usr_first', true);
    expect(
      await repository.transactions.createFirstAdmin(owner, makeAudit('aud_first', owner.user_id))
    ).toBe('created');
    const model = makeModel('mdl_unique', 'prj_unique', 'wks_unique');
    const { workspace, ownerMembership } = makeWorkspace(
      'wks_unique',
      'usr_first',
      'unique'
    );
    await repository.transactions.createWorkspaceWithOwner({ workspace, ownerMembership });
    const project = makeProject('prj_unique', workspace.workspace_id, 'unique');
    await repository.transactions.createProjectWithEnvironments({ project, environments: [] });
    await repository.transactions.createModelWithMigration({
      model,
      migration: makeMigration(model, 'mig_unique'),
    });
    await expect(
      repository.transactions.createModelWithMigration({
        model: { ...model, model_id: 'mdl_duplicate', version: 1 },
        migration: makeMigration({ ...model, model_id: 'mdl_duplicate' }, 'mig_duplicate'),
      })
    ).rejects.toThrow();
    await repository.transactions.createRecord(makeRecord('rec_unique_a', model, 'same'));
    await expect(
      repository.transactions.createRecord(makeRecord('rec_unique_b', model, 'same'))
    ).rejects.toThrow(/unique model field/i);

    const apiKey: ApiKeyRecord = {
      api_key_id: 'key_unique_a',
      workspace_id: workspace.workspace_id,
      project_id: project.project_id,
      name: 'Test key',
      prefix: 'rk_test',
      key_hash: 'same-key-hash',
      role: 'owner',
      scopes: ['*'],
      created_by: owner.user_id,
      created_at: '2026-01-01T00:00:00.000Z',
      rotated_from_id: null,
      revoked_at: null,
      last_used_at: null,
    };
    await repository.transactions.createApiKeyWithAudit({
      apiKey,
      audit: makeAudit('aud_key_a', owner.user_id),
    });
    await expect(
      repository.transactions.createApiKeyWithAudit({
        apiKey: { ...apiKey, api_key_id: 'key_unique_b' },
        audit: makeAudit('aud_key_b', owner.user_id),
      })
    ).rejects.toThrow();

    const event: LedgerEvent = {
      event_id: 'evt_unique_a',
      tenant_id: workspace.workspace_id,
      project_id: project.project_id,
      stream_id: 'stream_unique',
      sequence_number: 1,
      event_type: 'test.created',
      actor_id: owner.user_id,
      source: 'test',
      occurred_at: '2026-01-01T00:00:00.000Z',
      recorded_at: '2026-01-01T00:00:00.000Z',
      classification: 'observation',
      schema_version: '1.0.0',
      idempotency_key: 'idem_unique_a',
      payload: {},
      evidence_references: [],
      previous_hash: '0'.repeat(64),
      event_hash: '1'.repeat(64),
      signature: 'test-signature',
      key_id: 'test-key',
      attestation_type: 'application_signature',
    };
    const append = (ledgerEvent: LedgerEvent, outboxJobs: OutboxJob[] = []): LedgerAppendProjection => ({
      event: ledgerEvent,
      linked_evidence_ids: [],
      correction_relation: null,
      outbox_jobs: outboxJobs,
    });
    await repository.transactions.appendLedgerProjection(append(event));
    await expect(
      repository.transactions.appendLedgerProjection(
        append({
          ...event,
          event_id: 'evt_duplicate_sequence',
          idempotency_key: 'idem_unique_b',
          event_hash: '2'.repeat(64),
        })
      )
    ).rejects.toThrow();
    await expect(
      repository.transactions.appendLedgerProjection(
        append({
          ...event,
          event_id: 'evt_duplicate_idempotency',
          sequence_number: 2,
          event_hash: '3'.repeat(64),
        })
      )
    ).rejects.toThrow();

    const job: OutboxJob = {
      job_id: 'job_unique_a',
      workspace_id: workspace.workspace_id,
      project_id: project.project_id,
      kind: 'webhook_delivery',
      idempotency_key: 'outbox-unique',
      payload: { event_id: event.event_id },
      status: 'pending',
      attempts: 0,
      max_attempts: 3,
      last_error: null,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    };

    const atomicJob: OutboxJob = {
      ...job,
      job_id: 'job_atomic_append',
      idempotency_key: 'outbox-atomic-append',
      payload: { event_id: 'evt_atomic_append' },
    };
    const atomicEvent = {
      ...event,
      event_id: 'evt_atomic_append',
      stream_id: 'stream_atomic_append',
      idempotency_key: 'idem_atomic_append',
      event_hash: '4'.repeat(64),
    };
    await repository.transactions.appendLedgerProjection(append(atomicEvent, [atomicJob]));
    expect(
      await repository.automation.getOutboxJob(
        { workspace_id: workspace.workspace_id, project_id: project.project_id },
        atomicJob.job_id
      )
    ).toEqual(atomicJob);

    const failedAtomicJob = { ...atomicJob, job_id: 'job_atomic_rollback', idempotency_key: 'outbox-atomic-rollback' };
    await expect(
      repository.transactions.appendLedgerProjection(
        append(
          { ...atomicEvent, event_id: 'evt_atomic_rollback', idempotency_key: 'idem_atomic_rollback' },
          [failedAtomicJob]
        )
      )
    ).rejects.toThrow();
    expect(
      await repository.automation.getOutboxJob(
        { workspace_id: workspace.workspace_id, project_id: project.project_id },
        failedAtomicJob.job_id
      )
    ).toBeNull();

    expect(await repository.transactions.enqueueOutboxJob(job)).toEqual({ job, inserted: true });
    expect(
      await repository.transactions.enqueueOutboxJob({
        ...job,
        job_id: 'job_unique_b',
        payload: { event_id: 'another-event' },
      })
    ).toEqual({ job, inserted: false });
  });

  it('persists and reads the remaining scoped repository entities', async () => {
    const repository = new D1PlatformRepository(env.DB);
    const user = makeUser('usr_entities', true);
    expect(
      await repository.transactions.createFirstAdmin(user, makeAudit('aud_entities_init', user.user_id))
    ).toBe('created');

    const session: SessionRecord = {
      session_id: 'ses_entities',
      user_id: user.user_id,
      token_hash: 'session-token-hash',
      expires_at: '2027-01-01T00:00:00.000Z',
      revoked_at: null,
      created_at: '2026-01-01T00:00:00.000Z',
    };
    await repository.transactions.createSession(session);
    expect(await repository.identity.getSessionByTokenHash(session.token_hash)).toEqual(session);

    const { workspace, ownerMembership } = makeWorkspace(
      'wks_entities',
      user.user_id,
      'entities'
    );
    await repository.transactions.createWorkspaceWithOwner({ workspace, ownerMembership });
    expect(await repository.workspaces.getWorkspace(workspace.workspace_id)).toEqual(workspace);
    expect(await repository.workspaces.getWorkspaceBySlug(workspace.slug)).toEqual(workspace);
    expect(await repository.workspaces.getMembership(workspace.workspace_id, user.user_id)).toEqual(
      ownerMembership
    );
    expect(await repository.workspaces.listWorkspacesForUser(user.user_id)).toHaveLength(1);

    const project = makeProject('prj_entities', workspace.workspace_id, 'entities');
    const environment: EnvironmentConfig = {
      environment_id: 'env_entities',
      project_id: project.project_id,
      workspace_id: workspace.workspace_id,
      name: 'development',
      retention_days_default: 30,
      signing_key_id: 'test-key',
      k2_mirror_enabled: false,
      created_at: '2026-01-01T00:00:00.000Z',
    };
    await repository.transactions.createProjectWithEnvironments({
      project,
      environments: [environment],
    });
    expect(await repository.projects.getProjectBySlug(workspace.workspace_id, project.slug)).toEqual(project);
    expect(await repository.projects.listProjects(workspace.workspace_id)).toEqual([project]);
    expect(await repository.projects.listEnvironments({
      workspace_id: workspace.workspace_id,
      project_id: project.project_id,
    })).toEqual([environment]);

    const model = makeModel('mdl_entities', project.project_id, workspace.workspace_id);
    await repository.transactions.createModelWithMigration({
      model,
      migration: makeMigration(model, 'mig_entities_v1'),
    });
    const record = makeRecord('rec_entities', model, 'one');
    await repository.transactions.createRecord(record);
    expect(
      await repository.records.queryRecords(
        { workspace_id: workspace.workspace_id, project_id: project.project_id },
        model.model_id,
        { filters: [{ field: 'label', op: 'eq', value: 'one' }] }
      )
    ).toMatchObject({ items: [record], total: 1 });

    const apiKey: ApiKeyRecord = {
      api_key_id: 'key_entities',
      workspace_id: workspace.workspace_id,
      project_id: project.project_id,
      name: 'Entity test key',
      prefix: 'rk_test',
      key_hash: 'entities-key-hash',
      role: 'owner',
      scopes: ['read'],
      created_by: user.user_id,
      created_at: '2026-01-01T00:00:00.000Z',
      rotated_from_id: null,
      revoked_at: null,
      last_used_at: null,
    };
    await repository.transactions.createApiKeyWithAudit({
      apiKey,
      audit: makeAudit('aud_entities_key', user.user_id),
    });
    expect(await repository.identity.getApiKeyByHash(apiKey.key_hash)).toMatchObject(apiKey);
    expect(await repository.transactions.touchApiKey(workspace.workspace_id, apiKey.api_key_id, '2026-01-02T00:00:00.000Z')).toBe(true);
    expect(
      await repository.transactions.revokeApiKeyWithAudit({
        workspaceId: workspace.workspace_id,
        apiKeyId: apiKey.api_key_id,
        revokedAt: '2026-01-03T00:00:00.000Z',
        audit: makeAudit('aud_entities_revoke', user.user_id),
      })
    ).toMatchObject({
      ...apiKey,
      last_used_at: '2026-01-02T00:00:00.000Z',
      revoked_at: '2026-01-03T00:00:00.000Z',
    });

    const evidence: EvidenceObject = {
      evidence_id: 'ev_entities',
      workspace_id: workspace.workspace_id,
      project_id: project.project_id,
      filename: 'source.txt',
      content_type: 'text/plain',
      size_bytes: 10,
      sha256: 'a'.repeat(64),
      storage_key: 'evidence/source.txt',
      retention_policy: 'none',
      retention_until: null,
      classification: 'observation',
      description: '',
      linked_event_ids: [],
      linked_entity_ids: [],
      uploaded_by: user.user_id,
      created_at: '2026-01-01T00:00:00.000Z',
    };
    await repository.transactions.createEvidenceMetadata(evidence);
    const event: LedgerEvent = {
      event_id: 'evt_entities',
      tenant_id: workspace.workspace_id,
      project_id: project.project_id,
      stream_id: 'stream_entities',
      sequence_number: 1,
      event_type: 'record.created',
      actor_id: user.user_id,
      source: 'test',
      occurred_at: '2026-01-01T00:00:00.000Z',
      recorded_at: '2026-01-01T00:00:00.000Z',
      classification: 'observation',
      schema_version: '1.0.0',
      idempotency_key: 'idem_entities',
      payload: {},
      evidence_references: [evidence.evidence_id],
      previous_hash: '0'.repeat(64),
      event_hash: '1'.repeat(64),
      signature: 'test-signature',
      key_id: 'test-key',
      attestation_type: 'application_signature',
    };
    await repository.transactions.appendLedgerProjection({
      event,
      linked_evidence_ids: [evidence.evidence_id],
      correction_relation: null,
      outbox_jobs: [],
    });
    expect(await repository.ledger.getEvent({ workspace_id: workspace.workspace_id, project_id: project.project_id }, event.event_id))
      .toEqual(event);
    expect(await repository.ledger.getEventByIdempotencyKey(
      { workspace_id: workspace.workspace_id, project_id: project.project_id },
      event.stream_id,
      event.idempotency_key
    )).toEqual(event);
    expect((await repository.ledger.listStreams({
      workspace_id: workspace.workspace_id,
      project_id: project.project_id,
    }))[0]).toMatchObject({ stream_id: event.stream_id, event_count: 1, latest_hash: event.event_hash });
    expect((await repository.evidence.getEvidence(
      { workspace_id: workspace.workspace_id, project_id: project.project_id },
      evidence.evidence_id
    ))?.linked_event_ids).toEqual([event.event_id]);

    const segment: VerifiedSealedSegmentManifest = {
      segment_id: 'seg_entities',
      tenant_id: workspace.workspace_id,
      project_id: project.project_id,
      stream_id: event.stream_id,
      start_sequence: 1,
      end_sequence: 1,
      event_count: 1,
      first_event_hash: event.event_hash,
      last_event_hash: event.event_hash,
      merkle_root: 'b'.repeat(64),
      archive_key: 'segments/entities.json',
      archive_sha256: 'c'.repeat(64),
      sealed_at: '2026-01-02T00:00:00.000Z',
      attestation_type: 'segment_integrity_proof',
      key_id: 'test-key',
      signature: 'segment-signature',
      verified_archive: true,
    };
    await repository.transactions.saveVerifiedSegment(segment);
    expect(await repository.ledger.getSegment(
      { workspace_id: workspace.workspace_id, project_id: project.project_id },
      segment.segment_id
    )).toEqual(segment);

    const source: ProvenanceEntity = {
      entity_id: 'ent_source',
      workspace_id: workspace.workspace_id,
      project_id: project.project_id,
      kind: 'source',
      name: 'Source',
      external_ref: '',
      is_derived: false,
      metadata: {},
      created_at: '2026-01-01T00:00:00.000Z',
    };
    const artifact: ProvenanceEntity = { ...source, entity_id: 'ent_artifact', kind: 'artifact' };
    await repository.transactions.createProvenanceEntity(source);
    await repository.transactions.createProvenanceEntity(artifact);
    const relation: ProvenanceRelation = {
      relation_id: 'rel_entities',
      workspace_id: workspace.workspace_id,
      project_id: project.project_id,
      from_id: source.entity_id,
      to_id: artifact.entity_id,
      relation_type: 'cites_evidence',
      evidence_id: evidence.evidence_id,
      event_id: event.event_id,
      is_derived: false,
      created_at: '2026-01-02T00:00:00.000Z',
    };
    await repository.transactions.createProvenanceRelation(relation);
    expect(await repository.provenance.listEntities({
      workspace_id: workspace.workspace_id,
      project_id: project.project_id,
    })).toHaveLength(2);
    expect(await repository.provenance.listRelations({
      workspace_id: workspace.workspace_id,
      project_id: project.project_id,
    })).toEqual([relation]);

    const webhook: WebhookSubscription = {
      webhook_id: 'wh_entities',
      workspace_id: workspace.workspace_id,
      project_id: project.project_id,
      name: 'Entity webhook',
      target_url: 'https://example.test/hook',
      event_types: ['record.created'],
      secret_hint: 'test',
      active: true,
      max_retries: 3,
      created_at: '2026-01-01T00:00:00.000Z',
    };
    await repository.transactions.createWebhook(webhook);
    expect(await repository.automation.getWebhook(
      { workspace_id: workspace.workspace_id, project_id: project.project_id },
      webhook.webhook_id
    )).toEqual(webhook);

    const job: OutboxJob = {
      job_id: 'job_entities',
      workspace_id: workspace.workspace_id,
      project_id: project.project_id,
      kind: 'webhook_delivery',
      idempotency_key: 'job-entities-idem',
      payload: { event_id: event.event_id },
      status: 'pending',
      attempts: 0,
      max_attempts: 3,
      last_error: null,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    };
    await repository.transactions.enqueueOutboxJob(job);
    expect(await repository.transactions.transitionOutboxJob({
      workspace_id: workspace.workspace_id,
      project_id: project.project_id,
      job_id: job.job_id,
      expected_statuses: ['pending'],
      status: 'retrying',
      attempts: 1,
      last_error: 'retry',
      updated_at: '2026-01-02T00:00:00.000Z',
    })).toMatchObject({ status: 'retrying', attempts: 1 });
    expect(await repository.transactions.replayOutboxJob(
      { workspace_id: workspace.workspace_id, project_id: project.project_id },
      job.job_id,
      '2026-01-03T00:00:00.000Z'
    )).toMatchObject({ status: 'pending', attempts: 0, last_error: null });
    expect(await repository.automation.listOutboxJobs({
      workspace_id: workspace.workspace_id,
      project_id: project.project_id,
    })).toHaveLength(1);

    const workflow: WorkflowInstance = {
      workflow_id: 'wf_entities',
      workspace_id: workspace.workspace_id,
      project_id: project.project_id,
      name: 'Approval',
      trigger_event_id: event.event_id,
      status: 'pending_approval',
      current_step: 'review',
      steps: [
        {
          step_id: 'review',
          label: 'Review',
          requires_human_approval: true,
          status: 'pending',
          decided_by: null,
          decided_at: null,
          note: null,
        },
        {
          step_id: 'finish',
          label: 'Finish',
          requires_human_approval: false,
          status: 'pending',
          decided_by: null,
          decided_at: null,
          note: null,
        },
      ],
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    };
    await repository.transactions.createWorkflow(workflow);
    expect(await repository.transactions.decideWorkflowStep({
      scope: { workspace_id: workspace.workspace_id, project_id: project.project_id },
      workflowId: workflow.workflow_id,
      actorId: user.user_id,
      decision: 'approved',
      note: 'Approved',
      decidedAt: '2026-01-03T00:00:00.000Z',
    })).toMatchObject({ status: 'completed', current_step: 'completed' });
    expect(await repository.automation.listWorkflows({
      workspace_id: workspace.workspace_id,
      project_id: project.project_id,
    })).toHaveLength(1);

    await repository.transactions.appendAuditLog({
      ...makeAudit('aud_scoped_entities', user.user_id),
      workspace_id: workspace.workspace_id,
      project_id: project.project_id,
    });
    expect((await repository.audit.listAuditLogs({
      workspace_id: workspace.workspace_id,
      project_id: project.project_id,
    })).total).toBe(1);
    expect(await repository.analytics.getProjectSnapshot({
      workspace_id: workspace.workspace_id,
      project_id: project.project_id,
    })).toMatchObject({
      models: 1,
      records: 1,
      streams: 1,
      ledger_events: 1,
      sealed_segments: 1,
      evidence_objects: 1,
      webhooks: 1,
      outbox_pending: 1,
      workflows_pending_approval: 0,
      audit_events: 1,
      events_by_classification: { observation: 1 },
    });

    expect(await repository.transactions.deleteWebhook(
      { workspace_id: workspace.workspace_id, project_id: project.project_id },
      webhook.webhook_id
    )).toBe(true);
    expect(await repository.transactions.deleteRecord(
      { workspace_id: workspace.workspace_id, project_id: project.project_id },
      model.model_id,
      record.record_id
    )).toBe(true);
  });
});
