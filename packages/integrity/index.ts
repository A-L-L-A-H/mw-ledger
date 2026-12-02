/**
 * ROCK IT @ IT! — Integrity Engine
 * Canonical serialization, SHA-256 hashing, Ed25519 signing/verification,
 * Merkle tree checkpoints, and independent stream/segment verification.
 */
import crypto from 'node:crypto';
import type {
  LedgerEvent,
  SealedSegmentManifest,
  SigningKeyPublicInfo,
  StreamVerificationReport,
  VerificationIssue,
} from '../contracts';

export const GENESIS_PREVIOUS_HASH = '0'.repeat(64);

/**
 * Deterministic canonical JSON serialization with recursively sorted object keys.
 */
export function canonicalSerialize(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map((item) => canonicalSerialize(item)).join(',') + ']';
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return (
    '{' +
    keys.map((k) => `${JSON.stringify(k)}:${canonicalSerialize(obj[k])}`).join(',') +
    '}'
  );
}

export function sha256Hex(input: string | Uint8Array): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export interface CanonicalEventMaterial {
  event_id: string;
  tenant_id: string;
  project_id: string;
  stream_id: string;
  sequence_number: number;
  event_type: string;
  actor_id: string;
  source: string;
  occurred_at: string;
  recorded_at: string;
  classification: string;
  schema_version: string;
  idempotency_key: string;
  payload: Record<string, unknown>;
  evidence_references: string[];
  previous_hash: string;
  corrects_event_id: string | null;
}

export function extractEventHashMaterial(
  ev: Pick<
    LedgerEvent,
    | 'event_id'
    | 'tenant_id'
    | 'project_id'
    | 'stream_id'
    | 'sequence_number'
    | 'event_type'
    | 'actor_id'
    | 'source'
    | 'occurred_at'
    | 'recorded_at'
    | 'classification'
    | 'schema_version'
    | 'idempotency_key'
    | 'payload'
    | 'evidence_references'
    | 'previous_hash'
    | 'corrects_event_id'
  >
): CanonicalEventMaterial {
  return {
    event_id: ev.event_id,
    tenant_id: ev.tenant_id,
    project_id: ev.project_id,
    stream_id: ev.stream_id,
    sequence_number: ev.sequence_number,
    event_type: ev.event_type,
    actor_id: ev.actor_id,
    source: ev.source,
    occurred_at: ev.occurred_at,
    recorded_at: ev.recorded_at,
    classification: ev.classification,
    schema_version: ev.schema_version,
    idempotency_key: ev.idempotency_key,
    payload: ev.payload,
    evidence_references: [...ev.evidence_references],
    previous_hash: ev.previous_hash,
    corrects_event_id: ev.corrects_event_id ?? null,
  };
}

export function computeEventHash(
  ev: Parameters<typeof extractEventHashMaterial>[0]
): string {
  const canonical = canonicalSerialize(extractEventHashMaterial(ev));
  return sha256Hex(canonical);
}

export interface SigningKeyEntry {
  key_id: string;
  privateKey: crypto.KeyObject;
  publicKey: crypto.KeyObject;
  publicKeyPem: string;
  created_at: string;
  active: boolean;
}

/**
 * Versioned Ed25519 KeyRing supporting key rotation while preserving verification of older signatures.
 */
export class Ed25519KeyRing {
  private keys = new Map<string, SigningKeyEntry>();
  private activeKeyId: string;

  constructor(initialPrivateKeyPem?: string, initialKeyId = 'rkit-ed25519-v1') {
    if (initialPrivateKeyPem && initialPrivateKeyPem.includes('BEGIN PRIVATE KEY')) {
      const privateKey = crypto.createPrivateKey(initialPrivateKeyPem);
      const publicKey = crypto.createPublicKey(privateKey);
      const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
      this.keys.set(initialKeyId, {
        key_id: initialKeyId,
        privateKey,
        publicKey,
        publicKeyPem,
        created_at: new Date().toISOString(),
        active: true,
      });
      this.activeKeyId = initialKeyId;
    } else {
      const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
      const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
      this.keys.set(initialKeyId, {
        key_id: initialKeyId,
        privateKey,
        publicKey,
        publicKeyPem,
        created_at: new Date().toISOString(),
        active: true,
      });
      this.activeKeyId = initialKeyId;
    }
  }

  getActiveKeyId(): string {
    return this.activeKeyId;
  }

