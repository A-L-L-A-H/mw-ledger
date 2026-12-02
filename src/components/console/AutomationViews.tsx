import { useEffect, useState, type FormEvent } from 'react';
import { Check, RefreshCw, Trash2, Webhook, X } from 'lucide-react';
import type {
  LedgerEvent,
  OutboxJob,
  WebhookSubscription,
  WorkflowInstance,
} from '../../../packages/contracts';
import { ApiClientError, apiRequest } from '../../lib/api';
import type { ConsoleContextProps, ConsoleSectionId } from './types';

export function AutomationViews({
  section,
  ctx,
}: {
  section: ConsoleSectionId;
  ctx: ConsoleContextProps;
}) {
  const wsId = ctx.activeWorkspace?.workspace_id;
  const projId = ctx.activeProject?.project_id;

  const [webhooks, setWebhooks] = useState<WebhookSubscription[]>([]);
  const [jobs, setJobs] = useState<OutboxJob[]>([]);
  const [workflows, setWorkflows] = useState<WorkflowInstance[]>([]);
  const [recentEvents, setRecentEvents] = useState<LedgerEvent[]>([]);

  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Webhook form
  const [whName, setWhName] = useState('');
  const [whUrl, setWhUrl] = useState('');

  // Workflow form
  const [wfName, setWfName] = useState('');
  const [wfApprovalLabel, setWfApprovalLabel] = useState('Human Witness Sign-off');

  const loadData = async () => {
    if (!wsId || !projId) return;
    try {
      const [whRes, wfRes, evRes] = await Promise.all([
        apiRequest<{ webhooks: WebhookSubscription[]; outbox_jobs: OutboxJob[] }>(
          'GET',
          `/v1/workspaces/${wsId}/projects/${projId}/webhooks`
        ),
        apiRequest<{ workflows: WorkflowInstance[] }>(
          'GET',
          `/v1/workspaces/${wsId}/projects/${projId}/workflows`
        ),
        apiRequest<{ events: LedgerEvent[] }>(
          'GET',
          `/v1/workspaces/${wsId}/projects/${projId}/ledger/events`
        ),
      ]);
      setWebhooks(whRes.webhooks);
      setJobs(whRes.outbox_jobs);
      setWorkflows(wfRes.workflows);
      setRecentEvents(evRes.events.slice(-10).reverse());
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to load automation data.');
    }
  };

  useEffect(() => {
    setError(null);
    setFeedback(null);
    void loadData();
  }, [wsId, projId, section]);

  if (!wsId || !projId) {
    return (
      <div className="p-8 border border-[#111111]/20 bg-[#FFFFFF] text-xs text-[#4A463F]">
        Select or create a workspace and project first to configure Automation Garage.
      </div>
    );
  }

  const handleCreateWebhook = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    try {
      await apiRequest('POST', `/v1/workspaces/${wsId}/projects/${projId}/webhooks`, {
        name: whName,
        target_url: whUrl,
        event_types: ['*'],
      });
      setWhName('');
      setWhUrl('');
      setFeedback('SSRF-validated webhook registered.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to register webhook.');
    }
  };

  const handleDeleteWebhook = async (webhookId: string) => {
    try {
      await apiRequest('DELETE', `/v1/workspaces/${wsId}/projects/${projId}/webhooks/${webhookId}`);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Delete failed.');
    }
  };

  const handleReplayJob = async (jobId: string) => {
    setError(null);
    try {
      await apiRequest('POST', `/v1/workspaces/${wsId}/projects/${projId}/outbox/${jobId}/replay`, {});
      setFeedback(`Requeued dead-letter job ${jobId} for idempotent delivery.`);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Replay failed.');
    }
  };

  const handleCreateWorkflow = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('POST', `/v1/workspaces/${wsId}/projects/${projId}/workflows`, {
        name: wfName,
        approval_label: wfApprovalLabel,
      });
      setWfName('');
      setFeedback('Workflow instance created and awaiting human approval.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Workflow creation failed.');
    }
  };

  const handleDecideWorkflow = async (workflowId: string, decision: 'approved' | 'rejected') => {
    setError(null);
    try {
      await apiRequest(
        'POST',
        `/v1/workspaces/${wsId}/projects/${projId}/workflows/${workflowId}/decision`,
        { decision, note: `Decided in Automation Garage (${decision})` }
      );
      setFeedback(`Workflow ${workflowId} marked ${decision}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Workflow decision failed.');
    }
  };

  if (section === 'realtime') {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="font-display text-2xl font-extrabold">Realtime Feed</h1>
            <p className="text-xs text-[#4A463F] mt-1">
              Recent recorded events emitted across project streams. WebSocket subscriptions are
              bridged through Durable Objects in Cloudflare deployments.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border border-[#111111]/25 bg-[#FFFFFF] cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Refresh Feed
          </button>
        </div>

        <div className="border border-[#111111]/20 bg-[#FFFFFF]">
          {recentEvents.length === 0 ? (
            <div className="p-8 text-center text-xs text-[#4A463F]">
              No realtime events emitted for this project yet.
            </div>
          ) : (
            <div className="divide-y divide-[#111111]/10 text-xs font-mono">
              {recentEvents.map((ev) => (
                <div key={ev.event_id} className="px-4 py-3 flex justify-between gap-4">
                  <span>
                    <strong className="text-[#FF5412]">{ev.stream_id}</strong> #{ev.sequence_number}{' '}
                    · {ev.event_type} ({ev.classification})
                  </span>
                  <span className="text-[#4A463F]">{new Date(ev.recorded_at).toLocaleTimeString()}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (section === 'functions') {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="font-display text-2xl font-extrabold">Functions &amp; Transactional Outbox</h1>
          <p className="text-xs text-[#4A463F] mt-1">
            Durable outbox queue decoupling ledger SQLite transactions from asynchronous Queue/webhook
            delivery, with Dead-Letter Queue (DLQ) replay.
          </p>
        </div>

        {error && <div className="p-3 text-xs bg-[#FEF2F2] text-[#B91C1C] border border-[#B91C1C]/40">{error}</div>}
        {feedback && <div className="p-3 text-xs bg-[#F0FDF4] text-[#15803D] border border-[#15803D]/40">{feedback}</div>}

        <div className="border border-[#111111]/20 bg-[#FFFFFF] overflow-x-auto">
          <div className="px-4 py-3 border-b border-[#111111]/15">
            <h2 className="text-sm font-bold">Outbox &amp; DLQ Jobs ({jobs.length})</h2>
          </div>
          {jobs.length === 0 ? (
            <div className="p-8 text-center text-xs text-[#4A463F]">
              0 outbox jobs queued. Register a webhook and append a ledger event to enqueue a durable
              delivery job.
            </div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="bg-[#FAF7F0] border-b border-[#111111]/15 font-mono text-[#4A463F]">
                <tr>
                  <th className="px-4 py-2.5">Job ID</th>
                  <th className="px-4 py-2.5">Kind</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Attempts</th>
                  <th className="px-4 py-2.5 text-right">Recovery</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#111111]/10">
                {jobs.map((j) => (
                  <tr key={j.job_id}>
                    <td className="px-4 py-2.5 font-mono">{j.job_id}</td>
                    <td className="px-4 py-2.5 font-mono">{j.kind}</td>
                    <td className="px-4 py-2.5 font-mono font-semibold">{j.status}</td>
                    <td className="px-4 py-2.5 font-mono-tabular">
                      {j.attempts}/{j.max_attempts}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {(j.status === 'dead_letter' || j.status === 'retrying') && (
                        <button
                          type="button"
                          onClick={() => void handleReplayJob(j.job_id)}
                          className="text-xs font-semibold text-[#FF5412] hover:underline cursor-pointer"
                        >
                          Replay Job
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    );
  }

  if (section === 'workflows') {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="font-display text-2xl font-extrabold">Workflows &amp; Human Approvals</h1>
          <p className="text-xs text-[#4A463F] mt-1">
            Durable multi-step operations supporting explicit human sign-off before sealing or
            downstream dispatch.
          </p>
        </div>

        {error && <div className="p-3 text-xs bg-[#FEF2F2] text-[#B91C1C] border border-[#B91C1C]/40">{error}</div>}
        {feedback && <div className="p-3 text-xs bg-[#F0FDF4] text-[#15803D] border border-[#15803D]/40">{feedback}</div>}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 space-y-4">
            {workflows.length === 0 ? (
              <div className="p-8 border border-[#111111]/20 bg-[#FFFFFF] text-center text-xs text-[#4A463F]">
                0 workflow instances active. Start a human-approval workflow on the right.
              </div>
            ) : (
              workflows.map((wf) => (
                <div key={wf.workflow_id} className="border border-[#111111]/20 bg-[#FFFFFF] p-4 space-y-3">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <p className="font-bold text-sm">{wf.name}</p>
                      <p className="font-mono text-[11px] text-[#4A463F]">
                        {wf.workflow_id} · status: {wf.status}
                      </p>
                    </div>
                    {wf.status === 'pending_approval' && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleDecideWorkflow(wf.workflow_id, 'approved')}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-bold bg-[#15803D] text-[#FFFFFF] cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" /> Approve
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDecideWorkflow(wf.workflow_id, 'rejected')}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-bold bg-[#B91C1C] text-[#FFFFFF] cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" /> Reject
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs font-mono">
                    {wf.steps.map((st) => (
                      <div key={st.step_id} className="p-2.5 bg-[#FAF7F0] border border-[#111111]/15">
                        <p className="font-semibold text-[#111111]">{st.label}</p>
                        <p className="text-[11px] text-[#4A463F] mt-1">{st.status}</p>
                      </div>
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>

          <form
            onSubmit={handleCreateWorkflow}
            className="lg:col-span-5 border border-[#111111]/20 bg-[#FFFFFF] p-5 space-y-3"
          >
            <h2 className="text-sm font-bold">Start Approval Workflow</h2>
            <div>
              <label htmlFor="wf-name" className="block text-xs font-semibold mb-1">
                Workflow Name
              </label>
              <input
                id="wf-name"
                required
                value={wfName}
                onChange={(e) => setWfName(e.target.value)}
                placeholder="e.g. Monthly Checkpoint Seal"
                className="w-full px-3 py-2 text-xs border border-[#111111]/25 bg-[#FAF7F0]"
              />
            </div>
            <div>
              <label htmlFor="wf-label" className="block text-xs font-semibold mb-1">
                Human Approval Step Label
              </label>
              <input
                id="wf-label"
                required
                value={wfApprovalLabel}
                onChange={(e) => setWfApprovalLabel(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-[#111111]/25 bg-[#FAF7F0]"
              />
            </div>
            <button
              type="submit"
              className="w-full py-2 text-xs font-bold bg-[#111111] text-[#FFD426] hover:bg-[#FF5412] hover:text-[#FFFFFF] cursor-pointer"
            >
              Launch Workflow
            </button>
          </form>
        </div>
      </div>
    );
  }

  // Default: Webhooks
  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-extrabold">Webhooks</h1>
        <p className="text-xs text-[#4A463F] mt-1">
          Outbound event delivery endpoints guarded against SSRF (loopback, private IPv4, and cloud
          metadata endpoints are rejected on registration).
        </p>
      </div>

      {error && <div className="p-3 text-xs bg-[#FEF2F2] text-[#B91C1C] border border-[#B91C1C]/40">{error}</div>}
      {feedback && <div className="p-3 text-xs bg-[#F0FDF4] text-[#15803D] border border-[#15803D]/40">{feedback}</div>}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 border border-[#111111]/20 bg-[#FFFFFF]">
          <div className="px-4 py-3 border-b border-[#111111]/15">
            <h2 className="text-sm font-bold">Configured Webhooks ({webhooks.length})</h2>
          </div>
          {webhooks.length === 0 ? (
            <div className="p-8 text-center text-xs text-[#4A463F]">0 webhooks configured.</div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="bg-[#FAF7F0] border-b border-[#111111]/15 font-mono text-[#4A463F]">
                <tr>
                  <th className="px-4 py-2.5">Name</th>
                  <th className="px-4 py-2.5">Target URL</th>
                  <th className="px-4 py-2.5">Retries</th>
                  <th className="px-4 py-2.5 text-right">Remove</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#111111]/10">
                {webhooks.map((w) => (
                  <tr key={w.webhook_id}>
                    <td className="px-4 py-2.5 font-semibold">{w.name}</td>
                    <td className="px-4 py-2.5 font-mono text-[#4A463F]">{w.target_url}</td>
                    <td className="px-4 py-2.5 font-mono-tabular">{w.max_retries}</td>
                    <td className="px-4 py-2.5 text-right">
                      <button
                        type="button"
                        aria-label={`Delete webhook ${w.name}`}
                        onClick={() => void handleDeleteWebhook(w.webhook_id)}
                        className="text-[#B91C1C] cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5 inline" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <form
          onSubmit={handleCreateWebhook}
          className="lg:col-span-5 border border-[#111111]/20 bg-[#FFFFFF] p-5 space-y-3"
        >
          <h2 className="text-sm font-bold flex items-center gap-1.5">
            <Webhook className="w-4 h-4 text-[#FF5412]" /> Register Webhook
          </h2>
          <div>
            <label htmlFor="wh-name" className="block text-xs font-semibold mb-1">
              Subscription Name
            </label>
            <input
              id="wh-name"
              required
              value={whName}
              onChange={(e) => setWhName(e.target.value)}
              placeholder="e.g. MoonWitness Indexer"
              className="w-full px-3 py-2 text-xs border border-[#111111]/25 bg-[#FAF7F0]"
            />
          </div>
          <div>
            <label htmlFor="wh-url" className="block text-xs font-semibold mb-1">
              HTTPS Target URL
            </label>
            <input
              id="wh-url"
              required
              type="url"
              value={whUrl}
              onChange={(e) => setWhUrl(e.target.value)}
              placeholder="https://hooks.example.org/rockit"
              className="w-full px-3 py-2 text-xs font-mono border border-[#111111]/25 bg-[#FAF7F0]"
            />
          </div>
          <button
            type="submit"
            className="w-full py-2 text-xs font-bold bg-[#FF5412] text-[#FFFFFF] border border-[#111111] hover:bg-[#D93F04] cursor-pointer"
          >
            Add Webhook
          </button>
        </form>
      </div>
    </div>
  );
}
