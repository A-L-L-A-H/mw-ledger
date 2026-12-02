import { useEffect, useState, type FormEvent } from 'react';
import {
  Archive,
  CheckCircle2,
  Download,
  FileUp,
  GitCommitHorizontal,
  Lock,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type {
  EventClassification,
  EvidenceObject,
  LedgerEvent,
  ProvenanceEntity,
  ProvenanceRelation,
  SealedSegmentManifest,
  StreamVerificationReport,
} from '../../../packages/contracts';
import { EVENT_CLASSIFICATIONS } from '../../../packages/contracts';
import { ApiClientError, apiRequest } from '../../lib/api';
import type { ConsoleContextProps, ConsoleSectionId } from './types';

interface StreamSummary {
  stream_id: string;
  event_count: number;
  latest_sequence: number;
  latest_hash: string;
  last_recorded_at: string;
  sealed_segments: number;
}

interface ProvenanceGraphResponse {
  entities: ProvenanceEntity[];
  relations: ProvenanceRelation[];
  correction_chains: Array<{
    original_event_id: string;
    correction_event_id: string;
    stream_id: string;
    recorded_at: string;
    reason: string;
  }>;
  timeline: Array<{
    id: string;
    kind: 'event' | 'evidence' | 'entity';
    timestamp: string;
    label: string;
    classification?: string;
    actor_id?: string;
    is_derived: boolean;
  }>;
}

export function LedgerViews({
  section,
  ctx,
}: {
  section: ConsoleSectionId;
  ctx: ConsoleContextProps;
}) {
  const wsId = ctx.activeWorkspace?.workspace_id;
  const projId = ctx.activeProject?.project_id;

  const [streams, setStreams] = useState<StreamSummary[]>([]);
  const [segments, setSegments] = useState<SealedSegmentManifest[]>([]);
  const [events, setEvents] = useState<LedgerEvent[]>([]);
  const [evidence, setEvidence] = useState<EvidenceObject[]>([]);
  const [provenance, setProvenance] = useState<ProvenanceGraphResponse | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Append event form
  const [streamId, setStreamId] = useState('witness.primary');
  const [eventType, setEventType] = useState('record.observed');
  const [classification, setClassification] = useState<EventClassification>('observation');
  const [source, setSource] = useState('console-studio');
  const [payloadText, setPayloadText] = useState('{"summary":"Verified field entry"}');
  const [selectedEvidenceId, setSelectedEvidenceId] = useState('');
  const [correctsEventId, setCorrectsEventId] = useState('');

  // Evidence upload form
  const [evFilename, setEvFilename] = useState('witness-note.txt');
  const [evContent, setEvContent] = useState('');
  const [evRetention, setEvRetention] = useState<EvidenceObject['retention_policy']>('none');
  const [evClassification, setEvClassification] = useState<EventClassification>('observation');
  const [evDesc, setEvDesc] = useState('');
  const [downloadedPreview, setDownloadedPreview] = useState<{
    filename: string;
    sha256_verified: boolean;
    text: string;
  } | null>(null);

  // Verification state
  const [verifyStreamId, setVerifyStreamId] = useState('');
  const [verifyReport, setVerifyReport] = useState<StreamVerificationReport | null>(null);
  const [segmentVerifyResult, setSegmentVerifyResult] = useState<string | null>(null);

  // Provenance entity creation
  const [entKind, setEntKind] = useState<ProvenanceEntity['kind']>('source');
  const [entName, setEntName] = useState('');
  const [entRef, setEntRef] = useState('');
  const [entDerived, setEntDerived] = useState(false);

  const loadAll = async () => {
    if (!wsId || !projId) return;
    try {
      const [streamRes, eventRes, evRes, provRes] = await Promise.all([
        apiRequest<{ streams: StreamSummary[]; segments: SealedSegmentManifest[] }>(
          'GET',
          `/v1/workspaces/${wsId}/projects/${projId}/ledger/streams`
        ),
        apiRequest<{ events: LedgerEvent[] }>(
          'GET',
          `/v1/workspaces/${wsId}/projects/${projId}/ledger/events`
        ),
        apiRequest<{ evidence: EvidenceObject[] }>(
          'GET',
          `/v1/workspaces/${wsId}/projects/${projId}/evidence`
        ),
        apiRequest<ProvenanceGraphResponse>(
          'GET',
          `/v1/workspaces/${wsId}/projects/${projId}/provenance`
        ),
      ]);
      setStreams(streamRes.streams);
      setSegments(streamRes.segments);
      setEvents(eventRes.events);
      setEvidence(evRes.evidence);
      setProvenance(provRes);
      if (!verifyStreamId && streamRes.streams.length > 0) {
        setVerifyStreamId(streamRes.streams[0].stream_id);
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to load ledger data.');
    }
  };

  useEffect(() => {
    setError(null);
    setFeedback(null);
    void loadAll();
  }, [wsId, projId, section]);

  if (!wsId || !projId) {
    return (
      <div className="p-8 border border-[#111111]/20 bg-[#FFFFFF] text-xs text-[#4A463F]">
        Select or create a workspace and project first to inspect the Raqib–Atid Ledger.
      </div>
    );
  }

  const handleAppendEvent = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(payloadText) as Record<string, unknown>;
    } catch {
      setError('Event payload must be a valid JSON object.');
      return;
    }

    try {
      const res = await apiRequest<{ event: LedgerEvent }>(
        'POST',
        `/v1/workspaces/${wsId}/projects/${projId}/ledger/events`,
        {
          stream_id: streamId,
          event_type: eventType,
          classification,
          source,
          payload,
          evidence_references: selectedEvidenceId ? [selectedEvidenceId] : [],
          corrects_event_id: classification === 'correction' ? correctsEventId || null : null,
        }
      );
      setFeedback(
        `Appended ${res.event.stream_id} #${res.event.sequence_number} (${res.event.event_id}) signed with ${res.event.key_id}.`
      );
      setVerifyStreamId(res.event.stream_id);
      if (classification === 'correction') setCorrectsEventId('');
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to append event.');
    }
  };

  const handleTestImmutability = async (eventId: string) => {
    setError(null);
    setFeedback(null);
    try {
      await apiRequest('DELETE', `/v1/workspaces/${wsId}/projects/${projId}/ledger/events/${eventId}`);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 405) {
        setFeedback(`Append-only guard verified (HTTP 405): ${err.message}`);
      } else {
        setError(err instanceof Error ? err.message : 'Unexpected error.');
      }
    }
  };

  const handleUploadEvidence = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    if (!evContent.trim()) {
      setError('Provide artifact content before uploading to the Evidence Vault.');
      return;
    }
    try {
      const encoded = btoa(unescape(encodeURIComponent(evContent)));
      const res = await apiRequest<{ evidence: EvidenceObject }>(
        'POST',
        `/v1/workspaces/${wsId}/projects/${projId}/evidence`,
        {
          filename: evFilename,
          content_type: evFilename.endsWith('.json') ? 'application/json' : 'text/plain',
          content_base64: encoded,
          retention_policy: evRetention,
          classification: evClassification,
          description: evDesc,
        }
      );
      setEvContent('');
      setEvDesc('');
      setFeedback(
        `Stored ${res.evidence.filename} (${res.evidence.evidence_id}) · SHA-256 ${res.evidence.sha256.slice(0, 16)}…`
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Evidence upload failed.');
    }
  };

  const handleDownloadEvidence = async (evidenceId: string) => {
    setError(null);
    try {
      const res = await apiRequest<{
        meta: EvidenceObject;
        sha256_verified: boolean;
        content_base64: string;
      }>('GET', `/v1/workspaces/${wsId}/projects/${projId}/evidence/${evidenceId}/download`);
      const text = decodeURIComponent(escape(atob(res.content_base64)));
      setDownloadedPreview({
        filename: res.meta.filename,
        sha256_verified: res.sha256_verified,
        text,
      });
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Download failed.');
    }
  };

  const handleVerifyStream = async (targetStream: string) => {
    if (!targetStream) return;
    setError(null);
    try {
      const res = await apiRequest<{ report: StreamVerificationReport }>(
        'GET',
        `/v1/workspaces/${wsId}/projects/${projId}/ledger/streams/${encodeURIComponent(targetStream)}/verify`
      );
      setVerifyReport(res.report);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Verification failed.');
    }
  };

  const handleSealSegment = async (targetStream: string) => {
    if (!targetStream) return;
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ segment: SealedSegmentManifest }>(
        'POST',
        `/v1/workspaces/${wsId}/projects/${projId}/ledger/streams/${encodeURIComponent(targetStream)}/seal`,
        {}
      );
      setFeedback(
        `Sealed segment ${res.segment.segment_id} (seq ${res.segment.start_sequence}–${res.segment.end_sequence}) with verified Merkle root ${res.segment.merkle_root.slice(0, 16)}…`
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Segment sealing failed.');
    }
  };

  const handleVerifySegment = async (segmentId: string) => {
    setError(null);
    try {
      const res = await apiRequest<{ valid: boolean; events_verified: number; issues: Array<{ message: string }> }>(
        'GET',
        `/v1/workspaces/${wsId}/projects/${projId}/ledger/segments/${segmentId}/verify`
      );
      setSegmentVerifyResult(
        res.valid
          ? `Segment ${segmentId} PASSED independent archive, Merkle root, and Ed25519 verification (${res.events_verified} event(s)).`
          : `Segment ${segmentId} FAILED verification: ${res.issues.map((i) => i.message).join('; ')}`
      );
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Segment verification failed.');
    }
  };

  const handleAddEntity = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('POST', `/v1/workspaces/${wsId}/projects/${projId}/provenance/entities`, {
        kind: entKind,
        name: entName,
        external_ref: entRef,
        is_derived: entDerived,
      });
      setEntName('');
      setEntRef('');
      setEntDerived(false);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to create provenance entity.');
    }
  };

  if (section === 'streams') {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="font-display text-2xl font-extrabold">Event Streams</h1>
            <p className="text-xs text-[#4A463F] mt-1">
              Each stream maintains an independent monotonic sequence and SHA-256 hash chain.
            </p>
          </div>
          <button
            type="button"
            onClick={() => ctx.onNavigate('ledger')}
            className="px-3.5 py-2 text-xs font-bold bg-[#FF5412] text-[#FFFFFF] border border-[#111111] cursor-pointer"
          >
            Append Event
          </button>
        </div>

        {streams.length === 0 ? (
          <div className="p-8 border border-[#111111]/20 bg-[#FFFFFF] text-center text-xs text-[#4A463F]">
            0 streams recorded in this project. Append your first signed event in Ledger Explorer.
          </div>
        ) : (
          <div className="border border-[#111111]/20 bg-[#FFFFFF] overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#FAF7F0] border-b border-[#111111]/15 font-mono text-[#4A463F]">
                <tr>
                  <th className="px-4 py-2.5">Stream ID</th>
                  <th className="px-4 py-2.5 text-right">Events</th>
                  <th className="px-4 py-2.5 text-right">Sealed Segments</th>
                  <th className="px-4 py-2.5">Latest Event Hash</th>
                  <th className="px-4 py-2.5 text-right">Verify</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#111111]/10">
                {streams.map((st) => (
                  <tr key={st.stream_id} className="hover:bg-[#FAF7F0]">
                    <td className="px-4 py-2.5 font-mono font-bold">{st.stream_id}</td>
                    <td className="px-4 py-2.5 text-right font-mono-tabular">{st.event_count}</td>
                    <td className="px-4 py-2.5 text-right font-mono-tabular">{st.sealed_segments}</td>
                    <td className="px-4 py-2.5 font-mono text-[#4A463F]">
                      {st.latest_hash.slice(0, 20)}…
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => {
                          setVerifyStreamId(st.stream_id);
                          ctx.onNavigate('integrity');
                          void handleVerifyStream(st.stream_id);
                        }}
                        className="text-xs font-semibold text-[#FF5412] hover:underline cursor-pointer"
                      >
                        Verify Chain
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  }

  if (section === 'evidence') {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="font-display text-2xl font-extrabold">Evidence Vault</h1>
          <p className="text-xs text-[#4A463F] mt-1">
            Private SHA-256 content-addressed evidence storage. Retention locks are strictly opt-in
            per object—never indefinite by default.
          </p>
        </div>

        {error && <div className="p-3 text-xs bg-[#FEF2F2] text-[#B91C1C] border border-[#B91C1C]/40">{error}</div>}
        {feedback && <div className="p-3 text-xs bg-[#F0FDF4] text-[#15803D] border border-[#15803D]/40">{feedback}</div>}

        {downloadedPreview && (
          <div className="border-2 border-[#111111] bg-[#FAF7F0] p-4">
            <div className="flex items-center justify-between text-xs font-mono">
              <span className="font-bold">
                Downloaded: {downloadedPreview.filename} · SHA-256{' '}
                {downloadedPreview.sha256_verified ? 'VERIFIED' : 'MISMATCH'}
              </span>
              <button
                type="button"
                onClick={() => setDownloadedPreview(null)}
                className="underline cursor-pointer"
              >
                Close
              </button>
            </div>
            <pre className="mt-2 p-3 bg-[#FFFFFF] border border-[#111111]/15 text-xs font-mono overflow-x-auto max-h-48">
              {downloadedPreview.text}
            </pre>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 border border-[#111111]/20 bg-[#FFFFFF] overflow-x-auto">
            <div className="px-4 py-3 border-b border-[#111111]/15">
              <h2 className="text-sm font-bold">Vaulted Evidence ({evidence.length})</h2>
            </div>
            {evidence.length === 0 ? (
              <div className="p-8 text-center text-xs text-[#4A463F]">
                0 evidence artifacts stored. Upload a document or custody record on the right.
              </div>
            ) : (
              <table className="w-full text-left text-xs">
                <thead className="bg-[#FAF7F0] border-b border-[#111111]/15 font-mono text-[#4A463F]">
                  <tr>
                    <th className="px-3 py-2.5">File</th>
                    <th className="px-3 py-2.5">SHA-256</th>
                    <th className="px-3 py-2.5">Retention</th>
                    <th className="px-3 py-2.5 text-right">Verify &amp; Download</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#111111]/10">
                  {evidence.map((ev) => (
                    <tr key={ev.evidence_id} className="hover:bg-[#FAF7F0]">
                      <td className="px-3 py-2.5">
                        <p className="font-semibold">{ev.filename}</p>
                        <p className="font-mono text-[11px] text-[#4A463F]">
                          {ev.evidence_id} · {ev.size_bytes} B
                        </p>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[#4A463F]">
                        {ev.sha256.slice(0, 14)}…
                      </td>
                      <td className="px-3 py-2.5 font-mono">{ev.retention_policy}</td>
                      <td className="px-3 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => void handleDownloadEvidence(ev.evidence_id)}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-[#FF5412] hover:underline cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" /> Inspect
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <form
            onSubmit={handleUploadEvidence}
            className="lg:col-span-5 border border-[#111111]/20 bg-[#FFFFFF] p-5 space-y-3"
          >
            <h2 className="text-sm font-bold flex items-center gap-1.5">
              <FileUp className="w-4 h-4 text-[#FF5412]" /> Upload Evidence Artifact
            </h2>
            <div>
              <label htmlFor="ev-file" className="block text-xs font-semibold mb-1">
                Filename
              </label>
              <input
                id="ev-file"
                required
                value={evFilename}
                onChange={(e) => setEvFilename(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono border border-[#111111]/25 bg-[#FAF7F0]"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="ev-class" className="block text-xs font-semibold mb-1">
                  Classification
                </label>
                <select
                  id="ev-class"
                  value={evClassification}
                  onChange={(e) => setEvClassification(e.target.value as EventClassification)}
                  className="w-full px-2.5 py-2 text-xs border border-[#111111]/25 bg-[#FAF7F0]"
                >
                  {EVENT_CLASSIFICATIONS.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="ev-ret" className="block text-xs font-semibold mb-1">
                  Retention Policy
                </label>
                <select
                  id="ev-ret"
                  value={evRetention}
                  onChange={(e) =>
                    setEvRetention(e.target.value as EvidenceObject['retention_policy'])
                  }
                  className="w-full px-2.5 py-2 text-xs border border-[#111111]/25 bg-[#FAF7F0]"
                >
                  <option value="none">none (no lock)</option>
                  <option value="30d">30 days</option>
                  <option value="90d">90 days</option>
                  <option value="365d">365 days</option>
                  <option value="legal_hold">legal_hold (explicit)</option>
                </select>
              </div>
            </div>
            <div>
              <label htmlFor="ev-desc" className="block text-xs font-semibold mb-1">
                Description
              </label>
              <input
                id="ev-desc"
                value={evDesc}
                onChange={(e) => setEvDesc(e.target.value)}
                placeholder="Source context and chain-of-custody notes"
                className="w-full px-3 py-2 text-xs border border-[#111111]/25 bg-[#FAF7F0]"
              />
            </div>
            <div>
              <label htmlFor="ev-body" className="block text-xs font-semibold mb-1">
                Artifact Content (hashed with SHA-256 on server)
              </label>
              <textarea
                id="ev-body"
                required
                rows={4}
                value={evContent}
                onChange={(e) => setEvContent(e.target.value)}
                placeholder="Paste JSON manifest, witness record, or log excerpt..."
                className="w-full px-3 py-2 text-xs font-mono border border-[#111111]/25 bg-[#FAF7F0]"
              />
            </div>
            <button
              type="submit"
              className="w-full py-2 text-xs font-bold bg-[#111111] text-[#FFD426] hover:bg-[#FF5412] hover:text-[#FFFFFF] transition-colors cursor-pointer"
            >
              Hash &amp; Store in Vault
            </button>
          </form>
        </div>
      </div>
    );
  }

  if (section === 'integrity') {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="font-display text-2xl font-extrabold">Integrity Check &amp; Merkle Checkpoints</h1>
          <p className="text-xs text-[#4A463F] mt-1">
            Independently audit sequence continuity, SHA-256 hash links, Ed25519 signatures, and
            sealed R2 archive segments.
          </p>
        </div>

        {error && <div className="p-3 text-xs bg-[#FEF2F2] text-[#B91C1C] border border-[#B91C1C]/40">{error}</div>}
        {feedback && <div className="p-3 text-xs bg-[#F0FDF4] text-[#15803D] border border-[#15803D]/40">{feedback}</div>}
        {segmentVerifyResult && (
          <div className="p-3 text-xs font-mono bg-[#FAF7F0] border border-[#111111]">
            {segmentVerifyResult}
          </div>
        )}

        <div className="border border-[#111111]/20 bg-[#FFFFFF] p-5">
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex-1 min-w-[220px]">
              <label htmlFor="verify-stream" className="block text-xs font-semibold mb-1">
                Target Event Stream
              </label>
              <select
                id="verify-stream"
                value={verifyStreamId}
                onChange={(e) => setVerifyStreamId(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono border border-[#111111]/25 bg-[#FAF7F0]"
              >
                <option value="">Select a stream...</option>
                {streams.map((st) => (
                  <option key={st.stream_id} value={st.stream_id}>
                    {st.stream_id} ({st.event_count} events)
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              disabled={!verifyStreamId}
              onClick={() => void handleVerifyStream(verifyStreamId)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold bg-[#111111] text-[#FFD426] hover:bg-[#FF5412] hover:text-[#FFFFFF] disabled:opacity-40 cursor-pointer"
            >
              <ShieldCheck className="w-4 h-4" />
              Run Integrity Audit
            </button>
            <button
              type="button"
              disabled={!verifyStreamId}
              onClick={() => void handleSealSegment(verifyStreamId)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold bg-[#FFD426] text-[#111111] border border-[#111111] hover:bg-[#FF5412] hover:text-[#FFFFFF] disabled:opacity-40 cursor-pointer"
            >
              <Archive className="w-4 h-4" />
              Seal Merkle Segment
            </button>
          </div>

          {verifyReport && (
            <div className="mt-5 pt-5 border-t border-[#111111]/15 space-y-3">
              <div className="flex items-center gap-2 text-sm font-bold">
                {verifyReport.valid ? (
                  <CheckCircle2 className="w-5 h-5 text-[#15803D]" />
                ) : (
                  <ShieldAlert className="w-5 h-5 text-[#B91C1C]" />
                )}
                <span>
                  {verifyReport.valid
                    ? `VERIFIED · ${verifyReport.stream_id} (${verifyReport.event_count} event(s))`
                    : `INTEGRITY FAILURE · ${verifyReport.issues.length} issue(s) found`}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs font-mono">
                <div className="p-3 bg-[#FAF7F0] border border-[#111111]/15">
                  Sequence Continuity: {verifyReport.sequence_continuous ? 'PASS' : 'FAIL'}
                </div>
                <div className="p-3 bg-[#FAF7F0] border border-[#111111]/15">
                  SHA-256 Hash Chain: {verifyReport.hash_chain_valid ? 'PASS' : 'FAIL'}
                </div>
                <div className="p-3 bg-[#FAF7F0] border border-[#111111]/15">
                  Ed25519 Signatures: {verifyReport.signatures_valid ? 'PASS' : 'FAIL'}
                </div>
              </div>
              {verifyReport.merkle_root && (
                <p className="text-xs font-mono text-[#4A463F] break-all">
                  Computed Merkle Root: <span className="text-[#111111]">{verifyReport.merkle_root}</span>
                </p>
              )}
              <p className="text-xs text-[#4A463F]">{verifyReport.note}</p>
            </div>
          )}
        </div>

        <div className="border border-[#111111]/20 bg-[#FFFFFF]">
          <div className="px-4 py-3 border-b border-[#111111]/15">
            <h2 className="text-sm font-bold">Sealed Archive Segments ({segments.length})</h2>
          </div>
          {segments.length === 0 ? (
            <div className="p-6 text-center text-xs text-[#4A463F]">
              No sealed Merkle segments archived yet. Seal a stream above to archive and verify it.
            </div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="bg-[#FAF7F0] border-b border-[#111111]/15 font-mono text-[#4A463F]">
                <tr>
                  <th className="px-4 py-2.5">Segment</th>
                  <th className="px-4 py-2.5">Stream &amp; Range</th>
                  <th className="px-4 py-2.5">Merkle Root</th>
                  <th className="px-4 py-2.5 text-right">Independent Check</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#111111]/10">
                {segments.map((seg) => (
                  <tr key={seg.segment_id}>
                    <td className="px-4 py-2.5 font-mono font-semibold">{seg.segment_id}</td>
                    <td className="px-4 py-2.5 font-mono">
                      {seg.stream_id} · #{seg.start_sequence}–#{seg.end_sequence}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[#4A463F]">
                      {seg.merkle_root.slice(0, 18)}…
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => void handleVerifySegment(seg.segment_id)}
                        className="text-xs font-semibold text-[#FF5412] hover:underline cursor-pointer"
                      >
                        Verify Archive
                      </button>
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

  if (section === 'provenance') {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="font-display text-2xl font-extrabold">Provenance Graph &amp; Lineage</h1>
          <p className="text-xs text-[#4A463F] mt-1">
            Sources, actors, entities, correction chains, and chronological timeline. Any derived or
            interpreted content is explicitly labeled and never overwrites primary records.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 space-y-5">
            <div className="border border-[#111111]/20 bg-[#FFFFFF]">
              <div className="px-4 py-3 border-b border-[#111111]/15">
                <h2 className="text-sm font-bold">
                  Correction Lineage ({provenance?.correction_chains.length ?? 0})
                </h2>
              </div>
              {!provenance || provenance.correction_chains.length === 0 ? (
                <div className="p-6 text-xs text-[#4A463F]">
                  No correction chains recorded yet. Append a correction event in Ledger Explorer to
                  preserve original history while recording an amendment.
                </div>
              ) : (
                <div className="divide-y divide-[#111111]/10 text-xs">
                  {provenance.correction_chains.map((c) => (
                    <div key={c.correction_event_id} className="p-4">
                      <p className="font-mono font-semibold text-[#111111]">
                        {c.correction_event_id} → corrects → {c.original_event_id}
                      </p>
                      <p className="text-[#4A463F] mt-1">{c.reason}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="border border-[#111111]/20 bg-[#FFFFFF]">
              <div className="px-4 py-3 border-b border-[#111111]/15">
                <h2 className="text-sm font-bold">
                  Provenance Timeline ({provenance?.timeline.length ?? 0})
                </h2>
              </div>
              {!provenance || provenance.timeline.length === 0 ? (
                <div className="p-6 text-xs text-[#4A463F]">Timeline is empty.</div>
              ) : (
                <div className="divide-y divide-[#111111]/10 text-xs">
                  {provenance.timeline.slice(0, 15).map((item) => (
                    <div key={item.id} className="px-4 py-2.5 flex items-center justify-between gap-4">
                      <div>
                        <span className="font-semibold">{item.label}</span>
                        <span className="ml-2 font-mono text-[#4A463F]">
                          {item.classification ? `· ${item.classification}` : ''}
                          {item.is_derived ? ' · DERIVED' : ''}
                        </span>
                      </div>
                      <span className="font-mono text-[11px] text-[#4A463F] shrink-0">
                        {new Date(item.timestamp).toLocaleTimeString()}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="lg:col-span-5 space-y-5">
            <form
              onSubmit={handleAddEntity}
              className="border border-[#111111]/20 bg-[#FFFFFF] p-5 space-y-3"
            >
              <h2 className="text-sm font-bold">Register Provenance Entity</h2>
              <div>
                <label htmlFor="ent-kind" className="block text-xs font-semibold mb-1">
                  Entity Kind
                </label>
                <select
                  id="ent-kind"
                  value={entKind}
                  onChange={(e) => setEntKind(e.target.value as ProvenanceEntity['kind'])}
                  className="w-full px-3 py-2 text-xs border border-[#111111]/25 bg-[#FAF7F0]"
                >
                  <option value="source">source</option>
                  <option value="actor">actor</option>
                  <option value="subject">subject</option>
                  <option value="artifact">artifact</option>
                  <option value="decision">decision</option>
                </select>
              </div>
              <div>
                <label htmlFor="ent-name" className="block text-xs font-semibold mb-1">
                  Name
                </label>
                <input
                  id="ent-name"
                  required
                  value={entName}
                  onChange={(e) => setEntName(e.target.value)}
                  placeholder="e.g. Gate Sensor B04"
                  className="w-full px-3 py-2 text-xs border border-[#111111]/25 bg-[#FAF7F0]"
                />
              </div>
              <div>
                <label htmlFor="ent-ref" className="block text-xs font-semibold mb-1">
                  External Reference
                </label>
                <input
                  id="ent-ref"
                  value={entRef}
                  onChange={(e) => setEntRef(e.target.value)}
                  placeholder="e.g. urn:sensor:b04"
                  className="w-full px-3 py-2 text-xs font-mono border border-[#111111]/25 bg-[#FAF7F0]"
                />
              </div>
              <label className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={entDerived}
                  onChange={(e) => setEntDerived(e.target.checked)}
                />
                Mark explicitly as derived interpretation
              </label>
              <button
                type="submit"
                className="w-full py-2 text-xs font-bold bg-[#111111] text-[#FFD426] hover:bg-[#FF5412] hover:text-[#FFFFFF] cursor-pointer"
              >
                Register Entity
              </button>
            </form>

            <div className="border border-[#111111]/20 bg-[#FFFFFF] p-4">
              <h2 className="text-sm font-bold mb-2">
                Entities ({provenance?.entities.length ?? 0}) &amp; Relations (
                {provenance?.relations.length ?? 0})
              </h2>
              {!provenance || provenance.entities.length === 0 ? (
                <p className="text-xs text-[#4A463F]">0 entities registered yet.</p>
              ) : (
                <ul className="divide-y divide-[#111111]/10 text-xs">
                  {provenance.entities.map((ent) => (
                    <li key={ent.entity_id} className="py-2 flex justify-between gap-2">
                      <span>
                        <span className="font-mono text-[#FF5412]">{ent.kind}</span> · {ent.name}
                      </span>
                      <span className="font-mono text-[#4A463F]">
                        {ent.is_derived ? 'derived' : 'primary'}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Default: Ledger Explorer
  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-extrabold">Raqib–Atid Ledger Explorer</h1>
        <p className="text-xs text-[#4A463F] mt-1">
          Append-only cryptographically chained event recording. Every event is hashed with SHA-256
          and attested with an Ed25519 key.
        </p>
      </div>

      {error && <div className="p-3 text-xs bg-[#FEF2F2] text-[#B91C1C] border border-[#B91C1C]/40">{error}</div>}
      {feedback && <div className="p-3 text-xs bg-[#F0FDF4] text-[#15803D] border border-[#15803D]/40">{feedback}</div>}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 border border-[#111111]/20 bg-[#FFFFFF] overflow-x-auto">
          <div className="px-4 py-3 border-b border-[#111111]/15 flex items-center justify-between">
            <h2 className="text-sm font-bold">Recorded Events ({events.length})</h2>
            <span className="font-mono text-xs text-[#4A463F]">Append-Only</span>
          </div>
          {events.length === 0 ? (
            <div className="p-8 text-center text-xs text-[#4A463F]">
              0 events recorded in this project. Append your first signed event using the composer.
            </div>
          ) : (
            <div className="divide-y divide-[#111111]/10">
              {events.map((ev) => (
                <div key={ev.event_id} className="p-4 text-xs space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono font-bold text-[#111111]">
                      {ev.stream_id} #{ev.sequence_number} · {ev.event_type}
                    </span>
                    <span className="font-mono text-[#FF5412] font-semibold">
                      {ev.classification}
                    </span>
                  </div>
                  <p className="font-mono text-[11px] text-[#4A463F] break-all">
                    hash: {ev.event_hash.slice(0, 28)}… · prev: {ev.previous_hash.slice(0, 12)}… ·
                    key: {ev.key_id}
                  </p>
                  {ev.corrects_event_id && (
                    <p className="font-mono text-[11px] text-[#B45309]">
                      Corrects original event: {ev.corrects_event_id}
                    </p>
                  )}
                  <pre className="p-2 bg-[#FAF7F0] border border-[#111111]/10 font-mono text-[11px] overflow-x-auto">
                    {JSON.stringify(ev.payload)}
                  </pre>
                  <div className="flex items-center justify-between pt-1">
                    <span className="font-mono text-[11px] text-[#4A463F]">
                      {ev.event_id} · {ev.evidence_references.length} evidence ref(s)
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleTestImmutability(ev.event_id)}
                      className="inline-flex items-center gap-1 text-[11px] font-mono text-[#4A463F] hover:text-[#B91C1C] cursor-pointer"
                    >
                      <Lock className="w-3 h-3" /> Test Immutability Guard
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <form
          onSubmit={handleAppendEvent}
          className="lg:col-span-5 border border-[#111111]/20 bg-[#FFFFFF] p-5 space-y-3"
        >
          <h2 className="text-sm font-bold flex items-center gap-1.5">
            <GitCommitHorizontal className="w-4 h-4 text-[#FF5412]" /> Append Signed Event
          </h2>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="ev-stream" className="block text-xs font-semibold mb-1">
                Stream ID
              </label>
              <input
                id="ev-stream"
                required
                value={streamId}
                onChange={(e) => setStreamId(e.target.value)}
                className="w-full px-2.5 py-2 text-xs font-mono border border-[#111111]/25 bg-[#FAF7F0]"
              />
            </div>
            <div>
              <label htmlFor="ev-type" className="block text-xs font-semibold mb-1">
                Event Type
              </label>
              <input
                id="ev-type"
                required
                value={eventType}
                onChange={(e) => setEventType(e.target.value)}
                className="w-full px-2.5 py-2 text-xs font-mono border border-[#111111]/25 bg-[#FAF7F0]"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="ev-classification" className="block text-xs font-semibold mb-1">
                Classification
              </label>
              <select
                id="ev-classification"
                value={classification}
                onChange={(e) => setClassification(e.target.value as EventClassification)}
                className="w-full px-2.5 py-2 text-xs border border-[#111111]/25 bg-[#FAF7F0]"
              >
                {EVENT_CLASSIFICATIONS.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="ev-source" className="block text-xs font-semibold mb-1">
                Source
              </label>
              <input
                id="ev-source"
                required
                value={source}
                onChange={(e) => setSource(e.target.value)}
                className="w-full px-2.5 py-2 text-xs font-mono border border-[#111111]/25 bg-[#FAF7F0]"
              />
            </div>
          </div>

          {classification === 'correction' && (
            <div>
              <label htmlFor="ev-corrects" className="block text-xs font-semibold mb-1">
                Corrects Event ID (required for corrections)
              </label>
              <select
                id="ev-corrects"
                required
                value={correctsEventId}
                onChange={(e) => setCorrectsEventId(e.target.value)}
                className="w-full px-2.5 py-2 text-xs font-mono border border-[#111111]/25 bg-[#FAF7F0]"
              >
                <option value="">Select target event...</option>
                {events.map((ev) => (
                  <option key={ev.event_id} value={ev.event_id}>
                    {ev.stream_id} #{ev.sequence_number} ({ev.event_id})
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label htmlFor="ev-evidence-ref" className="block text-xs font-semibold mb-1">
              Attach Evidence Artifact (optional)
            </label>
            <select
              id="ev-evidence-ref"
              value={selectedEvidenceId}
              onChange={(e) => setSelectedEvidenceId(e.target.value)}
              className="w-full px-2.5 py-2 text-xs border border-[#111111]/25 bg-[#FAF7F0]"
            >
              <option value="">None</option>
              {evidence.map((ev) => (
                <option key={ev.evidence_id} value={ev.evidence_id}>
                  {ev.filename} ({ev.sha256.slice(0, 10)}…)
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="ev-payload" className="block text-xs font-semibold mb-1">
              JSON Payload
            </label>
            <textarea
              id="ev-payload"
              rows={4}
              required
              value={payloadText}
              onChange={(e) => setPayloadText(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono border border-[#111111]/25 bg-[#FAF7F0]"
            />
          </div>

          <button
            type="submit"
            className="w-full py-2 text-xs font-bold bg-[#FF5412] text-[#FFFFFF] border border-[#111111] hover:bg-[#D93F04] cursor-pointer"
          >
            Sign &amp; Append Event
          </button>
        </form>
      </div>
    </div>
  );
}
