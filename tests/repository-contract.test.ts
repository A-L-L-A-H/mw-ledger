import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  AuditLogEntry,
  DynamicRecord,
  LedgerAppendProjection,
  OutboxJob,
  PlatformTransactions,
  ProjectScope,
  RecordReadRepository,
  UserAccount,
} from '../packages/contracts';

test('record reads require workspace and project scope', async () => {
  let observedScope: ProjectScope | null = null;
  const records: Pick<RecordReadRepository, 'getRecord'> = {
    async getRecord(scope): Promise<DynamicRecord | null> {
      observedScope = scope;
      return null;
    },
  };

  const scope = { workspace_id: 'wks_alpha', project_id: 'prj_alpha' };
  assert.equal(await records.getRecord(scope, 'mdl_alpha', 'rec_alpha'), null);
  assert.deepEqual(observedScope, scope);
});

test('transaction ports model atomic bootstrap, projection, and idempotent outbox writes', async () => {
  const operations: string[] = [];
  const transactions: Pick<
    PlatformTransactions,
    'createFirstAdmin' | 'appendLedgerProjection' | 'enqueueOutboxJob'
  > = {
    async createFirstAdmin(user, audit) {
      operations.push(`bootstrap:${user.user_id}:${audit.actor_id}`);
      return 'already_initialized';
    },
    async appendLedgerProjection(input: LedgerAppendProjection) {
      operations.push(
        `ledger:${input.event.event_id}:${input.linked_evidence_ids.length}:${input.correction_relation ? 1 : 0}:${input.outbox_jobs.length}`
      );
    },
    async enqueueOutboxJob(job: OutboxJob) {
      operations.push(`outbox:${job.idempotency_key}`);
      return { job, inserted: false };
    },
  };

  const user: UserAccount = {
    user_id: 'usr_alpha',
    email: 'owner@example.test',
    display_name: 'Owner',
    password_hash: 'hash',
    password_salt: 'salt',
    is_platform_admin: true,
    created_at: '2026-01-01T00:00:00.000Z',
  };
  const audit: AuditLogEntry = {
    audit_id: 'aud_alpha',
    workspace_id: null,
    project_id: null,
    actor_id: user.user_id,
    action: 'auth.bootstrap_admin',
    resource_type: 'user',
    resource_id: user.user_id,
    outcome: 'allowed',
    detail: 'Initial admin claim',
    created_at: '2026-01-01T00:00:00.000Z',
  };
  const job: OutboxJob = {
    job_id: 'job_alpha',
    workspace_id: 'wks_alpha',
    project_id: 'prj_alpha',
    kind: 'webhook_delivery',
    idempotency_key: 'wh:alpha:event-alpha',
    payload: { event_id: 'event-alpha' },
    status: 'pending',
    attempts: 0,
    max_attempts: 3,
    last_error: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  };
  const projection: LedgerAppendProjection = {
    event: {
      event_id: 'event-alpha',
      tenant_id: 'wks_alpha',
      project_id: 'prj_alpha',
      stream_id: 'stream.alpha',
      sequence_number: 1,
      event_type: 'record.created',
      actor_id: user.user_id,
      source: 'test',
      occurred_at: '2026-01-01T00:00:00.000Z',
      recorded_at: '2026-01-01T00:00:00.000Z',
      classification: 'observation',
      schema_version: '1.0.0',
      idempotency_key: 'idem-alpha',
      payload: {},
      evidence_references: [],
      previous_hash: '0'.repeat(64),
      event_hash: '1'.repeat(64),
      signature: 'signature',
      key_id: 'key-alpha',
      attestation_type: 'application_signature',
    },
    linked_evidence_ids: [],
    correction_relation: null,
    outbox_jobs: [job],
  };

  assert.equal(await transactions.createFirstAdmin(user, audit), 'already_initialized');
  await transactions.appendLedgerProjection(projection);
  assert.deepEqual(await transactions.enqueueOutboxJob(job), { job, inserted: false });
  assert.deepEqual(operations, [
    'bootstrap:usr_alpha:usr_alpha',
    'ledger:event-alpha:0:0:1',
    'outbox:wh:alpha:event-alpha',
  ]);
});

test('transaction errors remain rejected instead of becoming successful fallbacks', async () => {
  const failure = new Error('D1 write failed');
  const transactions: Pick<PlatformTransactions, 'createFirstAdmin'> = {
    async createFirstAdmin(): Promise<'created' | 'already_initialized'> {
      throw failure;
    },
  };

  const user: UserAccount = {
    user_id: 'usr_alpha',
    email: 'owner@example.test',
    display_name: 'Owner',
    password_hash: 'hash',
    password_salt: 'salt',
    is_platform_admin: true,
    created_at: '2026-01-01T00:00:00.000Z',
  };
  const audit: AuditLogEntry = {
    audit_id: 'aud_alpha',
    workspace_id: null,
    project_id: null,
    actor_id: user.user_id,
    action: 'auth.bootstrap_admin',
    resource_type: 'user',
    resource_id: user.user_id,
    outcome: 'allowed',
    detail: 'Initial admin claim',
    created_at: '2026-01-01T00:00:00.000Z',
  };

  await assert.rejects(transactions.createFirstAdmin(user, audit), (error) => error === failure);
});
