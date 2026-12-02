/**
 * ROCK IT @ IT! — Cloudflare Workers API Entrypoint (Hono)
 * Wires Cloudflare D1, SQLite Durable Objects (LedgerStreamDO), R2 Evidence Vault,
 * Queues + DLQ, KV, Analytics Engine, and optional K2 adapter.
 */
import type { MessageBatch } from '@cloudflare/workers-types';
import { Hono } from 'hono';
import {
  CloudflareK2Adapter,
  LedgerStreamDO,
  type CloudflareBindings,
} from '../../packages/adapters/cloudflare';
import { buildOpenApiSpec } from '../../packages/openapi';

export { LedgerStreamDO };

const app = new Hono<{ Bindings: CloudflareBindings }>();

app.get('/v1/health', async (c) => {
  const k2 = new CloudflareK2Adapter(c.env);
  if (!c.env.DB) {
    return c.json({ error: 'SERVICE_UNAVAILABLE', code: 'D1_UNAVAILABLE' }, 503);
  }

  try {
    await c.env.DB.prepare('SELECT 1 AS ok').first();
  } catch {
    return c.json({ error: 'SERVICE_UNAVAILABLE', code: 'D1_UNAVAILABLE' }, 503);
  }

  return c.json({
    product: 'ROCK IT @ IT!',
    tagline: 'Every Act Leaves a Trace.',
    runtime: 'cloudflare-workers',
    commit_sha: c.env.BUILD_COMMIT ?? null,
    d1_connected: true,
    r2_configured: Boolean(c.env.EVIDENCE_VAULT),
    durable_object_configured: Boolean(c.env.LEDGER_STREAM),
    k2_adapter: { enabled: k2.enabled, note: k2.statusNote },
    checked_at: new Date().toISOString(),
  });
});

app.get('/v1/openapi.json', (c) => {
  const origin = new URL(c.req.url).origin;
  return c.json(buildOpenApiSpec(origin));
});

export default {
  fetch: app.fetch,
  async queue(batch: MessageBatch<unknown>, _env: CloudflareBindings): Promise<void> {
    for (const msg of batch.messages) {
      msg.retry();
    }
  },
};
