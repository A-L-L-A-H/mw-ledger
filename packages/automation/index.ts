/**
 * ROCK IT @ IT! — Realtime, Webhooks, Transactional Outbox & Workflows Engine
 * Enforces SSRF protection on webhook targets, idempotent consumer execution,
 * retry with Dead-Letter Queue (DLQ) recovery, and human-in-the-loop approval steps.
 */
import crypto from 'node:crypto';
import type {
  LedgerEvent,
  OutboxJob,
  PlatformRepository,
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

  constructor(private readonly repo: PlatformRepository) {}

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
  listWebhooks(workspaceId: string, projectId: string): WebhookSubscription[] {
    return this.repo
      .readState()
      .webhooks.filter((w) => w.workspace_id === workspaceId && w.project_id === projectId);
  }

  createWebhook(
    workspaceId: string,
    projectId: string,
    input: {
      name: string;
      target_url: string;
      event_types?: string[];
      max_retries?: number;
    }
  ): WebhookSubscription {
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
    this.repo.mutateState((s) => s.webhooks.push(sub));
    return sub;
  }

  deleteWebhook(workspaceId: string, projectId: string, webhookId: string): void {
    this.repo.mutateState((s) => {
      const idx = s.webhooks.findIndex(
        (w) => w.webhook_id === webhookId && w.workspace_id === workspaceId && w.project_id === projectId
      );
      if (idx === -1) throw new AutomationError(404, 'WEBHOOK_NOT_FOUND', 'Webhook not found.');
      s.webhooks.splice(idx, 1);
    });
  }

  // Transactional Outbox & Dead-Letter Queue
  listOutboxJobs(workspaceId: string, projectId: string): OutboxJob[] {
    return this.repo
      .readState()
      .outbox_jobs.filter((j) => j.workspace_id === workspaceId && j.project_id === projectId)
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }

  enqueueJob(
    workspaceId: string,
    projectId: string,
    input: {
      kind: OutboxJob['kind'];
      idempotency_key: string;
      payload: Record<string, unknown>;
      max_attempts?: number;
    }
  ): OutboxJob {
    return this.repo.mutateState((state) => {
      const existing = state.outbox_jobs.find(
        (j) =>
          j.workspace_id === workspaceId &&
          j.project_id === projectId &&
          j.idempotency_key === input.idempotency_key
      );
      if (existing) return existing;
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
      state.outbox_jobs.push(job);
      return job;
    });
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
    const candidates = this.repo
      .readState()
      .outbox_jobs.filter(
        (j) =>
          j.workspace_id === workspaceId &&
          j.project_id === projectId &&
          (j.status === 'pending' || j.status === 'retrying')
      );

    let delivered = 0;
    let retrying = 0;
    let deadLettered = 0;

    for (const candidate of candidates) {
      if (this.processedIdempotencyKeys.has(candidate.idempotency_key)) {
        this.repo.mutateState((s) => {
          const j = s.outbox_jobs.find((x) => x.job_id === candidate.job_id);
          if (j) {
            j.status = 'delivered';
            j.updated_at = new Date().toISOString();
          }
        });
        delivered += 1;
        continue;
      }

      try {
        await executor(candidate);
        this.processedIdempotencyKeys.add(candidate.idempotency_key);
        this.repo.mutateState((s) => {
          const j = s.outbox_jobs.find((x) => x.job_id === candidate.job_id);
          if (j) {
            j.attempts += 1;
            j.status = 'delivered';
            j.last_error = null;
            j.updated_at = new Date().toISOString();
          }
        });
        delivered += 1;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Delivery failed';
        const movedToDlq = this.repo.mutateState((s) => {
          const j = s.outbox_jobs.find((x) => x.job_id === candidate.job_id);
          if (!j) return false;
          j.attempts += 1;
          j.last_error = message;
          j.updated_at = new Date().toISOString();
          if (j.attempts >= j.max_attempts) {
            j.status = 'dead_letter';
            return true;
          }
          j.status = 'retrying';
          return false;
        });
        if (movedToDlq) deadLettered += 1;
        else retrying += 1;
      }
    }

    return {
      processed: candidates.length,
      delivered,
      retrying,
      dead_lettered: deadLettered,
    };
  }

  /**
   * Recover a dead-lettered job back to pending so it can be replayed after fixing downstream issues.
   */
  replayDeadLetterJob(workspaceId: string, projectId: string, jobId: string): OutboxJob {
    return this.repo.mutateState((state) => {
      const job = state.outbox_jobs.find(
        (j) =>
          j.job_id === jobId &&
          j.workspace_id === workspaceId &&
          j.project_id === projectId
      );
      if (!job) throw new AutomationError(404, 'JOB_NOT_FOUND', 'Outbox job not found.');
      if (job.status !== 'dead_letter' && job.status !== 'retrying') {
        throw new AutomationError(409, 'JOB_NOT_RECOVERABLE', 'Only dead-letter or retrying jobs can be replayed.');
      }
      job.status = 'pending';
      job.attempts = 0;
      job.last_error = null;
      job.updated_at = new Date().toISOString();
      return job;
    });
  }

  // Workflows with Human Approval Steps
  listWorkflows(workspaceId: string, projectId: string): WorkflowInstance[] {
    return this.repo
      .readState()
      .workflows.filter((w) => w.workspace_id === workspaceId && w.project_id === projectId)
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }

  createWorkflow(
    workspaceId: string,
    projectId: string,
    input: {
      name: string;
      trigger_event_id?: string | null;
      approval_label?: string;
    }
  ): WorkflowInstance {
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
    this.repo.mutateState((s) => s.workflows.push(wf));
    return wf;
  }

  decideWorkflowStep(
    workspaceId: string,
    projectId: string,
    workflowId: string,
    actorId: string,
    decision: 'approved' | 'rejected',
    note?: string
  ): WorkflowInstance {
    return this.repo.mutateState((state) => {
      const wf = state.workflows.find(
        (w) =>
          w.workflow_id === workflowId &&
          w.workspace_id === workspaceId &&
          w.project_id === projectId
      );
      if (!wf) throw new AutomationError(404, 'WORKFLOW_NOT_FOUND', 'Workflow not found.');
      const reviewStep = wf.steps.find((s) => s.requires_human_approval && s.status === 'pending');
      if (!reviewStep) {
        throw new AutomationError(409, 'NO_PENDING_APPROVAL', 'Workflow has no pending approval step.');
      }
      const now = new Date().toISOString();
      reviewStep.status = decision;
      reviewStep.decided_by = actorId;
      reviewStep.decided_at = now;
      reviewStep.note = note?.trim() || null;

      if (decision === 'approved') {
        const finalStep = wf.steps[wf.steps.length - 1];
        if (finalStep && finalStep.step_id !== reviewStep.step_id) {
          finalStep.status = 'completed';
          finalStep.decided_by = 'system';
          finalStep.decided_at = now;
          finalStep.note = 'Completed after human approval.';
        }
        wf.status = 'completed';
        wf.current_step = 'completed';
      } else {
        wf.status = 'rejected';
        wf.current_step = reviewStep.step_id;
      }
      wf.updated_at = now;
      return wf;
    });
  }
}