  listPublicKeys(): SigningKeyPublicInfo[] {
    return Array.from(this.keys.values()).map((k) => ({
      key_id: k.key_id,
      algorithm: 'Ed25519',
      public_key_pem: k.publicKeyPem,
      created_at: k.created_at,
      active: k.key_id === this.activeKeyId,
    }));
  }

  getPublicKeyPem(keyId: string): string | null {
    return this.keys.get(keyId)?.publicKeyPem ?? null;
  }

  rotateKey(newKeyId?: string): SigningKeyPublicInfo {
    const prev = this.keys.get(this.activeKeyId);
    if (prev) prev.active = false;
    const keyId = newKeyId || `rkit-ed25519-v${this.keys.size + 1}`;
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const entry: SigningKeyEntry = {
      key_id: keyId,
      privateKey,
      publicKey,
      publicKeyPem,
      created_at: new Date().toISOString(),
      active: true,
    };
    this.keys.set(keyId, entry);
    this.activeKeyId = keyId;
    return {
      key_id: entry.key_id,
      algorithm: 'Ed25519',
      public_key_pem: entry.publicKeyPem,
      created_at: entry.created_at,
      active: true,
    };
  }

  signMessage(message: string): { signature: string; key_id: string } {
    const entry = this.keys.get(this.activeKeyId);
    if (!entry) {
      throw new Error(`Active signing key ${this.activeKeyId} is unavailable`);
    }
    const sig = crypto.sign(null, Buffer.from(message, 'utf8'), entry.privateKey);
    return {
      signature: sig.toString('base64'),
      key_id: entry.key_id,
    };
  }

  verifyMessage(message: string, signatureBase64: string, keyId: string): boolean {
    const entry = this.keys.get(keyId);
    if (!entry) return false;
    try {
      return crypto.verify(
        null,
        Buffer.from(message, 'utf8'),
        entry.publicKey,
        Buffer.from(signatureBase64, 'base64')
      );
    } catch {
      return false;
    }
  }
}

export function verifyWithPublicKeyPem(
  message: string,
  signatureBase64: string,
  publicKeyPem: string
): boolean {
  try {
    const pub = crypto.createPublicKey(publicKeyPem);
    return crypto.verify(
      null,
      Buffer.from(message, 'utf8'),
      pub,
      Buffer.from(signatureBase64, 'base64')
    );
  } catch {
    return false;
  }
}

/**
 * Deterministic binary SHA-256 Merkle tree for sealed ledger checkpoints.
 */
export interface MerkleProofStep {
  sibling: string;
  position: 'left' | 'right';
}

export function computeMerkleRoot(leafHashes: string[]): string | null {
  if (leafHashes.length === 0) return null;
  let level = leafHashes.map((h) => sha256Hex(`leaf:${h}`));
  while (level.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = i + 1 < level.length ? level[i + 1] : left;
      next.push(sha256Hex(`node:${left}:${right}`));
    }
    level = next;
  }
  return level[0];
}

export function buildMerkleProof(leafHashes: string[], targetIndex: number): MerkleProofStep[] {
  if (targetIndex < 0 || targetIndex >= leafHashes.length) {
    throw new Error('Target index out of Merkle range');
  }
  let level = leafHashes.map((h) => sha256Hex(`leaf:${h}`));
  let idx = targetIndex;
  const proof: MerkleProofStep[] = [];
  while (level.length > 1) {
    const isRight = idx % 2 === 1;
    const siblingIdx = isRight ? idx - 1 : idx + 1;
    const sibling = siblingIdx < level.length ? level[siblingIdx] : level[idx];
    proof.push({
      sibling,
      position: isRight ? 'left' : 'right',
    });
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = i + 1 < level.length ? level[i + 1] : left;
      next.push(sha256Hex(`node:${left}:${right}`));
    }
    level = next;
    idx = Math.floor(idx / 2);
  }
  return proof;
}

export function verifyMerkleProof(
  leafHash: string,
  proof: MerkleProofStep[],
  expectedRoot: string
): boolean {
  let computed = sha256Hex(`leaf:${leafHash}`);
  for (const step of proof) {
    if (step.position === 'left') {
      computed = sha256Hex(`node:${step.sibling}:${computed}`);
    } else {
      computed = sha256Hex(`node:${computed}:${step.sibling}`);
    }
  }
  return computed === expectedRoot;
}

