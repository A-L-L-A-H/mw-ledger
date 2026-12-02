/**
 * ROCK IT @ IT! — Cloudflare Infrastructure Adapters
 * Implements:
 * 1. LedgerStreamDO (SQLite-backed Durable Object for ordered per-stream writes & transactional outbox)
 * 2. R2EvidenceBlobAdapter (R2 bucket adapter for Evidence Vault & sealed ledger segments)
 * 3. CloudflareK2Adapter (Optional K2 public beta mirror, never source of truth)
 */
import type {
  AnalyticsEngineDataset,
  D1Database,
  DurableObjectNamespace,
  DurableObjectState,
  KVNamespace,
  Queue,
  R2Bucket,
  SqlStorage,
} from '@cloudflare/workers-types';
import type { EvidenceBlobAdapter, K2Adapter, LedgerEvent } from '../../contracts';

export interface CloudflareBindings {
  DB: D1Database;
  EVIDENCE_VAULT: R2Bucket;
  LEDGER_STREAM: DurableObjectNamespace;
  LEDGER_OUTBOX: Queue;
  CONFIG_KV: KVNamespace;
  METRICS?: AnalyticsEngineDataset;
  ROCKIT_SESSION_SECRET?: string;
  ROCKIT_SIGNING_PRIVATE_KEY_PEM?: string;
  ROCKIT_SIGNING_KEY_ID?: string;
  BUILD_COMMIT?: string;
  K2_ENABLED?: string;
  K2_ENDPOINT?: string;
  K2_API_TOKEN?: string;
}

async function webCryptoSha256Hex(data: Uint8Array): Promise<string> {
  const buf = new Uint8Array(data).buffer;
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export class R2EvidenceBlobAdapter implements EvidenceBlobAdapter {
  constructor(private readonly bucket: R2Bucket) {}

  async putObject(key: string, data: Uint8Array): Promise<{ sha256: string; size_bytes: number }> {
    const sha256 = await webCryptoSha256Hex(data);
    await this.bucket.put(key, data, {
      customMetadata: { sha256 },
    });
    return { sha256, size_bytes: data.byteLength };
  }

  async getObject(key: string): Promise<Uint8Array | null> {
    const obj = await this.bucket.get(key);
    if (!obj) return null;
    const arr = await obj.arrayBuffer();
    return new Uint8Array(arr);
  }

  async headObject(key: string): Promise<{ exists: boolean; size_bytes?: number }> {
    const head = await this.bucket.head(key);
    if (!head) return { exists: false };
    return { exists: true, size_bytes: head.size };
  }

  async deleteObject(key: string): Promise<void> {
    await this.bucket.delete(key);
  }
}

export class CloudflareK2Adapter implements K2Adapter {
  public readonly enabled: boolean;
  public readonly statusNote: string;

  constructor(private readonly env: Pick<CloudflareBindings, 'K2_ENABLED' | 'K2_ENDPOINT' | 'K2_API_TOKEN'>) {
    this.enabled = env.K2_ENABLED === 'true' && Boolean(env.K2_ENDPOINT);
    this.statusNote = this.enabled
      ? 'Optional K2 public beta mirror active (non-authoritative).'
      : 'K2 adapter disabled; primary ledger persists solely on Durable Objects SQLite, D1, and R2.';
  }

  async mirrorEvent(event: LedgerEvent): Promise<{ mirrored: boolean; reason?: string }> {
    if (!this.enabled || !this.env.K2_ENDPOINT) {
      return { mirrored: false, reason: 'K2 disabled' };
    }
    try {
      const res = await fetch(this.env.K2_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(this.env.K2_API_TOKEN ? { Authorization: `Bearer ${this.env.K2_API_TOKEN}` } : {}),
        },
        body: JSON.stringify({
          event_id: event.event_id,
          stream_id: event.stream_id,
          sequence_number: event.sequence_number,
          event_hash: event.event_hash,
          recorded_at: event.recorded_at,
        }),
      });
      return { mirrored: res.ok, reason: res.ok ? 'mirrored' : `HTTP ${res.status}` };
    } catch {
      return { mirrored: false, reason: 'K2 endpoint unreachable; primary ledger unaffected' };
    }
  }
}

