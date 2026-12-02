/**
 * ROCK IT @ IT! — Raqib–Atid Cryptographic Ledger Engine
 * Append-only per-stream sequenced event recording with SHA-256 hash chaining,
 * Ed25519 signing, idempotency keys, correction chains, transactional outbox emission,
 * Merkle checkpoints, and verified segment archival.
 */
import crypto from 'node:crypto';
import type {
  AppendEventInput,
  EventClassification,
  EvidenceBlobAdapter,
  K2Adapter,
  LedgerReadQuery,
  LedgerStreamSummary,
  LedgerEvent,
  OutboxJob,
  PlatformRepositories,
  ProvenanceRelation,
  SealedSegmentManifest,
  StreamLockAdapter,
  StreamVerificationReport,
  VerifiedSealedSegmentManifest,
} from '../contracts';
import { EVENT_CLASSIFICATIONS } from '../contracts';
import {
  computeEventHash,
  computeMerkleRoot,
  Ed25519KeyRing,
  GENESIS_PREVIOUS_HASH,
  segmentManifestSigningPayload,
  sha256Hex,
  verifySealedSegmentArchive,
  verifyStreamIntegrity,
} from '../integrity';

export class LedgerError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const STREAM_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{1,63}$/;

export interface LedgerAppendResult {
  event: LedgerEvent;
  idempotent_replay: boolean;
  outbox_jobs_enqueued: number;
  k2_mirrored: boolean;
}

export class LedgerEngine {
  constructor(
    private readonly repo: PlatformRepositories,
    private readonly streamLock: StreamLockAdapter,
    private readonly keyRing: Ed25519KeyRing,
    private readonly blobAdapter: EvidenceBlobAdapter,
    private readonly k2Adapter: K2Adapter,
    private readonly onEventAppended?: (event: LedgerEvent) => void
  ) {}

  getKeyRing(): Ed25519KeyRing {
    return this.keyRing;
  }

  getPublicKeyMap(): Record<string, string> {
    const map: Record<string, string> = {};
    for (const k of this.keyRing.listPublicKeys()) {
      map[k.key_id] = k.public_key_pem;
    }
    return map;
  }

