/**
 * ROCK IT @ IT! — Raqib–Atid Cryptographic Ledger Engine
 * Append-only per-stream sequenced event recording with SHA-256 hash chaining,
 * Ed25519 signing, idempotency keys, correction chains, transactional outbox emission,
 * Merkle checkpoints, and verified segment archival.
 */
import crypto from 'node:crypto';
import type {
  AppendEventInput,
  EvidenceBlobAdapter,
  K2Adapter,
  LedgerEvent,
  OutboxJob,
  PlatformRepository,
  SealedSegmentManifest,
  StreamLockAdapter,
  StreamVerificationReport,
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
    private readonly repo: PlatformRepository,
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

      return this.repo.mutateState((state) => {
        // 1. Idempotency check within partition
        const existingIdem = state.ledger_events.find(
          (e) =>
            e.tenant_id === input.tenant_id &&
            e.project_id === input.project_id &&
            e.stream_id === input.stream_id &&
            e.idempotency_key === idempotencyKey
        );
        if (existingIdem) {
          return {
            event: existingIdem,
            idempotent_replay: true,
            outbox_jobs_enqueued: 0,
          };
        }

        // 2. Enforce unique event_id across ledger
        const eventId =
          input.event_id?.trim() || `evt_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
        if (state.ledger_events.some((e) => e.event_id === eventId)) {
          throw new LedgerError(409, 'DUPLICATE_EVENT_ID', `Event ID '${eventId}' already exists.`);
        }

        // 3. Correction verification: target event must exist in same tenant/project
        const correctsEventId = input.corrects_event_id?.trim() || null;
        if (input.classification === 'correction' && !correctsEventId) {
          throw new LedgerError(
            400,
            'CORRECTION_TARGET_REQUIRED',
            'Correction events must reference an existing corrects_event_id.'
          );
        }
        if (correctsEventId) {
          const targetExists = state.ledger_events.some(
            (e) =>
              e.event_id === correctsEventId &&
              e.tenant_id === input.tenant_id &&
              e.project_id === input.project_id
          );
          if (!targetExists) {
            throw new LedgerError(
              404,
              'CORRECTION_TARGET_NOT_FOUND',
              `Target event '${correctsEventId}' was not found in this project.`
            );
          }
        }

        // 4. Determine strict monotonic sequence number and previous_hash
        const streamEvents = state.ledger_events.filter(
          (e) =>
            e.tenant_id === input.tenant_id &&
            e.project_id === input.project_id &&
            e.stream_id === input.stream_id
        );
        let maxSeq = 0;
        let previousHash = GENESIS_PREVIOUS_HASH;
        for (const ev of streamEvents) {
          if (ev.sequence_number > maxSeq) {
            maxSeq = ev.sequence_number;
            previousHash = ev.event_hash;
          }
        }

        const now = new Date().toISOString();
        const occurredAt =
          input.occurred_at && !Number.isNaN(Date.parse(input.occurred_at))
            ? new Date(input.occurred_at).toISOString()
            : now;

        const evidenceRefs = Array.from(
          new Set((input.evidence_references ?? []).map((s) => s.trim()).filter(Boolean))
        );

        const baseEvent = {
          event_id: eventId,
          tenant_id: input.tenant_id,
          project_id: input.project_id,
          stream_id: input.stream_id,
          sequence_number: maxSeq + 1,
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

        const fullEvent: LedgerEvent = {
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

        state.ledger_events.push(fullEvent);

        // Link evidence metadata back to this event
        for (const evRef of evidenceRefs) {
          const evObj = state.evidence_objects.find(
            (o) =>
              o.evidence_id === evRef &&
              o.workspace_id === input.tenant_id &&
              o.project_id === input.project_id
          );
          if (evObj && !evObj.linked_event_ids.includes(fullEvent.event_id)) {
            evObj.linked_event_ids.push(fullEvent.event_id);
          }
        }

        // Auto-record correction relation in provenance graph
        if (correctsEventId) {
          state.provenance_relations.push({
            relation_id: `rel_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
            workspace_id: input.tenant_id,
            project_id: input.project_id,
            from_id: fullEvent.event_id,
            to_id: correctsEventId,
            relation_type: 'corrects',
            evidence_id: evidenceRefs[0] ?? null,
            event_id: fullEvent.event_id,
            is_derived: false,
            created_at: now,
          });
        }

        // 5. Transactional Outbox: enqueue asynchronous webhook delivery jobs atomically with the append
        const matchingWebhooks = state.webhooks.filter(
          (w) =>
            w.active &&
            w.workspace_id === input.tenant_id &&
            w.project_id === input.project_id &&
            (w.event_types.includes('*') || w.event_types.includes(fullEvent.event_type))
        );
        let jobsEnqueued = 0;
        for (const wh of matchingWebhooks) {
          const job: OutboxJob = {
            job_id: `job_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
            workspace_id: input.tenant_id,
            project_id: input.project_id,
            kind: 'webhook_delivery',
            idempotency_key: `wh:${wh.webhook_id}:${fullEvent.event_id}`,
            payload: {
              webhook_id: wh.webhook_id,
              target_url: wh.target_url,
              event_id: fullEvent.event_id,
              stream_id: fullEvent.stream_id,
              sequence_number: fullEvent.sequence_number,
              event_hash: fullEvent.event_hash,
              event_type: fullEvent.event_type,
              classification: fullEvent.classification,
            },
            status: 'pending',
            attempts: 0,
            max_attempts: wh.max_retries,
            last_error: null,
            created_at: now,
            updated_at: now,
          };
          state.outbox_jobs.push(job);
          jobsEnqueued += 1;
        }

        return {
          event: fullEvent,
          idempotent_replay: false,
          outbox_jobs_enqueued: jobsEnqueued,
        };
      });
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

  listStreams(tenantId: string, projectId: string): Array<{
    stream_id: string;
    event_count: number;
    latest_sequence: number;
    latest_hash: string;
    last_recorded_at: string;
    sealed_segments: number;
  }> {
    const state = this.repo.readState();
    const events = state.ledger_events.filter(
      (e) => e.tenant_id === tenantId && e.project_id === projectId
    );
    const byStream = new Map<string, LedgerEvent[]>();
    for (const ev of events) {
      const list = byStream.get(ev.stream_id) ?? [];
      list.push(ev);
      byStream.set(ev.stream_id, list);
    }

    const segments = state.sealed_segments.filter(
      (s) => s.tenant_id === tenantId && s.project_id === projectId
    );

    return Array.from(byStream.entries())
      .map(([stream_id, list]) => {
        const sorted = [...list].sort((a, b) => a.sequence_number - b.sequence_number);
        const last = sorted[sorted.length - 1];
        return {
          stream_id,
          event_count: sorted.length,
          latest_sequence: last.sequence_number,
          latest_hash: last.event_hash,
          last_recorded_at: last.recorded_at,
          sealed_segments: segments.filter((s) => s.stream_id === stream_id).length,
        };
      })
      .sort((a, b) => b.last_recorded_at.localeCompare(a.last_recorded_at));
  }

  listEvents(
    tenantId: string,
    projectId: string,
    options?: { stream_id?: string; classification?: string; limit?: number }
  ): LedgerEvent[] {
    let events = this.repo
      .readState()
      .ledger_events.filter((e) => e.tenant_id === tenantId && e.project_id === projectId);
    if (options?.stream_id) {
      events = events.filter((e) => e.stream_id === options.stream_id);
    }
    if (options?.classification) {
      events = events.filter((e) => e.classification === options.classification);
    }
    events.sort((a, b) =>
      a.stream_id === b.stream_id
        ? a.sequence_number - b.sequence_number
        : b.recorded_at.localeCompare(a.recorded_at)
    );
    if (options?.limit) {
      return events.slice(-options.limit);
    }
    return events;
  }

  verifyStream(tenantId: string, projectId: string, streamId: string): StreamVerificationReport {
    const events = this.listEvents(tenantId, projectId, { stream_id: streamId });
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
      const state = this.repo.readState();
      const events = state.ledger_events
        .filter(
          (e) =>
            e.tenant_id === tenantId &&
            e.project_id === projectId &&
            e.stream_id === streamId
        )
        .sort((a, b) => a.sequence_number - b.sequence_number);

      if (events.length === 0) {
        throw new LedgerError(400, 'EMPTY_STREAM', `Stream '${streamId}' has no events to seal.`);
      }

      const prevSegments = state.sealed_segments.filter(
        (s) => s.tenant_id === tenantId && s.project_id === projectId && s.stream_id === streamId
      );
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

      manifest.verified_archive = true;
      this.repo.mutateState((s) => {
        s.sealed_segments.push(manifest);
      });

      return manifest;
    });
  }

  listSegments(tenantId: string, projectId: string, streamId?: string): SealedSegmentManifest[] {
    return this.repo
      .readState()
      .sealed_segments.filter(
        (s) =>
          s.tenant_id === tenantId &&
          s.project_id === projectId &&
          (!streamId || s.stream_id === streamId)
      )
      .sort((a, b) => b.sealed_at.localeCompare(a.sealed_at));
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
    const manifest = this.repo
      .readState()
      .sealed_segments.find(
        (s) => s.segment_id === segmentId && s.tenant_id === tenantId && s.project_id === projectId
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