/**
 * SQLite-backed Durable Object for single-writer serialized Raqib–Atid ledger sequencing.
 * Enforces unique event_id, idempotency_key deduplication, monotonic sequence_number,
 * and transactional outbox persistence within SQLite before asynchronous Queue dispatch.
 */
export class LedgerStreamDO {
  private readonly sql: SqlStorage;
  private readonly env: CloudflareBindings;

  constructor(state: DurableObjectState, env: CloudflareBindings) {
    this.sql = state.storage.sql;
    this.env = env;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS stream_events (
        sequence_number INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT NOT NULL UNIQUE,
        idempotency_key TEXT NOT NULL UNIQUE,
        event_hash TEXT NOT NULL,
        previous_hash TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        recorded_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS transactional_outbox (
        outbox_id TEXT PRIMARY KEY,
        event_id TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        dispatched_at TEXT,
        created_at TEXT NOT NULL
      );
    `);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === 'POST' && url.pathname === '/append') {
      const body = (await request.json()) as {
        event_id: string;
        idempotency_key: string;
        event_hash: string;
        previous_hash: string;
        payload_json: string;
        recorded_at: string;
      };

      const existing = this.sql
        .exec('SELECT sequence_number, event_id, event_hash, previous_hash, payload_json, recorded_at FROM stream_events WHERE idempotency_key = ?', body.idempotency_key)
        .toArray();
      if (existing.length > 0) {
        return Response.json({ idempotent_replay: true, row: existing[0] }, { status: 200 });
      }

      const lastRow = this.sql
        .exec('SELECT sequence_number, event_hash FROM stream_events ORDER BY sequence_number DESC LIMIT 1')
        .toArray()[0] as { sequence_number: number; event_hash: string } | undefined;

      const expectedPrevious = lastRow?.event_hash ?? '0'.repeat(64);
      const nextSeq = (lastRow?.sequence_number ?? 0) + 1;

      // Write event + transactional outbox atomically inside Durable Object SQLite
      this.sql.exec(
        'INSERT INTO stream_events (sequence_number, event_id, idempotency_key, event_hash, previous_hash, payload_json, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        nextSeq,
        body.event_id,
        body.idempotency_key,
        body.event_hash,
        expectedPrevious,
        body.payload_json,
        body.recorded_at
      );

      const outboxId = `obx_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
      this.sql.exec(
        'INSERT INTO transactional_outbox (outbox_id, event_id, payload_json, created_at) VALUES (?, ?, ?, ?)',
        outboxId,
        body.event_id,
        body.payload_json,
        body.recorded_at
      );

      // Best-effort async publish to Cloudflare Queue (retries via alarm/sweep if queue call fails)
      if (this.env.LEDGER_OUTBOX) {
        try {
          await this.env.LEDGER_OUTBOX.send({
            outbox_id: outboxId,
            event_id: body.event_id,
            sequence_number: nextSeq,
          });
          this.sql.exec(
            'UPDATE transactional_outbox SET dispatched_at = ? WHERE outbox_id = ?',
            new Date().toISOString(),
            outboxId
          );
        } catch {
          // Outbox row remains undispatched for durable retry
        }
      }

      return Response.json(
        {
          idempotent_replay: false,
          sequence_number: nextSeq,
          previous_hash: expectedPrevious,
          outbox_id: outboxId,
        },
        { status: 201 }
      );
    }

    if (request.method === 'GET' && url.pathname === '/events') {
      const rows = this.sql
        .exec('SELECT sequence_number, event_id, idempotency_key, event_hash, previous_hash, payload_json, recorded_at FROM stream_events ORDER BY sequence_number ASC')
        .toArray();
      return Response.json({ events: rows });
    }

    return new Response('Method Not Allowed', { status: 405 });
  }
}
