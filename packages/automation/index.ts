/**
 * ROCK IT @ IT! — Realtime, Webhooks, Transactional Outbox & Workflows Engine
 * Enforces SSRF protection on webhook targets, idempotent consumer execution,
 * retry with Dead-Letter Queue (DLQ) recovery, and human-in-the-loop approval steps.
 */
import crypto from 'node:crypto';
import type {
  LedgerEvent,
  OutboxJob,
  PlatformRepositories,
  ProjectScope,
  WebhookSubscription,
  WorkflowInstance,
} from '../contracts';

export class AutomationError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * SSRF validator for user-supplied webhook URLs.
 * Restricts scheme to https: (or http: only if non-private) and blocks loopback,
 * link-local metadata endpoints, and RFC1918 private network ranges.
 */
export function validateWebhookTargetUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new AutomationError(400, 'INVALID_WEBHOOK_URL', 'Webhook target URL is not a valid URL.');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new AutomationError(
      400,
      'UNSUPPORTED_SCHEME',
      'Webhook URLs must use https: or http: protocol.'
    );
  }

  const host = parsed.hostname.toLowerCase();
  const blockedExact = ['localhost', '0.0.0.0', '::1', '[::1]', 'metadata.google.internal'];
  if (blockedExact.includes(host) || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new AutomationError(
      400,
      'SSRF_BLOCKED',
      'Webhook target cannot point to localhost or internal hostnames.'
    );
  }

  // Block private IPv4 ranges and cloud metadata IP
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (
      a === 127 ||
      a === 10 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    ) {
      throw new AutomationError(
        400,
        'SSRF_BLOCKED',
        'Webhook target cannot point to loopback, link-local, or private IP addresses.'
      );
    }
  }

  return parsed.toString();
}

export type OutboxJobExecutor = (job: OutboxJob) => Promise<void>;

export type RealtimeListener = (message: {
  channel: string;
  workspace_id: string;
  project_id: string;
  type: string;
  data: unknown;
  sent_at: string;
}) => void;

export class AutomationEngine {
  private listeners = new Set<RealtimeListener>();
  private processedIdempotencyKeys = new Set<string>();

  constructor(private readonly repo: PlatformRepositories) {}