/**
 * Compute canonical signing payload for a sealed segment manifest.
 */
export function segmentManifestSigningPayload(
  manifest: Omit<SealedSegmentManifest, 'signature' | 'verified_archive'>
): string {
  return canonicalSerialize({
    segment_id: manifest.segment_id,
    tenant_id: manifest.tenant_id,
    project_id: manifest.project_id,
    stream_id: manifest.stream_id,
    start_sequence: manifest.start_sequence,
    end_sequence: manifest.end_sequence,
    event_count: manifest.event_count,
    first_event_hash: manifest.first_event_hash,
    last_event_hash: manifest.last_event_hash,
    merkle_root: manifest.merkle_root,
    archive_key: manifest.archive_key,
    archive_sha256: manifest.archive_sha256,
    sealed_at: manifest.sealed_at,
    attestation_type: manifest.attestation_type,
    key_id: manifest.key_id,
  });
}

/**
 * Independent verification of an ordered event stream.
 * Checks sequence continuity, SHA-256 hash links, canonical content hash, and Ed25519 signatures.
 */
export function verifyStreamIntegrity(
  events: LedgerEvent[],
  publicKeysById: Record<string, string>,
  context: { tenant_id: string; project_id: string; stream_id: string }
): StreamVerificationReport {
  const issues: VerificationIssue[] = [];
  const sorted = [...events].sort((a, b) => a.sequence_number - b.sequence_number);

  let expectedSeq = 1;
  let expectedPrevHash = GENESIS_PREVIOUS_HASH;
  const seenSeq = new Set<number>();

  let sequenceContinuous = true;
  let hashChainValid = true;
  let signaturesValid = true;

  for (const ev of sorted) {
    if (seenSeq.has(ev.sequence_number)) {
      sequenceContinuous = false;
      issues.push({
        code: 'SEQUENCE_DUPLICATE',
        sequence_number: ev.sequence_number,
        event_id: ev.event_id,
        message: `Duplicate sequence number ${ev.sequence_number} detected.`,
      });
    }
    seenSeq.add(ev.sequence_number);

    if (ev.sequence_number !== expectedSeq) {
      sequenceContinuous = false;
      issues.push({
        code: 'SEQUENCE_GAP',
        sequence_number: ev.sequence_number,
        event_id: ev.event_id,
        message: `Expected sequence ${expectedSeq}, found ${ev.sequence_number}.`,
      });
    }

    if (ev.previous_hash !== expectedPrevHash) {
      hashChainValid = false;
      issues.push({
        code: 'PREVIOUS_HASH_MISMATCH',
        sequence_number: ev.sequence_number,
        event_id: ev.event_id,
        message: `Event ${ev.event_id} previous_hash does not match prior event_hash.`,
      });
    }

    const recomputedHash = computeEventHash(ev);
    if (recomputedHash !== ev.event_hash) {
      hashChainValid = false;
      issues.push({
        code: 'EVENT_HASH_MISMATCH',
        sequence_number: ev.sequence_number,
        event_id: ev.event_id,
        message: `Event ${ev.event_id} hash mismatch — payload or metadata was altered after recording.`,
      });
    }

    const pubPem = publicKeysById[ev.key_id];
    if (!pubPem) {
      signaturesValid = false;
      issues.push({
        code: 'KEY_NOT_FOUND',
        sequence_number: ev.sequence_number,
        event_id: ev.event_id,
        message: `Signing key ${ev.key_id} not found in public key registry.`,
      });
    } else if (!verifyWithPublicKeyPem(ev.event_hash, ev.signature, pubPem)) {
      signaturesValid = false;
      issues.push({
        code: 'SIGNATURE_INVALID',
        sequence_number: ev.sequence_number,
        event_id: ev.event_id,
        message: `Ed25519 signature verification failed for event ${ev.event_id} using key ${ev.key_id}.`,
      });
    }

    expectedSeq = ev.sequence_number + 1;
    expectedPrevHash = ev.event_hash;
  }

  const merkleRoot = computeMerkleRoot(sorted.map((e) => e.event_hash));

  return {
    tenant_id: context.tenant_id,
    project_id: context.project_id,
    stream_id: context.stream_id,
    checked_at: new Date().toISOString(),
    event_count: sorted.length,
    valid: issues.length === 0,
    sequence_continuous: sequenceContinuous,
    hash_chain_valid: hashChainValid,
    signatures_valid: signaturesValid,
    merkle_root: merkleRoot,
    issues,
    note:
      'Integrity verification confirms cryptographic sequence, hash-chain continuity, and key attestation. It does not establish factual truth of external claims.',
  };
}

