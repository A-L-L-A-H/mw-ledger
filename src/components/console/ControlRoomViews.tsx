import { useEffect, useState, type FormEvent } from 'react';
import { Database, FolderPlus, Layers, Plus, RefreshCw } from 'lucide-react';
import type { EnvironmentConfig } from '../../../packages/contracts';
import { ApiClientError, apiRequest } from '../../lib/api';
import type { ConsoleContextProps, ConsoleSectionId } from './types';

interface AnalyticsPayload {
  authoritative: boolean;
  computed_at: string;
  counts: {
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
  };
  events_by_classification: Record<string, number>;
  active_signing_key_id: string;
  k2_adapter: { enabled: boolean; note: string };
}

export function ControlRoomViews({
  section,
  ctx,
}: {
  section: ConsoleSectionId;
  ctx: ConsoleContextProps;
}) {
  const [analytics, setAnalytics] = useState<AnalyticsPayload | null>(null);
  const [environments, setEnvironments] = useState<EnvironmentConfig[]>([]);
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Create Workspace state
  const [wsSlug, setWsSlug] = useState('');
  const [wsName, setWsName] = useState('');
  const [wsDesc, setWsDesc] = useState('');

  // Create Project state
  const [projSlug, setProjSlug] = useState('');
  const [projName, setProjName] = useState('');
  const [projApp, setProjApp] = useState('MoonWitness');
  const [projDesc, setProjDesc] = useState('');

  const loadOverview = async () => {
    if (!ctx.activeWorkspace || !ctx.activeProject) {
      setAnalytics(null);
      setEnvironments([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [an, envRes] = await Promise.all([
        apiRequest<AnalyticsPayload>(
          'GET',
          `/v1/workspaces/${ctx.activeWorkspace.workspace_id}/projects/${ctx.activeProject.project_id}/analytics`
        ),
        apiRequest<{ environments: EnvironmentConfig[] }>(
          'GET',
          `/v1/workspaces/${ctx.activeWorkspace.workspace_id}/projects/${ctx.activeProject.project_id}/environments`
        ),
      ]);
      setAnalytics(an);
      setEnvironments(envRes.environments);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to load project state.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadOverview();
  }, [ctx.activeWorkspace?.workspace_id, ctx.activeProject?.project_id, section]);

  const handleCreateWorkspace = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ workspace: { workspace_id: string; name: string } }>(
        'POST',
        '/v1/workspaces',
        { slug: wsSlug, name: wsName, description: wsDesc }
      );
      setWsSlug('');
      setWsName('');
      setWsDesc('');
      setFeedback(`Workspace '${res.workspace.name}' created.`);
      await ctx.onRefreshContext(res.workspace.workspace_id);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to create workspace.');
    }
  };

  const handleCreateProject = async (e: FormEvent) => {
    e.preventDefault();
    if (!ctx.activeWorkspace) return;
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ project: { project_id: string; name: string } }>(
        'POST',
        `/v1/workspaces/${ctx.activeWorkspace.workspace_id}/projects`,
        { slug: projSlug, name: projName, ecosystem_app: projApp, description: projDesc }
      );
      setProjSlug('');
      setProjName('');
      setProjDesc('');
      setFeedback(`Project '${res.project.name}' created with dev/staging/production environments.`);
      await ctx.onRefreshContext(ctx.activeWorkspace.workspace_id, res.project.project_id);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to create project.');
    }
  };

  const handleSeedSample = async () => {
    if (!ctx.activeWorkspace) return;
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ project: { project_id: string; name: string } }>(
        'POST',
        `/v1/workspaces/${ctx.activeWorkspace.workspace_id}/seed-sample`,
        {}
      );
      setFeedback(
        `Seeded reference project '${res.project.name}' with real model, SHA-256 evidence, and signed Raqib–Atid ledger events.`
      );
      await ctx.onRefreshContext(ctx.activeWorkspace.workspace_id, res.project.project_id);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to seed sample project.');
    }
  };

  if (section === 'workspaces') {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="font-display text-2xl font-extrabold">Workspaces</h1>
            <p className="text-xs text-[#4A463F] mt-1">
              Strict tenant isolation boundaries. Users and API keys cannot query across workspaces.
            </p>
          </div>
        </div>

        {error && <div className="p-3 text-xs bg-[#FEF2F2] text-[#B91C1C] border border-[#B91C1C]/40">{error}</div>}
        {feedback && <div className="p-3 text-xs bg-[#F0FDF4] text-[#15803D] border border-[#15803D]/40">{feedback}</div>}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 border border-[#111111]/20 bg-[#FFFFFF]">
            <div className="px-4 py-3 border-b border-[#111111]/15 flex items-center justify-between">
              <h2 className="text-sm font-bold">Authorized Workspaces ({ctx.workspaces.length})</h2>
            </div>
            {ctx.workspaces.length === 0 ? (
              <div className="p-8 text-center text-xs text-[#4A463F]">
                No workspaces exist yet. Create your first tenant workspace using the form on the right.
              </div>
            ) : (
              <table className="w-full text-left text-xs">
                <thead className="bg-[#FAF7F0] border-b border-[#111111]/15 font-mono text-[#4A463F]">
                  <tr>
                    <th className="px-4 py-2.5">Workspace</th>
                    <th className="px-4 py-2.5">Slug</th>
                    <th className="px-4 py-2.5">Role</th>
                    <th className="px-4 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#111111]/10">
                  {ctx.workspaces.map((ws) => (
                    <tr key={ws.workspace_id} className="hover:bg-[#FAF7F0]">
                      <td className="px-4 py-2.5 font-semibold">{ws.name}</td>
                      <td className="px-4 py-2.5 font-mono text-[#4A463F]">{ws.slug}</td>
                      <td className="px-4 py-2.5 font-mono">{ws.role}</td>
                      <td className="px-4 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => ctx.onSelectWorkspace(ws.workspace_id)}
                          className="text-xs font-semibold text-[#FF5412] hover:underline cursor-pointer"
                        >
                          {ctx.activeWorkspace?.workspace_id === ws.workspace_id ? 'Active' : 'Select'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <form
            onSubmit={handleCreateWorkspace}
            className="lg:col-span-5 border border-[#111111]/20 bg-[#FFFFFF] p-5 space-y-3"
          >
            <h2 className="text-sm font-bold flex items-center gap-1.5">
              <Plus className="w-4 h-4 text-[#FF5412]" /> Create Workspace
            </h2>
            <div>
              <label htmlFor="ws-name" className="block text-xs font-semibold mb-1">
                Workspace Name
              </label>
              <input
                id="ws-name"
                required
                value={wsName}
                onChange={(e) => {
                  setWsName(e.target.value);
                  if (!wsSlug) {
                    setWsSlug(e.target.value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''));
                  }
                }}
                placeholder="e.g. MoonWitness Core"
                className="w-full px-3 py-2 text-xs border border-[#111111]/25 bg-[#FAF7F0]"
              />
            </div>
            <div>
              <label htmlFor="ws-slug" className="block text-xs font-semibold mb-1">
                Slug
              </label>
              <input
                id="ws-slug"
                required
                value={wsSlug}
                onChange={(e) => setWsSlug(e.target.value)}
                placeholder="moonwitness-core"
                className="w-full px-3 py-2 text-xs font-mono border border-[#111111]/25 bg-[#FAF7F0]"
              />
            </div>
            <div>
              <label htmlFor="ws-desc" className="block text-xs font-semibold mb-1">
                Description
              </label>
              <input
                id="ws-desc"
                value={wsDesc}
                onChange={(e) => setWsDesc(e.target.value)}
                placeholder="Tenant boundary description"
                className="w-full px-3 py-2 text-xs border border-[#111111]/25 bg-[#FAF7F0]"
              />
            </div>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-bold bg-[#111111] text-[#FFD426] hover:bg-[#FF5412] hover:text-[#FFFFFF] transition-colors cursor-pointer"
            >
              Create Workspace
            </button>
          </form>
        </div>
      </div>
    );
  }

  if (section === 'projects') {
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-extrabold">Projects</h1>
            <p className="text-xs text-[#4A463F] mt-1">
              Each project isolates models, dynamic records, ledger streams, evidence vault blobs,
              and automation policies.
            </p>
          </div>
          {ctx.activeWorkspace && (
            <button
              type="button"
              onClick={handleSeedSample}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold bg-[#FFD426] text-[#111111] border border-[#111111] hover:bg-[#FF5412] hover:text-[#FFFFFF] transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Database className="w-3.5 h-3.5" />
              Load MoonWitness Sample Project
            </button>
          )}
        </div>

        {error && <div className="p-3 text-xs bg-[#FEF2F2] text-[#B91C1C] border border-[#B91C1C]/40">{error}</div>}
        {feedback && <div className="p-3 text-xs bg-[#F0FDF4] text-[#15803D] border border-[#15803D]/40">{feedback}</div>}

        {!ctx.activeWorkspace ? (
          <div className="p-8 border border-[#111111]/20 bg-[#FFFFFF] text-center text-xs text-[#4A463F]">
            Create a workspace first before adding projects.
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 border border-[#111111]/20 bg-[#FFFFFF]">
              <div className="px-4 py-3 border-b border-[#111111]/15">
                <h2 className="text-sm font-bold">
                  Projects in {ctx.activeWorkspace.name} ({ctx.projects.length})
                </h2>
              </div>
              {ctx.projects.length === 0 ? (
                <div className="p-8 text-center text-xs text-[#4A463F]">
                  No projects created in this workspace yet. Create an empty project or load the
                  MoonWitness reference project.
                </div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#FAF7F0] border-b border-[#111111]/15 font-mono text-[#4A463F]">
                    <tr>
                      <th className="px-4 py-2.5">Name</th>
                      <th className="px-4 py-2.5">Ecosystem App</th>
                      <th className="px-4 py-2.5">Slug</th>
                      <th className="px-4 py-2.5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#111111]/10">
                    {ctx.projects.map((p) => (
                      <tr key={p.project_id} className="hover:bg-[#FAF7F0]">
                        <td className="px-4 py-2.5 font-semibold">{p.name}</td>
                        <td className="px-4 py-2.5 font-mono text-[#4A463F]">{p.ecosystem_app}</td>
                        <td className="px-4 py-2.5 font-mono text-[#4A463F]">{p.slug}</td>
                        <td className="px-4 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => ctx.onSelectProject(p.project_id)}
                            className="text-xs font-semibold text-[#FF5412] hover:underline cursor-pointer"
                          >
                            {ctx.activeProject?.project_id === p.project_id ? 'Active' : 'Select'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <form
              onSubmit={handleCreateProject}
              className="lg:col-span-5 border border-[#111111]/20 bg-[#FFFFFF] p-5 space-y-3"
            >
              <h2 className="text-sm font-bold flex items-center gap-1.5">
                <FolderPlus className="w-4 h-4 text-[#FF5412]" /> Create Project
              </h2>
              <div>
                <label htmlFor="proj-name" className="block text-xs font-semibold mb-1">
                  Project Name
                </label>
                <input
                  id="proj-name"
                  required
                  value={projName}
                  onChange={(e) => {
                    setProjName(e.target.value);
                    if (!projSlug) {
                      setProjSlug(
                        e.target.value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
                      );
                    }
                  }}
                  placeholder="e.g. ROCKSOUL Drop Registry"
                  className="w-full px-3 py-2 text-xs border border-[#111111]/25 bg-[#FAF7F0]"
                />
              </div>
              <div>
                <label htmlFor="proj-slug" className="block text-xs font-semibold mb-1">
                  Slug
                </label>
                <input
                  id="proj-slug"
                  required
                  value={projSlug}
                  onChange={(e) => setProjSlug(e.target.value)}
                  placeholder="rocksoul-registry"
                  className="w-full px-3 py-2 text-xs font-mono border border-[#111111]/25 bg-[#FAF7F0]"
                />
              </div>
              <div>
                <label htmlFor="proj-app" className="block text-xs font-semibold mb-1">
                  Ecosystem Application Contract
                </label>
                <select
                  id="proj-app"
                  value={projApp}
                  onChange={(e) => setProjApp(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-[#111111]/25 bg-[#FAF7F0]"
                >
                  {['MoonWitness', 'ROCKSOUL', 'MYLUFT', 'A-L-L-A-H.COM', 'ARSY', 'SIDRA', 'HUMAN-PEN', 'custom'].map(
                    (appName) => (
                      <option key={appName} value={appName}>
                        {appName}
                      </option>
                    )
                  )}
                </select>
              </div>
              <div>
                <label htmlFor="proj-desc" className="block text-xs font-semibold mb-1">
                  Description
                </label>
                <input
                  id="proj-desc"
                  value={projDesc}
                  onChange={(e) => setProjDesc(e.target.value)}
                  placeholder="Purpose and schema boundary"
                  className="w-full px-3 py-2 text-xs border border-[#111111]/25 bg-[#FAF7F0]"
                />
              </div>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-bold bg-[#111111] text-[#FFD426] hover:bg-[#FF5412] hover:text-[#FFFFFF] transition-colors cursor-pointer"
              >
                Create Project
              </button>
            </form>
          </div>
        )}
      </div>
    );
  }

  if (section === 'environments') {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="font-display text-2xl font-extrabold">Environments</h1>
          <p className="text-xs text-[#4A463F] mt-1">
            Cloudflare wrangler.jsonc defines isolated development, staging, and production bindings
            for D1, Durable Objects, R2, and Queues.
          </p>
        </div>
        {!ctx.activeProject ? (
          <div className="p-8 border border-[#111111]/20 bg-[#FFFFFF] text-xs text-[#4A463F]">
            Select or create a project to inspect its environments.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {environments.map((env) => (
              <div key={env.environment_id} className="border border-[#111111]/20 bg-[#FFFFFF] p-5">
                <div className="flex items-center justify-between">
                  <span className="font-display font-bold text-base capitalize">{env.name}</span>
                  <Layers className="w-4 h-4 text-[#FF5412]" />
                </div>
                <dl className="mt-4 space-y-2 text-xs font-mono">
                  <div className="flex justify-between">
                    <dt className="text-[#4A463F]">Signing Key</dt>
                    <dd className="font-semibold">{env.signing_key_id}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-[#4A463F]">Default Retention</dt>
                    <dd className="tabular-nums">{env.retention_days_default} days</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-[#4A463F]">K2 Beta Mirror</dt>
                    <dd>{env.k2_mirror_enabled ? 'Enabled' : 'Disabled'}</dd>
                  </div>
                </dl>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // Default: CONTROL ROOM — Overview
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-extrabold">Control Room Overview</h1>
          <p className="text-xs text-[#4A463F] mt-1">
            Authoritative counts computed directly from persistent storage. Empty projects always
            show exact zero values—never fabricated activity.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {ctx.activeWorkspace && (
            <button
              type="button"
              onClick={handleSeedSample}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold bg-[#FFD426] text-[#111111] border border-[#111111] hover:bg-[#FF5412] hover:text-[#FFFFFF] transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Database className="w-3.5 h-3.5" />
              Load Sample Project
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadOverview()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-[#FFFFFF] border border-[#111111]/25 hover:border-[#111111] cursor-pointer whitespace-nowrap shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>
      </div>

      {error && <div className="p-3 text-xs bg-[#FEF2F2] text-[#B91C1C] border border-[#B91C1C]/40">{error}</div>}
      {feedback && <div className="p-3 text-xs bg-[#F0FDF4] text-[#15803D] border border-[#15803D]/40">{feedback}</div>}

      {!ctx.activeWorkspace ? (
        <div className="border border-[#111111]/25 bg-[#FFFFFF] p-7">
          <h2 className="font-display text-lg font-bold">Start by creating your first workspace</h2>
          <p className="text-xs text-[#4A463F] mt-1 max-w-xl">
            No workspace exists for {ctx.user.email} yet. Create a tenant workspace below to unlock
            projects, Model Studio, Evidence Vault, and the Raqib–Atid Cryptographic Ledger.
          </p>
          <form onSubmit={handleCreateWorkspace} className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-3 max-w-2xl">
            <input
              required
              value={wsName}
              onChange={(e) => {
                setWsName(e.target.value);
                setWsSlug(e.target.value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''));
              }}
              placeholder="Workspace name (e.g. MoonWitness)"
              className="px-3 py-2 text-xs border border-[#111111]/30 bg-[#FAF7F0]"
            />
            <input
              required
              value={wsSlug}
              onChange={(e) => setWsSlug(e.target.value)}
              placeholder="workspace-slug"
              className="px-3 py-2 text-xs font-mono border border-[#111111]/30 bg-[#FAF7F0]"
            />
            <button
              type="submit"
              className="px-4 py-2 text-xs font-bold bg-[#FF5412] text-[#FFFFFF] border border-[#111111] hover:bg-[#D93F04] cursor-pointer"
            >
              Create Workspace
            </button>
          </form>
        </div>
      ) : !ctx.activeProject ? (
        <div className="border border-[#111111]/25 bg-[#FFFFFF] p-7 space-y-4">
          <h2 className="font-display text-lg font-bold">
            Workspace &ldquo;{ctx.activeWorkspace.name}&rdquo; has 0 projects
          </h2>
          <p className="text-xs text-[#4A463F] max-w-xl">
            Create an empty project to start from zero, or load the MoonWitness reference project
            to inspect a complete vertical slice across models, evidence, and signed ledger streams.
          </p>
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => ctx.onNavigate('projects')}
              className="px-4 py-2 text-xs font-bold bg-[#111111] text-[#FFD426] hover:bg-[#FF5412] hover:text-[#FFFFFF] cursor-pointer"
            >
              Create Empty Project
            </button>
            <button
              type="button"
              onClick={handleSeedSample}
              className="px-4 py-2 text-xs font-bold bg-[#FFD426] text-[#111111] border border-[#111111] hover:bg-[#FF5412] hover:text-[#FFFFFF] cursor-pointer"
            >
              Load MoonWitness Sample Project
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 border border-[#111111]/20 bg-[#FFFFFF] divide-y sm:divide-y-0 sm:divide-x divide-[#111111]/15">
            {[
              { label: 'Models', value: analytics?.counts.models ?? 0, nav: 'models' as const },
              { label: 'Dynamic Records', value: analytics?.counts.records ?? 0, nav: 'data' as const },
              { label: 'Ledger Events', value: analytics?.counts.ledger_events ?? 0, nav: 'ledger' as const },
              { label: 'Evidence Objects', value: analytics?.counts.evidence_objects ?? 0, nav: 'evidence' as const },
            ].map((stat) => (
              <button
                key={stat.label}
                type="button"
                onClick={() => ctx.onNavigate(stat.nav)}
                className="p-5 text-left hover:bg-[#FAF7F0] transition-colors cursor-pointer"
              >
                <p className="text-xs text-[#4A463F] font-medium">{stat.label}</p>
                <p className="mt-1 font-mono-tabular text-2xl font-bold text-[#111111]">
                  {loading ? '—' : stat.value}
                </p>
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 border border-[#111111]/20 bg-[#FFFFFF] p-5">
              <h2 className="text-sm font-bold">Vertical Slice Checklist</h2>
              <p className="text-xs text-[#4A463F] mt-1">
                Direct shortcuts across the core P0/P1 operational workflow for{' '}
                <span className="font-mono font-semibold text-[#111111]">{ctx.activeProject.name}</span>.
              </p>
              <div className="mt-4 divide-y divide-[#111111]/10 text-xs">
                {[
                  {
                    step: '01. Define a Model Schema',
                    state: `${analytics?.counts.models ?? 0} model(s)`,
                    action: 'Open Model Studio',
                    target: 'models' as const,
                  },
                  {
                    step: '02. Upload SHA-256 Verified Evidence',
                    state: `${analytics?.counts.evidence_objects ?? 0} artifact(s)`,
                    action: 'Open Evidence Vault',
                    target: 'evidence' as const,
                  },
                  {
                    step: '03. Append & Sign Raqib–Atid Events',
                    state: `${analytics?.counts.ledger_events ?? 0} event(s) across ${analytics?.counts.streams ?? 0} stream(s)`,
                    action: 'Open Ledger Explorer',
                    target: 'ledger' as const,
                  },
                  {
                    step: '04. Verify Chain & Seal Merkle Checkpoint',
                    state: `${analytics?.counts.sealed_segments ?? 0} sealed segment(s)`,
                    action: 'Run Integrity Check',
                    target: 'integrity' as const,
                  },
                ].map((row) => (
                  <div key={row.step} className="py-3 flex items-center justify-between gap-4">
                    <div>
                      <p className="font-semibold text-[#111111]">{row.step}</p>
                      <p className="font-mono text-[#4A463F] mt-0.5 tabular-nums">{row.state}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => ctx.onNavigate(row.target)}
                      className="px-3 py-1.5 text-xs font-semibold border border-[#111111]/25 hover:bg-[#111111] hover:text-[#FFD426] transition-colors cursor-pointer whitespace-nowrap shrink-0"
                    >
                      {row.action}
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="lg:col-span-5 border border-[#111111]/20 bg-[#FFFFFF] p-5 space-y-3">
              <h2 className="text-sm font-bold">Cryptographic &amp; Adapter Posture</h2>
              <dl className="space-y-2.5 text-xs">
                <div className="flex justify-between gap-4">
                  <dt className="text-[#4A463F]">Active Ed25519 Key</dt>
                  <dd className="font-mono font-semibold">{analytics?.active_signing_key_id ?? '—'}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-[#4A463F]">Vault Storage Used</dt>
                  <dd className="font-mono tabular-nums">
                    {analytics ? `${analytics.counts.storage_bytes.toLocaleString()} bytes` : '—'}
                  </dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-[#4A463F]">Pending Workflows</dt>
                  <dd className="font-mono tabular-nums">
                    {analytics?.counts.workflows_pending_approval ?? 0}
                  </dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-[#4A463F]">Dead-Letter Queue</dt>
                  <dd className="font-mono tabular-nums">
                    {analytics?.counts.outbox_dead_letter ?? 0}
                  </dd>
                </div>
                <div className="pt-2 border-t border-[#111111]/10">
                  <dt className="text-[#4A463F] font-semibold">K2 Optional Adapter</dt>
                  <dd className="text-[#4A463F] mt-1 leading-relaxed">
                    {analytics?.k2_adapter.note ?? 'Disabled by default.'}
                  </dd>
                </div>
              </dl>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