  /**
   * Append an immutable event to a stream.
   * Serialized per (tenant_id, project_id, stream_id) partition via StreamLockAdapter
   * (backed by Durable Object single-threaded SQLite in Cloudflare Workers).
   */
  async appendEvent(input: AppendEventInput): Promise<LedgerAppendResult> {
    if (!STREAM_ID_RE.test(input.stream_id)) {
      throw new LedgerError(
        400,
        'INVALID_STREAM_ID',
        'stream_id must be 2–64 alphanumeric/._:- characters.'
      );
    }
    if (!input.event_type || input.event_type.trim().length < 2) {
      throw new LedgerError(400, 'INVALID_EVENT_TYPE', 'event_type is required.');
    }
    if (!EVENT_CLASSIFICATIONS.includes(input.classification)) {
      throw new LedgerError(
        400,
        'INVALID_CLASSIFICATION',
        `classification must be one of: ${EVENT_CLASSIFICATIONS.join(', ')}.`
      );
    }
    if (!input.payload || typeof input.payload !== 'object' || Array.isArray(input.payload)) {
      throw new LedgerError(400, 'INVALID_PAYLOAD', 'Event payload must be a JSON object.');
    }

    const partitionKey = `${input.tenant_id}:${input.project_id}:${input.stream_id}`;

    const result = await this.streamLock.withStreamLock(partitionKey, async () => {
      const idempotencyKey =
        input.idempotency_key?.trim() ||
        `idem_${crypto.randomUUID().replace(/-/g, '')}`;
      const scope = { workspace_id: input.tenant_id, project_id: input.project_id };
      const existingIdempotentEvent = await this.repo.ledger.getEventByIdempotencyKey(
        scope,
        input.stream_id,
        idempotencyKey
      );
      if (existingIdempotentEvent) {
        return {
          event: existingIdempotentEvent,
          idempotent_replay: true,
          outbox_jobs_enqueued: 0,
        };
      }

      const eventId =
        input.event_id?.trim() || `evt_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
      if (await this.repo.ledger.getEvent(scope, eventId)) {
        throw new LedgerError(409, 'DUPLICATE_EVENT_ID', `Event ID '${eventId}' already exists.`);
      }

      const correctsEventId = input.corrects_event_id?.trim() || null;
      if (input.classification === 'correction' && !correctsEventId) {
        throw new LedgerError(
          400,
          'CORRECTION_TARGET_REQUIRED',
          'Correction events must reference an existing corrects_event_id.'
        );
      }
      if (correctsEventId && !(await this.repo.ledger.getEvent(scope, correctsEventId))) {
        throw new LedgerError(
          404,
          'CORRECTION_TARGET_NOT_FOUND',
          `Target event '${correctsEventId}' was not found in this project.`
        );
      }

      const [streamEvents, webhooks] = await Promise.all([
        this.repo.ledger.listEvents(scope, { stream_id: input.stream_id, limit: 1 }),
        this.repo.automation.listWebhooks(scope),
      ]);
      const latestEvent = streamEvents[streamEvents.length - 1];
      const sequenceNumber = (latestEvent?.sequence_number ?? 0) + 1;
      const previousHash = latestEvent?.event_hash ?? GENESIS_PREVIOUS_HASH;
      const now = new Date().toISOString();
      const occurredAt =
        input.occurred_at && !Number.isNaN(Date.parse(input.occurred_at))
          ? new Date(input.occurred_at).toISOString()
          : now;
      const evidenceRefs = Array.from(
        new Set((input.evidence_references ?? []).map((reference) => reference.trim()).filter(Boolean))
      );
      const baseEvent = {
        event_id: eventId,
        tenant_id: input.tenant_id,
        project_id: input.project_id,
        stream_id: input.stream_id,
        sequence_number: sequenceNumber,
        event_type: input.event_type.trim(),
        actor_id: input.actor_id,
        source: input.source.trim() || 'platform-api',
        occurred_at: occurredAt,
        recorded_at: now,
        classification: input.classification,
        schema_version: input.schema_version?.trim() || '1.0.0',
        idempotency_key: idempotencyKey,
        payload: structuredClone(input.payload),
        evidence_references: evidenceRefs,
        previous_hash: previousHash,
        corrects_event_id: correctsEventId,
      };
      const eventHash = computeEventHash(baseEvent);
      const { signature, key_id } = this.keyRing.signMessage(eventHash);
      const event: LedgerEvent = {
        ...baseEvent,
        event_hash: eventHash,
        signature,
        key_id,
        attestation_type: input.actor_signature
          ? 'actor_signature'
          : input.application_signature
            ? 'application_signature'
            : 'platform_receipt_attestation',
        actor_signature: input.actor_signature,
        application_signature: input.application_signature,
      };

      const correctionRelation: ProvenanceRelation | null = correctsEventId
        ? {
            relation_id: `rel_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
            workspace_id: input.tenant_id,
            project_id: input.project_id,
            from_id: event.event_id,
            to_id: correctsEventId,
            relation_type: 'corrects',
            evidence_id: evidenceRefs[0] ?? null,
            event_id: event.event_id,
            is_derived: false,
            created_at: now,
          }
        : null;
      const outboxJobs: OutboxJob[] = webhooks
        .filter(
          (webhook) =>
            webhook.active &&
            (webhook.event_types.includes('*') || webhook.event_types.includes(event.event_type))
        )
        .map((webhook) => ({
          job_id: `job_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
          workspace_id: input.tenant_id,
          project_id: input.project_id,
          kind: 'webhook_delivery',
          idempotency_key: `wh:${webhook.webhook_id}:${event.event_id}`,
          payload: {
            webhook_id: webhook.webhook_id,
            target_url: webhook.target_url,
            event_id: event.event_id,
            stream_id: event.stream_id,
            sequence_number: event.sequence_number,
            event_hash: event.event_hash,
            event_type: event.event_type,
            classification: event.classification,
          },
          status: 'pending',
          attempts: 0,
          max_attempts: webhook.max_retries,
          last_error: null,
          created_at: now,
          updated_at: now,
        }));

      await this.repo.transactions.appendLedgerProjection({
        event,
        linked_evidence_ids: evidenceRefs,
        correction_relation: correctionRelation,
        outbox_jobs: outboxJobs,
      });
      return {
        event,
        idempotent_replay: false,
        outbox_jobs_enqueued: outboxJobs.length,
      };
    });

    // Optional non-authoritative K2 mirror (never blocks or replaces primary ledger)
    let k2Mirrored = false;
    if (!result.idempotent_replay && this.k2Adapter.enabled) {
      try {
        const res = await this.k2Adapter.mirrorEvent(result.event);
        k2Mirrored = res.mirrored;
      } catch {
        k2Mirrored = false;
      }
    }

    if (!result.idempotent_replay && this.onEventAppended) {
      this.onEventAppended(result.event);
    }

    return {
      ...result,
      k2_mirrored: k2Mirrored,
    };
  }

  /**
   * Append-only guard: explicitly refuses mutation or deletion of recorded events.
   */
  refuseEventMutation(eventId: string, operation: 'update' | 'delete'): never {
    throw new LedgerError(
      405,
      'LEDGER_APPEND_ONLY',
      `Cannot ${operation} recorded event '${eventId}'. Append a new event with classification 'correction' referencing corrects_event_id instead.`
    );
  }

  async listStreams(tenantId: string, projectId: string): Promise<LedgerStreamSummary[]> {
    return this.repo.ledger.listStreams({ workspace_id: tenantId, project_id: projectId });
  }

  async listEvents(
    tenantId: string,
    projectId: string,
    options?: { stream_id?: string; classification?: string; limit?: number }
  ): Promise<LedgerEvent[]> {
    const query: LedgerReadQuery = {};
    if (options?.stream_id) query.stream_id = options.stream_id;
    if (options?.classification) {
      const classification = EVENT_CLASSIFICATIONS.find((value) => value === options.classification);
      if (!classification) {
        throw new LedgerError(400, 'INVALID_CLASSIFICATION', 'Unsupported event classification filter.');
      }
      query.classification = classification;
    }
    if (options?.limit) query.limit = options.limit;
    return this.repo.ledger.listEvents(
      { workspace_id: tenantId, project_id: projectId },
      query
    );
  }

  async verifyStream(
    tenantId: string,
    projectId: string,
    streamId: string
  ): Promise<StreamVerificationReport> {
    const events = await this.listEvents(tenantId, projectId, { stream_id: streamId });
    return verifyStreamIntegrity(events, this.getPublicKeyMap(), {
      tenant_id: tenantId,
      project_id: projectId,
      stream_id: streamId,
    });
  }

  /**
   * Seal a ledger segment into R2 / EvidenceBlobAdapter with a Merkle checkpoint,
   * verify the written archive independently BEFORE recording it as verified/sealed.
   */
  async sealSegment(
    tenantId: string,
    projectId: string,
    streamId: string
  ): Promise<SealedSegmentManifest> {
    const partitionKey = `${tenantId}:${projectId}:${streamId}`;
    return this.streamLock.withStreamLock(partitionKey, async () => {
      const scope = { workspace_id: tenantId, project_id: projectId };
      const [events, prevSegments] = await Promise.all([
        this.repo.ledger.listEvents(scope, { stream_id: streamId }),
        this.repo.ledger.listSegments(scope, streamId),
      ]);

      if (events.length === 0) {
        throw new LedgerError(400, 'EMPTY_STREAM', `Stream '${streamId}' has no events to seal.`);
      }

      const lastSealedSeq = prevSegments.reduce((max, s) => Math.max(max, s.end_sequence), 0);
      const unsealedEvents = events.filter((e) => e.sequence_number > lastSealedSeq);

      if (unsealedEvents.length === 0) {
        throw new LedgerError(
          409,
          'NOTHING_TO_SEAL',
          `All events up to sequence ${lastSealedSeq} in '${streamId}' are already sealed.`
        );
      }

      const merkleRoot = computeMerkleRoot(unsealedEvents.map((e) => e.event_hash));
      if (!merkleRoot) {
        throw new LedgerError(500, 'MERKLE_FAILED', 'Unable to compute Merkle root.');
      }

      const segmentId = `seg_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
      const archiveKey = `segments/${tenantId}/${projectId}/${streamId}/${segmentId}.json`;
      const bundleBytes = Buffer.from(
        JSON.stringify(
          {
            format: 'rockit-sealed-segment/v1',
            segment_id: segmentId,
            tenant_id: tenantId,
            project_id: projectId,
            stream_id: streamId,
            events: unsealedEvents,
          },
          null,
          2
        ),
        'utf8'
      );

      // Write archive first
      const { sha256: archiveSha } = await this.blobAdapter.putObject(archiveKey, bundleBytes);

      const sealedAt = new Date().toISOString();
      const manifestWithoutSig: Omit<SealedSegmentManifest, 'signature' | 'verified_archive'> = {
        segment_id: segmentId,
        tenant_id: tenantId,
        project_id: projectId,
        stream_id: streamId,
        start_sequence: unsealedEvents[0].sequence_number,
        end_sequence: unsealedEvents[unsealedEvents.length - 1].sequence_number,
        event_count: unsealedEvents.length,
        first_event_hash: unsealedEvents[0].event_hash,
        last_event_hash: unsealedEvents[unsealedEvents.length - 1].event_hash,
        merkle_root: merkleRoot,
        archive_key: archiveKey,
        archive_sha256: archiveSha,
        sealed_at: sealedAt,
        attestation_type: 'segment_integrity_proof',
        key_id: this.keyRing.getActiveKeyId(),
      };

      const signingPayload = segmentManifestSigningPayload(manifestWithoutSig);
      const { signature, key_id } = this.keyRing.signMessage(signingPayload);
      const manifest: SealedSegmentManifest = {
        ...manifestWithoutSig,
        key_id,
        signature,
        verified_archive: false,
      };

      // Mandatory read-back verification before marking archived replacement verified
      const readBack = await this.blobAdapter.getObject(archiveKey);
      const check = verifySealedSegmentArchive(manifest, readBack, this.getPublicKeyMap());
      if (!check.valid || !readBack || sha256Hex(readBack) !== archiveSha) {
        throw new LedgerError(
          500,
          'ARCHIVE_VERIFICATION_FAILED',
          `Archive read-back verification failed: ${check.issues.map((i) => i.message).join('; ')}`
        );
      }

      const verifiedManifest: VerifiedSealedSegmentManifest = {
        ...manifest,
        verified_archive: true,
      };
      await this.repo.transactions.saveVerifiedSegment(verifiedManifest);
      return verifiedManifest;
    });
  }

  async listSegments(
    tenantId: string,
    projectId: string,
    streamId?: string
  ): Promise<SealedSegmentManifest[]> {
    return this.repo.ledger.listSegments(
      { workspace_id: tenantId, project_id: projectId },
      streamId
    );
  }

  async verifySegment(
    tenantId: string,
    projectId: string,
    segmentId: string
  ): Promise<{
    manifest: SealedSegmentManifest;
    valid: boolean;
    events_verified: number;
    issues: ReturnType<typeof verifySealedSegmentArchive>['issues'];
  }> {
    const manifest = await this.repo.ledger.getSegment(
      { workspace_id: tenantId, project_id: projectId },
      segmentId
    );
    if (!manifest) {
      throw new LedgerError(404, 'SEGMENT_NOT_FOUND', `Sealed segment '${segmentId}' not found.`);
    }
    const bytes = await this.blobAdapter.getObject(manifest.archive_key);
    const result = verifySealedSegmentArchive(manifest, bytes, this.getPublicKeyMap());
    return {
      manifest,
      valid: result.valid,
      events_verified: result.events_verified,
      issues: result.issues,
    };
  }
}
