import { useEffect, useState, type FormEvent } from 'react';
import { Download, Key, Plus, RotateCw, Trash2 } from 'lucide-react';
import type {
  ApiKeyRecord,
  DynamicRecord,
  EvidenceObject,
  FieldType,
  MemberRole,
  ModelDefinition,
  ModelFieldDefinition,
  ModelMigrationEntry,
} from '../../../packages/contracts';
import { ApiClientError, apiRequest } from '../../lib/api';
import type { ConsoleContextProps, ConsoleSectionId } from './types';

export function BuildShopViews({
  section,
  ctx,
}: {
  section: ConsoleSectionId;
  ctx: ConsoleContextProps;
}) {
  const [models, setModels] = useState<ModelDefinition[]>([]);
  const [migrations, setMigrations] = useState<ModelMigrationEntry[]>([]);
  const [selectedSlug, setSelectedSlug] = useState<string>('');
  const [records, setRecords] = useState<DynamicRecord[]>([]);
  const [apiKeys, setApiKeys] = useState<Array<Omit<ApiKeyRecord, 'key_hash'>>>([]);
  const [evidenceList, setEvidenceList] = useState<EvidenceObject[]>([]);

  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [issuedSecret, setIssuedSecret] = useState<string | null>(null);
  const [exportedSchema, setExportedSchema] = useState<string | null>(null);

  // Model builder form
  const [modelName, setModelName] = useState('');
  const [modelSlug, setModelSlug] = useState('');
  const [modelDesc, setModelDesc] = useState('');
  const [fields, setFields] = useState<ModelFieldDefinition[]>([
    { name: 'title', type: 'string', required: true, min_length: 2 },
    { name: 'status', type: 'enum', required: true, enum_values: ['open', 'verified', 'closed'] },
  ]);

  // Dynamic record form
  const [recordDraft, setRecordDraft] = useState<Record<string, string>>({});

  // API key form
  const [keyName, setKeyName] = useState('');
  const [keyRole, setKeyRole] = useState<MemberRole>('builder');

  const wsId = ctx.activeWorkspace?.workspace_id;
  const projId = ctx.activeProject?.project_id;

  const loadModels = async () => {
    if (!wsId || !projId) return;
    try {
      const res = await apiRequest<{ models: ModelDefinition[]; migrations: ModelMigrationEntry[] }>(
        'GET',
        `/v1/workspaces/${wsId}/projects/${projId}/models`
      );
      setModels(res.models);
      setMigrations(res.migrations);
      if (!selectedSlug && res.models.length > 0) {
        setSelectedSlug(res.models[0].slug);
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to load models.');
    }
  };

  const loadRecords = async (slug: string) => {
    if (!wsId || !projId || !slug) {
      setRecords([]);
      return;
    }
    try {
      const res = await apiRequest<{ records: DynamicRecord[] }>(
        'GET',
        `/v1/workspaces/${wsId}/projects/${projId}/records/${slug}`
      );
      setRecords(res.records);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to query records.');
    }
  };

  const loadApiKeys = async () => {
    if (!wsId) return;
    try {
      const res = await apiRequest<{ api_keys: Array<Omit<ApiKeyRecord, 'key_hash'>> }>(
        'GET',
        `/v1/workspaces/${wsId}/api-keys`
      );
      setApiKeys(res.api_keys);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to load API keys.');
    }
  };

  const loadStorage = async () => {
    if (!wsId || !projId) return;
    try {
      const res = await apiRequest<{ evidence: EvidenceObject[] }>(
        'GET',
        `/v1/workspaces/${wsId}/projects/${projId}/evidence`
      );
      setEvidenceList(res.evidence);
    } catch {
      // Handled elsewhere
    }
  };

  useEffect(() => {
    setError(null);
    setFeedback(null);
    if (section === 'models' || section === 'data') void loadModels();
    if (section === 'identity') void loadApiKeys();
    if (section === 'storage') void loadStorage();
  }, [wsId, projId, section]);

  useEffect(() => {
    if (section === 'data' && selectedSlug) {
      void loadRecords(selectedSlug);
      setRecordDraft({});
    }
  }, [selectedSlug, section, wsId, projId]);

  const handleCreateModel = async (e: FormEvent) => {
    e.preventDefault();
    if (!wsId || !projId) return;
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ model: ModelDefinition }>(
        'POST',
        `/v1/workspaces/${wsId}/projects/${projId}/models`,
        { slug: modelSlug, name: modelName, description: modelDesc, fields }
      );
      setModelName('');
      setModelSlug('');
      setModelDesc('');
      setFeedback(`Model '${res.model.slug}' v${res.model.version} created with migration record.`);
      setSelectedSlug(res.model.slug);
      await loadModels();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Model creation failed.');
    }
  };

  const handleExportSchema = async () => {
    if (!wsId || !projId) return;
    try {
      const bundle = await apiRequest<Record<string, unknown>>(
        'GET',
        `/v1/workspaces/${wsId}/projects/${projId}/models/export`
      );
      setExportedSchema(JSON.stringify(bundle, null, 2));
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Schema export failed.');
    }
  };

  const handleCreateRecord = async (e: FormEvent) => {
    e.preventDefault();
    if (!wsId || !projId || !selectedSlug) return;
    const activeModel = models.find((m) => m.slug === selectedSlug);
    if (!activeModel) return;

    setError(null);
    setFeedback(null);

    const data: Record<string, unknown> = {};
    for (const f of activeModel.fields) {
      const raw = recordDraft[f.name];
      if (raw === undefined || raw === '') continue;
      if (f.type === 'number') data[f.name] = Number(raw);
      else if (f.type === 'boolean') data[f.name] = raw === 'true';
      else if (f.type === 'json') {
        try {
          data[f.name] = JSON.parse(raw);
        } catch {
          setError(`Field '${f.name}' must be valid JSON.`);
          return;
        }
      } else {
        data[f.name] = raw;
      }
    }

    try {
      await apiRequest('POST', `/v1/workspaces/${wsId}/projects/${projId}/records/${selectedSlug}`, {
        data,
      });
      setRecordDraft({});
      setFeedback(`Record created in '${selectedSlug}'.`);
      await loadRecords(selectedSlug);
    } catch (err) {
      if (err instanceof ApiClientError && err.details) {
        const detailText = Object.entries(err.details)
          .map(([k, v]) => `${k}: ${v}`)
          .join(' · ');
        setError(`${err.message} (${detailText})`);
      } else {
        setError(err instanceof ApiClientError ? err.message : 'Record creation failed.');
      }
    }
  };

  const handleDeleteRecord = async (recordId: string) => {
    if (!wsId || !projId || !selectedSlug) return;
    try {
      await apiRequest(
        'DELETE',
        `/v1/workspaces/${wsId}/projects/${projId}/records/${selectedSlug}/${recordId}`
      );
      await loadRecords(selectedSlug);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Delete failed.');
    }
  };

  const handleCreateApiKey = async (e: FormEvent) => {
    e.preventDefault();
    if (!wsId) return;
    setError(null);
    setIssuedSecret(null);
    try {
      const res = await apiRequest<{ secret_key: string; api_key: { name: string } }>(
        'POST',
        `/v1/workspaces/${wsId}/api-keys`,
        { name: keyName, role: keyRole, project_id: projId ?? null }
      );
      setKeyName('');
      setIssuedSecret(res.secret_key);
      setFeedback(`Issued API key '${res.api_key.name}'. Copy the secret now—it is stored only as a SHA-256 hash.`);
      await loadApiKeys();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to issue API key.');
    }
  };

  const handleRevokeApiKey = async (apiKeyId: string) => {
    if (!wsId) return;
    try {
      await apiRequest('DELETE', `/v1/workspaces/${wsId}/api-keys/${apiKeyId}`);
      await loadApiKeys();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to revoke key.');
    }
  };

  const handleRotateSigningKey = async () => {
    if (!wsId) return;
    setError(null);
    try {
      const res = await apiRequest<{ key: { key_id: string } }>(
        'POST',
        `/v1/workspaces/${wsId}/signing-keys/rotate`,
        {}
      );
      setFeedback(
        `Rotated active Ed25519 ledger signing key to ${res.key.key_id}. Historical events remain verifiable with previous public keys.`
      );
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Key rotation failed.');
    }
  };

  if (section === 'identity') {
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-extrabold">Identity &amp; Access</h1>
            <p className="text-xs text-[#4A463F] mt-1">
              Manage workspace API keys, role scopes, and versioned Ed25519 ledger signing keys.
            </p>
          </div>
          {wsId && (
            <button
              type="button"
              onClick={handleRotateSigningKey}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold bg-[#111111] text-[#FFD426] hover:bg-[#FF5412] hover:text-[#FFFFFF] transition-colors cursor-pointer"
            >
              <RotateCw className="w-3.5 h-3.5" />
              Rotate Ed25519 Signing Key
            </button>
          )}
        </div>

        {error && <div className="p-3 text-xs bg-[#FEF2F2] text-[#B91C1C] border border-[#B91C1C]/40">{error}</div>}
        {feedback && <div className="p-3 text-xs bg-[#F0FDF4] text-[#15803D] border border-[#15803D]/40">{feedback}</div>}

        {issuedSecret && (
          <div className="p-4 border-2 border-[#111111] bg-[#FFD426] text-[#111111]">
            <p className="text-xs font-bold">One-Time API Key Secret (save securely now):</p>
            <code className="block mt-1 font-mono text-xs break-all bg-[#FFFFFF] p-2 border border-[#111111]">
              {issuedSecret}
            </code>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 border border-[#111111]/20 bg-[#FFFFFF]">
            <div className="px-4 py-3 border-b border-[#111111]/15">
              <h2 className="text-sm font-bold">Scoped API Keys ({apiKeys.length})</h2>
            </div>
            {apiKeys.length === 0 ? (
              <div className="p-8 text-center text-xs text-[#4A463F]">
                No API keys issued for this workspace yet.
              </div>
            ) : (
              <table className="w-full text-left text-xs">
                <thead className="bg-[#FAF7F0] border-b border-[#111111]/15 font-mono text-[#4A463F]">
                  <tr>
                    <th className="px-4 py-2.5">Name</th>
                    <th className="px-4 py-2.5">Prefix</th>
                    <th className="px-4 py-2.5">Role</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#111111]/10">
                  {apiKeys.map((k) => (
                    <tr key={k.api_key_id}>
                      <td className="px-4 py-2.5 font-semibold">{k.name}</td>
                      <td className="px-4 py-2.5 font-mono">{k.prefix}…</td>
                      <td className="px-4 py-2.5 font-mono">{k.role}</td>
                      <td className="px-4 py-2.5 font-mono">
                        {k.revoked_at ? (
                          <span className="text-[#B91C1C]">Revoked</span>
                        ) : (
                          <span className="text-[#15803D]">Active</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        {!k.revoked_at && (
                          <button
                            type="button"
                            onClick={() => void handleRevokeApiKey(k.api_key_id)}
                            className="text-xs font-semibold text-[#B91C1C] hover:underline cursor-pointer"
                          >
                            Revoke
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <form
            onSubmit={handleCreateApiKey}
            className="lg:col-span-5 border border-[#111111]/20 bg-[#FFFFFF] p-5 space-y-3"
          >
            <h2 className="text-sm font-bold flex items-center gap-1.5">
              <Key className="w-4 h-4 text-[#FF5412]" /> Issue Scoped API Key
            </h2>
            <div>
              <label htmlFor="key-name" className="block text-xs font-semibold mb-1">
                Key Label
              </label>
              <input
                id="key-name"
                required
                value={keyName}
                onChange={(e) => setKeyName(e.target.value)}
                placeholder="e.g. moonwitness-worker-prod"
                className="w-full px-3 py-2 text-xs border border-[#111111]/25 bg-[#FAF7F0]"
              />
            </div>
            <div>
              <label htmlFor="key-role" className="block text-xs font-semibold mb-1">
                Role Policy
              </label>
              <select
                id="key-role"
                value={keyRole}
                onChange={(e) => setKeyRole(e.target.value as MemberRole)}
                className="w-full px-3 py-2 text-xs border border-[#111111]/25 bg-[#FAF7F0]"
              >
                <option value="builder">builder (read/write records &amp; ledger)</option>
                <option value="auditor">auditor (read + verify + audit logs)</option>
                <option value="viewer">viewer (read-only)</option>
                <option value="admin">admin (manage schemas, keys &amp; seals)</option>
              </select>
            </div>
            <button
              type="submit"
              disabled={!wsId}
              className="px-4 py-2 text-xs font-bold bg-[#FF5412] text-[#FFFFFF] border border-[#111111] hover:bg-[#D93F04] disabled:opacity-50 cursor-pointer"
            >
              Issue Key
            </button>
          </form>
        </div>
      </div>
    );
  }

  if (section === 'storage') {
    const totalBytes = evidenceList.reduce((acc, e) => acc + e.size_bytes, 0);
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="font-display text-2xl font-extrabold">Storage (R2 Vault Binding)</h1>
            <p className="text-xs text-[#4A463F] mt-1">
              Private content-addressed object storage backing Evidence Vault artifacts and sealed
              Merkle ledger segments.
            </p>
          </div>
          <button
            type="button"
            onClick={() => ctx.onNavigate('evidence')}
            className="px-3.5 py-2 text-xs font-bold bg-[#111111] text-[#FFD426] hover:bg-[#FF5412] hover:text-[#FFFFFF] cursor-pointer"
          >
            Open Evidence Vault
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 border border-[#111111]/20 bg-[#FFFFFF] divide-y md:divide-y-0 md:divide-x divide-[#111111]/15">
          <div className="p-5">
            <p className="text-xs text-[#4A463F]">Stored Objects</p>
            <p className="mt-1 font-mono-tabular text-2xl font-bold">{evidenceList.length}</p>
          </div>
          <div className="p-5">
            <p className="text-xs text-[#4A463F]">Verified Bytes</p>
            <p className="mt-1 font-mono-tabular text-2xl font-bold">{totalBytes.toLocaleString()}</p>
          </div>
          <div className="p-5">
            <p className="text-xs text-[#4A463F]">Default Bucket Lock</p>
            <p className="mt-1 font-mono text-sm font-bold text-[#111111]">Opt-In Per Object</p>
          </div>
        </div>
      </div>
    );
  }

  if (!wsId || !projId) {
    return (
      <div className="p-8 border border-[#111111]/20 bg-[#FFFFFF] text-xs text-[#4A463F]">
        Select or create a workspace and project first to use Build Shop.
      </div>
    );
  }

  if (section === 'data') {
    const activeModel = models.find((m) => m.slug === selectedSlug) ?? null;
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-extrabold">Data Explorer</h1>
            <p className="text-xs text-[#4A463F] mt-1">
              Schema-validated dynamic CRUD records with typed constraints and zero raw SQL exposure.
            </p>
          </div>
          {models.length > 0 && (
            <select
              aria-label="Select model"
              value={selectedSlug}
              onChange={(e) => setSelectedSlug(e.target.value)}
              className="px-3 py-1.5 text-xs font-mono border border-[#111111] bg-[#FFFFFF]"
            >
              {models.map((m) => (
                <option key={m.model_id} value={m.slug}>
                  {m.name} ({m.slug} v{m.version})
                </option>
              ))}
            </select>
          )}
        </div>

        {error && <div className="p-3 text-xs bg-[#FEF2F2] text-[#B91C1C] border border-[#B91C1C]/40">{error}</div>}
        {feedback && <div className="p-3 text-xs bg-[#F0FDF4] text-[#15803D] border border-[#15803D]/40">{feedback}</div>}

        {!activeModel ? (
          <div className="p-8 border border-[#111111]/20 bg-[#FFFFFF] text-xs text-[#4A463F] flex items-center justify-between">
            <span>No models exist in this project yet. Define a model in Model Studio first.</span>
            <button
              type="button"
              onClick={() => ctx.onNavigate('models')}
              className="px-3 py-1.5 font-bold bg-[#111111] text-[#FFD426] cursor-pointer"
            >
              Go to Model Studio
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-8 border border-[#111111]/20 bg-[#FFFFFF] overflow-x-auto">
              <div className="px-4 py-3 border-b border-[#111111]/15 flex items-center justify-between">
                <h2 className="text-sm font-bold">
                  {activeModel.name} Records ({records.length})
                </h2>
                <span className="font-mono text-xs text-[#4A463F]">schema v{activeModel.version}</span>
              </div>
              {records.length === 0 ? (
                <div className="p-8 text-center text-xs text-[#4A463F]">
                  0 records stored for &ldquo;{activeModel.slug}&rdquo;. Insert a validated record using the form.
                </div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#FAF7F0] border-b border-[#111111]/15 font-mono text-[#4A463F]">
                    <tr>
                      <th className="px-3 py-2">Record ID</th>
                      {activeModel.fields.map((f) => (
                        <th key={f.name} className="px-3 py-2">
                          {f.name}
                        </th>
                      ))}
                      <th className="px-3 py-2 text-right">Delete</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#111111]/10">
                    {records.map((rec) => (
                      <tr key={rec.record_id} className="hover:bg-[#FAF7F0]">
                        <td className="px-3 py-2 font-mono text-[#4A463F]">{rec.record_id}</td>
                        {activeModel.fields.map((f) => (
                          <td key={f.name} className="px-3 py-2 font-mono-tabular">
                            {rec.data[f.name] !== undefined ? String(rec.data[f.name]) : '—'}
                          </td>
                        ))}
                        <td className="px-3 py-2 text-right">
                          <button
                            type="button"
                            aria-label={`Delete record ${rec.record_id}`}
                            onClick={() => void handleDeleteRecord(rec.record_id)}
                            className="text-[#B91C1C] hover:underline cursor-pointer"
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
              onSubmit={handleCreateRecord}
              className="lg:col-span-4 border border-[#111111]/20 bg-[#FFFFFF] p-5 space-y-3"
            >
              <h2 className="text-sm font-bold">Insert Validated Record</h2>
              {activeModel.fields.map((f) => (
                <div key={f.name}>
                  <label htmlFor={`rec-${f.name}`} className="block text-xs font-semibold mb-1">
                    {f.name}{' '}
                    <span className="font-mono font-normal text-[#4A463F]">
                      ({f.type}
                      {f.required ? ', required' : ''})
                    </span>
                  </label>
                  {f.type === 'enum' ? (
                    <select
                      id={`rec-${f.name}`}
                      value={recordDraft[f.name] ?? ''}
                      onChange={(e) =>
                        setRecordDraft((prev) => ({ ...prev, [f.name]: e.target.value }))
                      }
                      className="w-full px-3 py-2 text-xs border border-[#111111]/25 bg-[#FAF7F0]"
                    >
                      <option value="">Select value...</option>
                      {(f.enum_values ?? []).map((v) => (
                        <option key={v} value={v}>
                          {v}
                        </option>
                      ))}
                    </select>
                  ) : f.type === 'boolean' ? (
                    <select
                      id={`rec-${f.name}`}
                      value={recordDraft[f.name] ?? ''}
                      onChange={(e) =>
                        setRecordDraft((prev) => ({ ...prev, [f.name]: e.target.value }))
                      }
                      className="w-full px-3 py-2 text-xs border border-[#111111]/25 bg-[#FAF7F0]"
                    >
                      <option value="">Select boolean...</option>
                      <option value="true">true</option>
                      <option value="false">false</option>
                    </select>
                  ) : (
                    <input
                      id={`rec-${f.name}`}
                      type={f.type === 'number' ? 'number' : 'text'}
                      value={recordDraft[f.name] ?? ''}
                      onChange={(e) =>
                        setRecordDraft((prev) => ({ ...prev, [f.name]: e.target.value }))
                      }
                      placeholder={f.type === 'datetime' ? '2026-12-01T10:00:00Z' : `Enter ${f.name}`}
                      className="w-full px-3 py-2 text-xs border border-[#111111]/25 bg-[#FAF7F0]"
                    />
                  )}
                </div>
              ))}
              <button
                type="submit"
                className="w-full py-2 text-xs font-bold bg-[#FF5412] text-[#FFFFFF] border border-[#111111] hover:bg-[#D93F04] cursor-pointer"
              >
                Create Record
              </button>
            </form>
          </div>
        )}
      </div>
    );
  }

  // Default: Model Studio
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-extrabold">Model Studio</h1>
          <p className="text-xs text-[#4A463F] mt-1">
            Define typed relational models, validation rules, migrations, and JSON schema bundles.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void handleExportSchema()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border border-[#111111] bg-[#FFFFFF] hover:bg-[#FFD426] cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" />
          Export Schema JSON
        </button>
      </div>

      {error && <div className="p-3 text-xs bg-[#FEF2F2] text-[#B91C1C] border border-[#B91C1C]/40">{error}</div>}
      {feedback && <div className="p-3 text-xs bg-[#F0FDF4] text-[#15803D] border border-[#15803D]/40">{feedback}</div>}

      {exportedSchema && (
        <div className="border border-[#111111] bg-[#111111] text-[#F6F0E4] p-4">
          <div className="flex justify-between items-center mb-2">
            <span className="font-mono text-xs text-[#FFD426]">Exported Schema Bundle (rockit-model-bundle/v1)</span>
            <button
              type="button"
              onClick={() => setExportedSchema(null)}
              className="text-xs font-mono text-[#EBE2D0] hover:underline cursor-pointer"
            >
              Close
            </button>
          </div>
          <pre className="text-xs font-mono overflow-x-auto max-h-56">{exportedSchema}</pre>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-6 space-y-5">
          <div className="border border-[#111111]/20 bg-[#FFFFFF]">
            <div className="px-4 py-3 border-b border-[#111111]/15">
              <h2 className="text-sm font-bold">Defined Models ({models.length})</h2>
            </div>
            {models.length === 0 ? (
              <div className="p-8 text-center text-xs text-[#4A463F]">
                0 models defined yet. Create your first schema on the right.
              </div>
            ) : (
              <div className="divide-y divide-[#111111]/10">
                {models.map((m) => (
                  <div key={m.model_id} className="p-4 flex items-start justify-between gap-4">
                    <div>
                      <p className="font-bold text-sm">
                        {m.name}{' '}
                        <span className="font-mono text-xs font-normal text-[#4A463F]">
                          · {m.slug} · v{m.version}
                        </span>
                      </p>
                      <p className="text-xs text-[#4A463F] mt-1">
                        {m.fields.map((f) => `${f.name}:${f.type}${f.required ? '*' : ''}`).join(' · ')}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedSlug(m.slug);
                        ctx.onNavigate('data');
                      }}
                      className="text-xs font-semibold text-[#FF5412] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Browse Data
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="border border-[#111111]/20 bg-[#FFFFFF]">
            <div className="px-4 py-3 border-b border-[#111111]/15">
              <h2 className="text-sm font-bold">Migration History ({migrations.length})</h2>
            </div>
            {migrations.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#4A463F]">No schema migrations recorded yet.</div>
            ) : (
              <div className="divide-y divide-[#111111]/10 text-xs">
                {migrations.slice(0, 6).map((mig) => (
                  <div key={mig.migration_id} className="px-4 py-2.5 flex justify-between gap-4">
                    <span>{mig.summary}</span>
                    <span className="font-mono text-[#4A463F] shrink-0">v{mig.version}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <form
          onSubmit={handleCreateModel}
          className="lg:col-span-6 border border-[#111111]/20 bg-[#FFFFFF] p-5 space-y-4"
        >
          <h2 className="text-sm font-bold flex items-center gap-1.5">
            <Plus className="w-4 h-4 text-[#FF5412]" /> Define New Model
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="mdl-name" className="block text-xs font-semibold mb-1">
                Model Name
              </label>
              <input
                id="mdl-name"
                required
                value={modelName}
                onChange={(e) => {
                  setModelName(e.target.value);
                  if (!modelSlug) {
                    setModelSlug(
                      e.target.value.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')
                    );
                  }
                }}
                placeholder="e.g. Field Note"
                className="w-full px-3 py-2 text-xs border border-[#111111]/25 bg-[#FAF7F0]"
              />
            </div>
            <div>
              <label htmlFor="mdl-slug" className="block text-xs font-semibold mb-1">
                Slug
              </label>
              <input
                id="mdl-slug"
                required
                value={modelSlug}
                onChange={(e) => setModelSlug(e.target.value)}
                placeholder="field_note"
                className="w-full px-3 py-2 text-xs font-mono border border-[#111111]/25 bg-[#FAF7F0]"
              />
            </div>
          </div>

          <div>
            <label htmlFor="mdl-desc" className="block text-xs font-semibold mb-1">
              Description
            </label>
            <input
              id="mdl-desc"
              value={modelDesc}
              onChange={(e) => setModelDesc(e.target.value)}
              placeholder="What records belong in this collection?"
              className="w-full px-3 py-2 text-xs border border-[#111111]/25 bg-[#FAF7F0]"
            />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold">Fields</span>
              <button
                type="button"
                onClick={() =>
                  setFields((prev) => [
                    ...prev,
                    { name: `field_${prev.length + 1}`, type: 'string', required: false },
                  ])
                }
                className="text-xs font-semibold text-[#FF5412] hover:underline cursor-pointer"
              >
                + Add Field
              </button>
            </div>
            {fields.map((f, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                <input
                  aria-label={`Field ${idx + 1} name`}
                  value={f.name}
                  onChange={(e) =>
                    setFields((prev) =>
                      prev.map((item, i) => (i === idx ? { ...item, name: e.target.value } : item))
                    )
                  }
                  className="col-span-4 px-2 py-1.5 text-xs font-mono border border-[#111111]/25 bg-[#FAF7F0]"
                />
                <select
                  aria-label={`Field ${idx + 1} type`}
                  value={f.type}
                  onChange={(e) =>
                    setFields((prev) =>
                      prev.map((item, i) =>
                        i === idx
                          ? {
                              ...item,
                              type: e.target.value as FieldType,
                              enum_values:
                                e.target.value === 'enum' ? ['draft', 'verified'] : undefined,
                            }
                          : item
                      )
                    )
                  }
                  className="col-span-4 px-2 py-1.5 text-xs border border-[#111111]/25 bg-[#FAF7F0]"
                >
                  <option value="string">string</option>
                  <option value="number">number</option>
                  <option value="boolean">boolean</option>
                  <option value="datetime">datetime</option>
                  <option value="enum">enum</option>
                  <option value="json">json</option>
                  <option value="relation">relation</option>
                </select>
                <label className="col-span-3 flex items-center gap-1 text-xs">
                  <input
                    type="checkbox"
                    checked={f.required}
                    onChange={(e) =>
                      setFields((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, required: e.target.checked } : item
                        )
                      )
                    }
                  />
                  Req
                </label>
                <button
                  type="button"
                  aria-label={`Remove field ${f.name}`}
                  onClick={() => setFields((prev) => prev.filter((_, i) => i !== idx))}
                  className="col-span-1 text-[#B91C1C] cursor-pointer"
                >
                  ×
                </button>
              </div>
            ))}
          </div>

          <button
            type="submit"
            className="w-full py-2 text-xs font-bold bg-[#111111] text-[#FFD426] hover:bg-[#FF5412] hover:text-[#FFFFFF] transition-colors cursor-pointer"
          >
            Create Model &amp; Record Migration
          </button>
        </form>
      </div>
    </div>
  );
}
