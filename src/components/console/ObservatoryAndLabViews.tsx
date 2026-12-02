import { useEffect, useState, type FormEvent } from 'react';
import { Play } from 'lucide-react';
import type { AuditLogEntry, SigningKeyPublicInfo } from '../../../packages/contracts';
import { ApiClientError, apiRequest } from '../../lib/api';
import type { ConsoleContextProps, ConsoleSectionId } from './types';

interface HealthResponse {
  product: string;
  tagline: string;
  universe: string;
  status: string;
  contract_version: string;
  active_signing_key_id: string;
  public_keys: SigningKeyPublicInfo[];
  k2_adapter: { enabled: boolean; note: string };
  checked_at: string;
}

interface AnalyticsPayload {
  authoritative: boolean;
  computed_at: string;
  counts: Record<string, number>;
  events_by_classification: Record<string, number>;
  active_signing_key_id: string;
  k2_adapter: { enabled: boolean; note: string };
}

export function ObservatoryAndLabViews({
  section,
  ctx,
}: {
  section: ConsoleSectionId;
  ctx: ConsoleContextProps;
}) {
  const wsId = ctx.activeWorkspace?.workspace_id;
  const projId = ctx.activeProject?.project_id;

  const [analytics, setAnalytics] = useState<AnalyticsPayload | null>(null);
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Interactive API Explorer state
  const [apiMethod, setApiMethod] = useState<'GET' | 'POST'>('GET');
  const [apiPath, setApiPath] = useState('/v1/health');
  const [apiBody, setApiBody] = useState('{}');
  const [apiOutput, setApiOutput] = useState<string | null>(null);
  const [apiRunning, setApiRunning] = useState(false);

  useEffect(() => {
    setError(null);
    if (section === 'health' || section === 'settings') {
      apiRequest<HealthResponse>('GET', '/v1/health')
        .then(setHealth)
        .catch(() => setError('Unable to load system health.'));
    }
    if ((section === 'analytics' || section === 'usage') && wsId && projId) {
      apiRequest<AnalyticsPayload>('GET', `/v1/workspaces/${wsId}/projects/${projId}/analytics`)
        .then(setAnalytics)
        .catch((err) => setError(err instanceof ApiClientError ? err.message : 'Failed to load analytics.'));
    }
    if (section === 'logs' && wsId) {
      apiRequest<{ logs: AuditLogEntry[] }>('GET', `/v1/workspaces/${wsId}/audit-logs`)
        .then((res) => setLogs(res.logs))
        .catch((err) => setError(err instanceof ApiClientError ? err.message : 'Failed to load audit logs.'));
    }
  }, [section, wsId, projId]);

  const handleRunApiExplorer = async (e: FormEvent) => {
    e.preventDefault();
    setApiRunning(true);
    setApiOutput(null);
    try {
      const payload = apiMethod === 'POST' ? JSON.parse(apiBody) : undefined;
      const res = await apiRequest<unknown>(apiMethod, apiPath, payload);
      setApiOutput(JSON.stringify(res, null, 2));
    } catch (err) {
      if (err instanceof ApiClientError) {
        setApiOutput(
          JSON.stringify({ status: err.status, code: err.code, error: err.message }, null, 2)
        );
      } else {
        setApiOutput(err instanceof Error ? err.message : 'Request failed');
      }
    } finally {
      setApiRunning(false);
    }
  };

  if (section === 'analytics' || section === 'usage') {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="font-display text-2xl font-extrabold">
            {section === 'analytics' ? 'Authoritative Analytics' : 'Storage & Platform Usage'}
          </h1>
          <p className="text-xs text-[#4A463F] mt-1">
            Authoritative counts computed directly from durable storage. Sampled Analytics Engine
            data is never used for billing or ledger totals.
          </p>
        </div>

        {error && <div className="p-3 text-xs bg-[#FEF2F2] text-[#B91C1C] border border-[#B91C1C]/40">{error}</div>}

        {!analytics ? (
          <div className="p-8 border border-[#111111]/20 bg-[#FFFFFF] text-xs text-[#4A463F]">
            Select a workspace and project to view authoritative usage metrics.
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 border border-[#111111]/20 bg-[#FFFFFF]">
              <div className="px-4 py-3 border-b border-[#111111]/15">
                <h2 className="text-sm font-bold">Resource Counters</h2>
              </div>
              <dl className="divide-y divide-[#111111]/10 text-xs">
                {Object.entries(analytics.counts).map(([k, v]) => (
                  <div key={k} className="px-4 py-2.5 flex justify-between">
                    <dt className="font-mono text-[#4A463F]">{k}</dt>
                    <dd className="font-mono-tabular font-bold">{v.toLocaleString()}</dd>
                  </div>
                ))}
              </dl>
            </div>
            <div className="lg:col-span-5 border border-[#111111]/20 bg-[#FFFFFF] p-5">
              <h2 className="text-sm font-bold">Events by Epistemic Classification</h2>
              {Object.keys(analytics.events_by_classification).length === 0 ? (
                <p className="text-xs text-[#4A463F] mt-3">0 ledger events recorded yet.</p>
              ) : (
                <dl className="mt-3 space-y-2 text-xs">
                  {Object.entries(analytics.events_by_classification).map(([cls, count]) => (
                    <div key={cls} className="flex justify-between font-mono">
                      <dt className="text-[#FF5412]">{cls}</dt>
                      <dd className="font-bold tabular-nums">{count}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  if (section === 'logs') {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="font-display text-2xl font-extrabold">Security &amp; Auth Audit Logs</h1>
          <p className="text-xs text-[#4A463F] mt-1">
            Authentication events, key issuance, rotations, and blocked cross-tenant attempts.
          </p>
        </div>
        <div className="border border-[#111111]/20 bg-[#FFFFFF] overflow-x-auto">
          {logs.length === 0 ? (
            <div className="p-8 text-center text-xs text-[#4A463F]">No audit events logged yet.</div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="bg-[#FAF7F0] border-b border-[#111111]/15 font-mono text-[#4A463F]">
                <tr>
                  <th className="px-4 py-2.5">Action</th>
                  <th className="px-4 py-2.5">Outcome</th>
                  <th className="px-4 py-2.5">Detail</th>
                  <th className="px-4 py-2.5 text-right">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#111111]/10">
                {logs.map((l) => (
                  <tr key={l.audit_id}>
                    <td className="px-4 py-2.5 font-mono font-semibold">{l.action}</td>
                    <td className="px-4 py-2.5 font-mono">
                      <span className={l.outcome === 'denied' ? 'text-[#B91C1C]' : 'text-[#15803D]'}>
                        {l.outcome}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-[#4A463F]">{l.detail}</td>
                    <td className="px-4 py-2.5 text-right font-mono text-[#4A463F]">
                      {new Date(l.created_at).toLocaleTimeString()}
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

  if (section === 'health' || section === 'settings') {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="font-display text-2xl font-extrabold">
            {section === 'health' ? 'System Health & Public Key Registry' : 'Platform Settings'}
          </h1>
          <p className="text-xs text-[#4A463F] mt-1">
            Live verification keys, Cloudflare deployment bindings, and optional K2 adapter status.
          </p>
        </div>

        {health && (
          <div className="space-y-4">
            <div className="border border-[#111111]/20 bg-[#FFFFFF] p-5 text-xs font-mono space-y-2">
              <p>Product: {health.product} — {health.tagline}</p>
              <p>Universe: {health.universe}</p>
              <p>Active Ed25519 Key ID: {health.active_signing_key_id}</p>
              <p>K2 Adapter: {health.k2_adapter.note}</p>
            </div>
            <div className="border border-[#111111]/20 bg-[#FFFFFF] p-5 space-y-3">
              <h2 className="text-sm font-bold">Public Ed25519 Verification Keys ({health.public_keys.length})</h2>
              {health.public_keys.map((k) => (
                <div key={k.key_id} className="p-3 bg-[#FAF7F0] border border-[#111111]/15">
                  <p className="font-mono text-xs font-bold">
                    {k.key_id} · {k.active ? 'ACTIVE SIGNING KEY' : 'HISTORICAL VERIFY-ONLY KEY'}
                  </p>
                  <pre className="mt-2 text-[11px] font-mono text-[#4A463F] overflow-x-auto">
                    {k.public_key_pem}
                  </pre>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  if (section === 'api-explorer') {
    const presets = [
      { label: 'GET /v1/health', method: 'GET' as const, path: '/v1/health' },
      { label: 'GET /v1/openapi.json', method: 'GET' as const, path: '/v1/openapi.json' },
      { label: 'GET /v1/workspaces', method: 'GET' as const, path: '/v1/workspaces' },
      ...(wsId && projId
        ? [
            {
              label: 'GET Project Analytics',
              method: 'GET' as const,
              path: `/v1/workspaces/${wsId}/projects/${projId}/analytics`,
            },
            {
              label: 'GET Ledger Streams',
              method: 'GET' as const,
              path: `/v1/workspaces/${wsId}/projects/${projId}/ledger/streams`,
            },
          ]
        : []),
    ];

    return (
      <div className="space-y-6">
        <div>
          <h1 className="font-display text-2xl font-extrabold">Live API Explorer</h1>
          <p className="text-xs text-[#4A463F] mt-1">
            Execute authenticated requests directly against the running /v1 API server.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {presets.map((p) => (
            <button
              key={p.label}
              type="button"
              onClick={() => {
                setApiMethod(p.method);
                setApiPath(p.path);
              }}
              className="px-3 py-1.5 text-xs font-mono border border-[#111111]/25 bg-[#FFFFFF] hover:bg-[#FFD426] cursor-pointer"
            >
              {p.label}
            </button>
          ))}
        </div>

        <form onSubmit={handleRunApiExplorer} className="border border-[#111111]/20 bg-[#FFFFFF] p-5 space-y-3">
          <div className="flex flex-wrap gap-2">
            <select
              aria-label="HTTP Method"
              value={apiMethod}
              onChange={(e) => setApiMethod(e.target.value as 'GET' | 'POST')}
              className="px-3 py-2 text-xs font-mono font-bold border border-[#111111]/25 bg-[#FAF7F0]"
            >
              <option value="GET">GET</option>
              <option value="POST">POST</option>
            </select>
            <input
              aria-label="API Path"
              value={apiPath}
              onChange={(e) => setApiPath(e.target.value)}
              className="flex-1 min-w-[220px] px-3 py-2 text-xs font-mono border border-[#111111]/25 bg-[#FAF7F0]"
            />
            <button
              type="submit"
              disabled={apiRunning}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold bg-[#FF5412] text-[#FFFFFF] border border-[#111111] cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              {apiRunning ? 'Sending...' : 'Execute'}
            </button>
          </div>
          {apiMethod === 'POST' && (
            <textarea
              rows={4}
              value={apiBody}
              onChange={(e) => setApiBody(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono border border-[#111111]/25 bg-[#FAF7F0]"
            />
          )}
        </form>

        {apiOutput && (
          <pre className="p-4 bg-[#111111] text-[#F6F0E4] text-xs font-mono overflow-x-auto max-h-96">
            {apiOutput}
          </pre>
        )}
      </div>
    );
  }

  // SDK, CLI, Documentation views
  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-extrabold">
          {section === 'sdk'
            ? 'First-Party TypeScript SDK'
            : section === 'cli'
              ? 'ROCK IT @ IT! CLI'
              : 'Architecture & Governance Documentation'}
        </h1>
        <p className="text-xs text-[#4A463F] mt-1">
          {section === 'sdk'
            ? 'Located in packages/sdk/index.ts — typed client for MoonWitness, ROCKSOUL, MYLUFT, ARSY, SIDRA, HUMAN-PEN, and A-L-L-A-H.COM.'
            : section === 'cli'
              ? 'Located in packages/cli/index.ts — verify streams, export model schemas, and inspect runtime keys.'
              : 'Complete specifications, ADRs, threat model, and Cloudflare deployment runbooks live under docs/.'}
        </p>
      </div>

      <div className="border border-[#111111]/20 bg-[#111111] text-[#F6F0E4] p-5 font-mono text-xs overflow-x-auto">
        {section === 'sdk' && (
          <pre>{`import { RockItClient } from './packages/sdk';

const rockit = new RockItClient({
  baseUrl: window.location.origin,
  apiKey: process.env.ROCKIT_API_KEY,
  workspaceId: '${wsId ?? 'wks_...'}',
  projectId: '${projId ?? 'prj_...'}',
});

await rockit.appendEvent({
  stream_id: 'witness.primary',
  event_type: 'testimony.recorded',
  source: 'moonwitness-client',
  classification: 'testimony',
  payload: { statement: 'Authorized event payload' },
});`}</pre>
        )}
        {section === 'cli' && (
          <pre>{`# Check health and Ed25519 signing key registry
npx tsx packages/cli/index.ts health --url http://localhost:3000

# Independently verify stream sequence, hash chain, and signatures
npx tsx packages/cli/index.ts verify \\
  --workspace ${wsId ?? '<workspace_id>'} \\
  --project ${projId ?? '<project_id>'} \\
  --stream witness.primary \\
  --api-key "$ROCKIT_API_KEY"

# Export project model schemas
npx tsx packages/cli/index.ts schema:export \\
  --workspace ${wsId ?? '<workspace_id>'} \\
  --project ${projId ?? '<project_id>'} \\
  --api-key "$ROCKIT_API_KEY"`}</pre>
        )}
        {section === 'docs' && (
          <pre>{`Repository Governance & Documentation Suite:
- README.md                         Quickstart, architecture summary, and test commands
- AGENTS.md                         Engineering governance and architectural boundaries
- CHANGELOG.md                      Versioned delivery history
- docs/PRODUCT.md                   Brand identity & Raqib-Atid ethical boundaries
- docs/ARCHITECTURE.md              Modular monolith + Cloudflare adapter boundaries
- docs/BLUEPRINT.md                 Full platform system blueprint
- docs/DOMAIN-MODEL.md              Relational D1 + Durable Object SQLite schemas
- docs/EVENT-CONTRACT.md            Canonical JSON, SHA-256 chain, Ed25519, Merkle proofs
- docs/SECURITY.md                  Auth, tenant isolation, SSRF, and secret rotation
- docs/DEPLOYMENT.md                Wrangler, D1 migrations, R2, Queues, and CI/CD
- docs/ROADMAP.md                   P0 / P1 / P2 delivery phases
- docs/decisions/ADR-001..003       Architecture Decision Records`}</pre>
        )}
      </div>
    </div>
  );
}