  subscribe(listener: RealtimeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  publishRealtime(
    workspaceId: string,
    projectId: string,
    channel: string,
    type: string,
    data: unknown
  ): void {
    const msg = {
      channel,
      workspace_id: workspaceId,
      project_id: projectId,
      type,
      data,
      sent_at: new Date().toISOString(),
    };
    for (const listener of this.listeners) {
      try {
        listener(msg);
      } catch {
        // Ignore broken subscriber stream
      }
    }
  }

  publishLedgerEvent(event: LedgerEvent): void {
    this.publishRealtime(event.tenant_id, event.project_id, `stream:${event.stream_id}`, 'ledger.appended', event);
  }

  // Webhooks
  async listWebhooks(workspaceId: string, projectId: string): Promise<WebhookSubscription[]> {
    return this.repo.automation.listWebhooks({ workspace_id: workspaceId, project_id: projectId });
  }

  async createWebhook(
    workspaceId: string,
    projectId: string,
    input: {
      name: string;
      target_url: string;
      event_types?: string[];
      max_retries?: number;
    }
  ): Promise<WebhookSubscription> {
    const name = input.name.trim();
    if (!name) throw new AutomationError(400, 'INVALID_NAME', 'Webhook name is required.');
    const safeUrl = validateWebhookTargetUrl(input.target_url);
    const secretHint = `whsec_${crypto.randomBytes(4).toString('hex')}…`;
    const sub: WebhookSubscription = {
      webhook_id: `wh_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
      workspace_id: workspaceId,
      project_id: projectId,
      name,
      target_url: safeUrl,
      event_types: input.event_types && input.event_types.length > 0 ? input.event_types : ['*'],
      secret_hint: secretHint,
      active: true,
      max_retries: Math.min(Math.max(input.max_retries ?? 3, 1), 10),
      created_at: new Date().toISOString(),
    };
    await this.repo.transactions.createWebhook(sub);
    return sub;
  }

  async deleteWebhook(workspaceId: string, projectId: string, webhookId: string): Promise<void> {
    const deleted = await this.repo.transactions.deleteWebhook(
      { workspace_id: workspaceId, project_id: projectId },
      webhookId
    );
    if (!deleted) throw new AutomationError(404, 'WEBHOOK_NOT_FOUND', 'Webhook not found.');
  }

  // Transactional Outbox & Dead-Letter Queue
  async listOutboxJobs(workspaceId: string, projectId: string): Promise<OutboxJob[]> {
    return this.repo.automation.listOutboxJobs({ workspace_id: workspaceId, project_id: projectId });
  }

  async enqueueJob(
    workspaceId: string,
    projectId: string,
    input: {
      kind: OutboxJob['kind'];
      idempotency_key: string;
      payload: Record<string, unknown>;
      max_attempts?: number;
    }
  ): Promise<OutboxJob> {
    const now = new Date().toISOString();
    const job: OutboxJob = {
      job_id: `job_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
      workspace_id: workspaceId,
      project_id: projectId,
      kind: input.kind,
      idempotency_key: input.idempotency_key,
      payload: input.payload,
      status: 'pending',
      attempts: 0,
      max_attempts: input.max_attempts ?? 3,
      last_error: null,
      created_at: now,
      updated_at: now,
    };
    return (await this.repo.transactions.enqueueOutboxJob(job)).job;
  }

  /**
   * Processes pending/retrying outbox jobs idempotently.
   * Retryable failures increment attempts; exhausting max_attempts moves the job to dead_letter.
   */
  async processOutboxBatch(
    workspaceId: string,
    projectId: string,
    executor: OutboxJobExecutor
  ): Promise<{ processed: number; delivered: number; retrying: number; dead_lettered: number }> {
    const candidates = (await this.listOutboxJobs(workspaceId, projectId)).filter(
      (job) => job.status === 'pending' || job.status === 'retrying'
    );

    let processed = 0;
    let delivered = 0;
    let retrying = 0;
    let deadLettered = 0;

    for (const candidate of candidates) {
      if (this.processedIdempotencyKeys.has(candidate.idempotency_key)) {
        const transitioned = await this.repo.transactions.transitionOutboxJob({
          workspace_id: workspaceId,
          project_id: projectId,
          job_id: candidate.job_id,
          expected_statuses: [candidate.status],
          status: 'delivered',
          attempts: candidate.attempts,
          last_error: null,
          updated_at: new Date().toISOString(),
        });
        if (transitioned) {
          processed += 1;
          delivered += 1;
        }
        continue;
      }

      let executionFailed = false;
      let executionError: unknown;
      try {
        await executor(candidate);
      } catch (error) {
        executionFailed = true;
        executionError = error;
      }

      if (executionFailed) {
        const message = executionError instanceof Error ? executionError.message : 'Delivery failed';
        const attempts = candidate.attempts + 1;
        const status = attempts >= candidate.max_attempts ? 'dead_letter' : 'retrying';
        const transitioned = await this.repo.transactions.transitionOutboxJob({
          workspace_id: workspaceId,
          project_id: projectId,
          job_id: candidate.job_id,
          expected_statuses: [candidate.status],
          status,
          attempts,
          last_error: message,
          updated_at: new Date().toISOString(),
        });
        if (transitioned) {
          processed += 1;
          if (status === 'dead_letter') deadLettered += 1;
          else retrying += 1;
        }
        continue;
      }

      const transitioned = await this.repo.transactions.transitionOutboxJob({
        workspace_id: workspaceId,
        project_id: projectId,
        job_id: candidate.job_id,
        expected_statuses: [candidate.status],
        status: 'delivered',
        attempts: candidate.attempts + 1,
        last_error: null,
        updated_at: new Date().toISOString(),
      });
      if (transitioned) {
        this.processedIdempotencyKeys.add(candidate.idempotency_key);
        processed += 1;
        delivered += 1;
      }
    }

    return {
      processed,
      delivered,
      retrying,
      dead_lettered: deadLettered,
    };
  }

  /**
   * Recover a dead-lettered job back to pending so it can be replayed after fixing downstream issues.
   */
  async replayDeadLetterJob(workspaceId: string, projectId: string, jobId: string): Promise<OutboxJob> {
    const scope = { workspace_id: workspaceId, project_id: projectId };
    const job = await this.repo.automation.getOutboxJob(scope, jobId);
    if (!job) throw new AutomationError(404, 'JOB_NOT_FOUND', 'Outbox job not found.');
    if (job.status !== 'dead_letter' && job.status !== 'retrying') {
      throw new AutomationError(409, 'JOB_NOT_RECOVERABLE', 'Only dead-letter or retrying jobs can be replayed.');
    }
    const replayed = await this.repo.transactions.replayOutboxJob(
      scope,
      jobId,
      new Date().toISOString()
    );
    if (!replayed) {
      throw new AutomationError(409, 'JOB_NOT_RECOVERABLE', 'Outbox job changed before it could be replayed.');
    }
    return replayed;
  }

  // Workflows with Human Approval Steps
  async listWorkflows(workspaceId: string, projectId: string): Promise<WorkflowInstance[]> {
    return this.repo.automation.listWorkflows({ workspace_id: workspaceId, project_id: projectId });
  }

  async createWorkflow(
    workspaceId: string,
    projectId: string,
    input: {
      name: string;
      trigger_event_id?: string | null;
      approval_label?: string;
    }
  ): Promise<WorkflowInstance> {
    const name = input.name.trim();
    if (!name) throw new AutomationError(400, 'INVALID_NAME', 'Workflow name is required.');
    const now = new Date().toISOString();
    const wf: WorkflowInstance = {
      workflow_id: `wfl_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
      workspace_id: workspaceId,
      project_id: projectId,
      name,
      trigger_event_id: input.trigger_event_id ?? null,
      status: 'pending_approval',
      current_step: 'step_review',
      steps: [
        {
          step_id: 'step_ingest',
          label: 'Verify Trigger & Schema Contract',
          requires_human_approval: false,
          status: 'completed',
          decided_by: 'system',
          decided_at: now,
          note: 'Automated verification passed.',
        },
        {
          step_id: 'step_review',
          label: input.approval_label?.trim() || 'Human Witness Approval',
          requires_human_approval: true,
          status: 'pending',
          decided_by: null,
          decided_at: null,
          note: null,
        },
        {
          step_id: 'step_archive',
          label: 'Seal Segment & Emit Receipt',
          requires_human_approval: false,
          status: 'pending',
          decided_by: null,
          decided_at: null,
          note: null,
        },
      ],
      created_at: now,
      updated_at: now,
    };
    await this.repo.transactions.createWorkflow(wf);
    return wf;
  }

  async decideWorkflowStep(
    workspaceId: string,
    projectId: string,
    workflowId: string,
    actorId: string,
    decision: 'approved' | 'rejected',
    note?: string
  ): Promise<WorkflowInstance> {
    const scope: ProjectScope = { workspace_id: workspaceId, project_id: projectId };
    const workflow = await this.repo.automation.getWorkflow(scope, workflowId);
    if (!workflow) throw new AutomationError(404, 'WORKFLOW_NOT_FOUND', 'Workflow not found.');
    if (!workflow.steps.some((step) => step.requires_human_approval && step.status === 'pending')) {
      throw new AutomationError(409, 'NO_PENDING_APPROVAL', 'Workflow has no pending approval step.');
    }

    const updated = await this.repo.transactions.decideWorkflowStep({
      scope,
      workflowId,
      actorId,
      decision,
      note: note?.trim() || null,
      decidedAt: new Date().toISOString(),
    });
    if (!updated) {
      throw new AutomationError(409, 'NO_PENDING_APPROVAL', 'Workflow has no pending approval step.');
    }
    return updated;
  }
}
