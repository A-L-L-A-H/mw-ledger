/**
 * ROCK IT @ IT! — Evidence Vault Engine
 * Private content-addressed file storage with SHA-256 verification,
 * explicit opt-in retention policies (never indefinite by default),
 * and strict tenant/project download authorization.
 */
import crypto from 'node:crypto';
import type {
  EventClassification,
  EvidenceBlobAdapter,
  EvidenceObject,
  PlatformRepository,
} from '../contracts';
import { EVENT_CLASSIFICATIONS } from '../contracts';
import { sha256Hex } from '../integrity';

export class EvidenceError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const ALLOWED_RETENTION = ['none', '30d', '90d', '365d', 'legal_hold'] as const;
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB limit for inline API upload

function computeRetentionUntil(
  policy: EvidenceObject['retention_policy'],
  now: Date
): string | null {
  switch (policy) {
    case '30d':
      return new Date(now.getTime() + 30 * 86400_000).toISOString();
    case '90d':
      return new Date(now.getTime() + 90 * 86400_000).toISOString();
    case '365d':
      return new Date(now.getTime() + 365 * 86400_000).toISOString();
    case 'legal_hold':
    case 'none':
    default:
      return null;
  }
}

function sanitizeFilename(raw: string): string {
  const base = raw.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
  return base || 'evidence.bin';
}

export class EvidenceEngine {
  constructor(
    private readonly repo: PlatformRepository,
    private readonly blobAdapter: EvidenceBlobAdapter
  ) {}

  async uploadEvidence(
    workspaceId: string,
    projectId: string,
    actorId: string,
    input: {
      filename: string;
      content_type?: string;
      content_base64: string;
      retention_policy?: EvidenceObject['retention_policy'];
      classification?: EventClassification;
      description?: string;
    }
  ): Promise<EvidenceObject> {
    if (!input.filename || input.filename.trim().length === 0) {
      throw new EvidenceError(400, 'FILENAME_REQUIRED', 'Filename is required.');
    }
    if (!input.content_base64 || typeof input.content_base64 !== 'string') {
      throw new EvidenceError(400, 'CONTENT_REQUIRED', 'Base64 file content is required.');
    }

    const bytes = Buffer.from(input.content_base64, 'base64');
    if (bytes.length === 0) {
      throw new EvidenceError(400, 'EMPTY_FILE', 'Evidence file cannot be empty.');
    }
    if (bytes.length > MAX_UPLOAD_BYTES) {
      throw new EvidenceError(
        413,
        'FILE_TOO_LARGE',
        `File exceeds maximum size of ${MAX_UPLOAD_BYTES} bytes.`
      );
    }

    const policy = input.retention_policy ?? 'none';
    if (!ALLOWED_RETENTION.includes(policy)) {
      throw new EvidenceError(400, 'INVALID_RETENTION', 'Unsupported retention policy.');
    }

    const classification = input.classification ?? 'observation';
    if (!EVENT_CLASSIFICATIONS.includes(classification)) {
      throw new EvidenceError(400, 'INVALID_CLASSIFICATION', 'Unsupported evidence classification.');
    }

    const digest = sha256Hex(bytes);
    const storageKey = `evidence/${workspaceId}/${projectId}/${digest}`;
    const stored = await this.blobAdapter.putObject(storageKey, bytes);

    if (stored.sha256 !== digest) {
      throw new EvidenceError(500, 'DIGEST_MISMATCH', 'Stored blob SHA-256 verification failed.');
    }

    const now = new Date();
    const record: EvidenceObject = {
      evidence_id: `evd_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
      workspace_id: workspaceId,
      project_id: projectId,
      filename: sanitizeFilename(input.filename.trim()),
      content_type: (input.content_type || 'application/octet-stream').trim().slice(0, 100),
      size_bytes: stored.size_bytes,
      sha256: digest,
      storage_key: storageKey,
      retention_policy: policy,
      retention_until: computeRetentionUntil(policy, now),
      classification,
      description: (input.description ?? '').trim(),
      linked_event_ids: [],
      linked_entity_ids: [],
      uploaded_by: actorId,
      created_at: now.toISOString(),
    };

    this.repo.mutateState((state) => {
      state.evidence_objects.push(record);
    });

    return record;
  }

  listEvidence(workspaceId: string, projectId: string): EvidenceObject[] {
    return this.repo
      .readState()
      .evidence_objects.filter(
        (e) => e.workspace_id === workspaceId && e.project_id === projectId
      )
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  getEvidenceMeta(workspaceId: string, projectId: string, evidenceId: string): EvidenceObject {
    const item = this.repo
      .readState()
      .evidence_objects.find(
        (e) =>
          e.evidence_id === evidenceId &&
          e.workspace_id === workspaceId &&
          e.project_id === projectId
      );
    if (!item) {
      throw new EvidenceError(404, 'EVIDENCE_NOT_FOUND', 'Evidence object not found.');
    }
    return item;
  }

  async downloadEvidence(
    workspaceId: string,
    projectId: string,
    evidenceId: string
  ): Promise<{ meta: EvidenceObject; bytes: Uint8Array; sha256_verified: boolean }> {
    const meta = this.getEvidenceMeta(workspaceId, projectId, evidenceId);
    const bytes = await this.blobAdapter.getObject(meta.storage_key);
    if (!bytes) {
      throw new EvidenceError(404, 'EVIDENCE_BLOB_MISSING', 'Evidence content missing from vault.');
    }
    const verified = sha256Hex(bytes) === meta.sha256;
    return { meta, bytes, sha256_verified: verified };
  }
}