/**
 * Independently verify a sealed archive segment bundle against its signed manifest.
 */
export function verifySealedSegmentArchive(
  manifest: SealedSegmentManifest,
  archiveBytes: Uint8Array | null,
  publicKeysById: Record<string, string>
): { valid: boolean; issues: VerificationIssue[]; events_verified: number } {
  const issues: VerificationIssue[] = [];

  if (!archiveBytes) {
    issues.push({
      code: 'ARCHIVE_MISSING',
      message: `Archived segment blob ${manifest.archive_key} is missing from storage.`,
    });
    return { valid: false, issues, events_verified: 0 };
  }

  const actualSha = sha256Hex(archiveBytes);
  if (actualSha !== manifest.archive_sha256) {
    issues.push({
      code: 'ARCHIVE_DIGEST_MISMATCH',
      message: `Archive SHA-256 mismatch: expected ${manifest.archive_sha256}, got ${actualSha}.`,
    });
  }

  const pubPem = publicKeysById[manifest.key_id];
  const manifestPayload = segmentManifestSigningPayload({
    segment_id: manifest.segment_id,
    tenant_id: manifest.tenant_id,
    project_id: manifest.project_id,
    stream_id: manifest.stream_id,
    start_sequence: manifest.start_sequence,
    end_sequence: manifest.end_sequence,
    event_count: manifest.event_count,
    first_event_hash: manifest.first_event_hash,
    last_event_hash: manifest.last_event_hash,
    merkle_root: manifest.merkle_root,
    archive_key: manifest.archive_key,
    archive_sha256: manifest.archive_sha256,
    sealed_at: manifest.sealed_at,
    attestation_type: manifest.attestation_type,
    key_id: manifest.key_id,
  });

  if (!pubPem || !verifyWithPublicKeyPem(manifestPayload, manifest.signature, pubPem)) {
    issues.push({
      code: 'MANIFEST_SIGNATURE_INVALID',
      message: `Sealed segment manifest signature failed verification for key ${manifest.key_id}.`,
    });
  }

  let parsedEvents: LedgerEvent[] = [];
  try {
    const parsed = JSON.parse(Buffer.from(archiveBytes).toString('utf8')) as {
      events: LedgerEvent[];
    };
    parsedEvents = parsed.events ?? [];
  } catch {
    issues.push({
      code: 'ARCHIVE_DIGEST_MISMATCH',
      message: 'Archived segment payload is not valid JSON.',
    });
    return { valid: false, issues, events_verified: 0 };
  }

  const recomputedMerkle = computeMerkleRoot(parsedEvents.map((e) => e.event_hash));
  if (recomputedMerkle !== manifest.merkle_root) {
    issues.push({
      code: 'MERKLE_ROOT_MISMATCH',
      message: `Merkle root mismatch: expected ${manifest.merkle_root}, computed ${recomputedMerkle}.`,
    });
  }

  // Verify every event inside the segment
  for (let i = 0; i < parsedEvents.length; i++) {
    const ev = parsedEvents[i];
    if (computeEventHash(ev) !== ev.event_hash) {
      issues.push({
        code: 'EVENT_HASH_MISMATCH',
        sequence_number: ev.sequence_number,
        event_id: ev.event_id,
        message: `Archived event ${ev.event_id} failed SHA-256 hash verification.`,
      });
    }
    if (i > 0 && ev.previous_hash !== parsedEvents[i - 1].event_hash) {
      issues.push({
        code: 'PREVIOUS_HASH_MISMATCH',
        sequence_number: ev.sequence_number,
        event_id: ev.event_id,
        message: `Archived event ${ev.event_id} broke chain link inside segment.`,
      });
    }
    const evPub = publicKeysById[ev.key_id];
    if (!evPub || !verifyWithPublicKeyPem(ev.event_hash, ev.signature, evPub)) {
      issues.push({
        code: 'SIGNATURE_INVALID',
        sequence_number: ev.sequence_number,
        event_id: ev.event_id,
        message: `Archived event ${ev.event_id} failed signature check.`,
      });
    }
  }

  return {
    valid: issues.length === 0,
    issues,
    events_verified: parsedEvents.length,
  };
}
