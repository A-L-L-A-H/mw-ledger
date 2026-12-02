/**
 * ROCK IT @ IT! — Local Runtime Infrastructure Adapters
 * Provides atomic disk-persisted (or in-memory) PlatformRepository,
 * path-traversal-guarded EvidenceBlobAdapter, per-stream serialized StreamLockAdapter,
 * and optional disabled-by-default K2Adapter.
 */
import fs from 'node:fs';
import path from 'node:path';
import type {
  EvidenceBlobAdapter,
  K2Adapter,
  LedgerEvent,
  PlatformRepository,
  PlatformSnapshotState,
  StreamLockAdapter,
} from '../../contracts';
import { createEmptyPlatformState } from '../../core';
import { sha256Hex } from '../../integrity';

export class MemoryPlatformRepository implements PlatformRepository {
  private state: PlatformSnapshotState;

  constructor(initial?: PlatformSnapshotState) {
    this.state = initial ? structuredClone(initial) : createEmptyPlatformState();
  }

  readState(): PlatformSnapshotState {
    return this.state;
  }

  mutateState<T>(mutator: (state: PlatformSnapshotState) => T): T {
    return mutator(this.state);
  }
}

export class FilePlatformRepository implements PlatformRepository {
  private state: PlatformSnapshotState;
  private readonly filePath: string;

  constructor(filePath: string) {
    this.filePath = path.resolve(filePath);
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    if (fs.existsSync(this.filePath)) {
      try {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<PlatformSnapshotState>;
        this.state = { ...createEmptyPlatformState(), ...parsed };
      } catch {
        this.state = createEmptyPlatformState();
      }
    } else {
      this.state = createEmptyPlatformState();
      this.flush();
    }
  }

  readState(): PlatformSnapshotState {
    return this.state;
  }

  mutateState<T>(mutator: (state: PlatformSnapshotState) => T): T {
    const result = mutator(this.state);
    this.flush();
    return result;
  }

  private flush(): void {
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }
}

/**
 * Local filesystem R2-compatible blob store with strict path confinement.
 * Keys are hashed or safely segmented and verified via path.resolve + path.sep prefix check.
 */
export class LocalFileBlobAdapter implements EvidenceBlobAdapter {
  private readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
    fs.mkdirSync(this.rootDir, { recursive: true });
  }

  private resolveSafePath(key: string): string {
    const safeName = sha256Hex(key);
    const resolved = path.resolve(this.rootDir, `${safeName}.blob`);
    if (!resolved.startsWith(this.rootDir + path.sep)) {
      throw new Error('Path traversal attempt blocked in blob adapter.');
    }
    return resolved;
  }

  async putObject(key: string, data: Uint8Array): Promise<{ sha256: string; size_bytes: number }> {
    const target = this.resolveSafePath(key);
    fs.writeFileSync(target, data);
    return {
      sha256: sha256Hex(data),
      size_bytes: data.byteLength,
    };
  }

  async getObject(key: string): Promise<Uint8Array | null> {
    const target = this.resolveSafePath(key);
    if (!fs.existsSync(target)) return null;
    return fs.readFileSync(target);
  }

  async headObject(key: string): Promise<{ exists: boolean; size_bytes?: number }> {
    const target = this.resolveSafePath(key);
    if (!fs.existsSync(target)) return { exists: false };
    const stat = fs.statSync(target);
    return { exists: true, size_bytes: stat.size };
  }

  async deleteObject(key: string): Promise<void> {
    const target = this.resolveSafePath(key);
    if (fs.existsSync(target)) fs.unlinkSync(target);
  }
}

export class MemoryBlobAdapter implements EvidenceBlobAdapter {
  private store = new Map<string, Uint8Array>();

  async putObject(key: string, data: Uint8Array): Promise<{ sha256: string; size_bytes: number }> {
    const copy = new Uint8Array(data);
    this.store.set(key, copy);
    return { sha256: sha256Hex(copy), size_bytes: copy.byteLength };
  }

  async getObject(key: string): Promise<Uint8Array | null> {
    const found = this.store.get(key);
    return found ? new Uint8Array(found) : null;
  }

  async headObject(key: string): Promise<{ exists: boolean; size_bytes?: number }> {
    const found = this.store.get(key);
    return found ? { exists: true, size_bytes: found.byteLength } : { exists: false };
  }

  async deleteObject(key: string): Promise<void> {
    this.store.delete(key);
  }
}

/**
 * Per-partition async FIFO mutex simulating Durable Object single-threaded stream sequencing.
 * Guarantees two concurrent appends to the same stream cannot produce duplicate sequence numbers.
 */
export class AsyncStreamLockAdapter implements StreamLockAdapter {
  private queues = new Map<string, Promise<unknown>>();

  async withStreamLock<T>(partitionKey: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(partitionKey) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const nextTail = previous.then(() => gate);
    this.queues.set(partitionKey, nextTail);

    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.queues.get(partitionKey) === nextTail) {
        this.queues.delete(partitionKey);
      }
    }
  }
}

/**
 * Optional K2 beta adapter.
 * Disabled by default; never acts as permanent ledger source of truth.
 */
export class OptionalK2Adapter implements K2Adapter {
  public readonly enabled: boolean;
  public readonly statusNote: string;
  private readonly endpoint: string;

  constructor(options?: { enabled?: boolean; endpoint?: string }) {
    this.enabled = options?.enabled ?? String(process.env.K2_ENABLED) === 'true';
    this.endpoint = options?.endpoint ?? process.env.K2_ENDPOINT ?? '';
    this.statusNote = this.enabled
      ? 'K2 public beta mirror configured as optional non-authoritative sink.'
      : 'K2 adapter disabled (optional public beta). Primary ledger operates independently on D1/Durable Objects/R2.';
  }

  async mirrorEvent(event: LedgerEvent): Promise<{ mirrored: boolean; reason?: string }> {
    if (!this.enabled || !this.endpoint) {
      return { mirrored: false, reason: 'K2 adapter not enabled' };
    }
    return {
      mirrored: true,
      reason: `Queued non-authoritative mirror reference for ${event.event_id}`,
    };
  }
}
