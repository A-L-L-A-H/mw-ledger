# ROCK IT @ IT! — Architecture

## Current Runtime Status

- `server.ts` is the application runtime. It uses synchronous snapshot repositories backed by memory or local files.
- The Cloudflare Worker currently serves health and OpenAPI only. Application API routes, authentication, and D1-backed repositories are not implemented.
- `migrations/0001_initial.sql` defines an operational schema, but no adapter currently persists application state to D1.
- The Cloudflare R2 adapter handles blob bytes; evidence metadata is not backed by a Cloudflare application service.
- `LedgerStreamDO` is not an authoritative event recorder. Its former public ingress routes are disabled; event validation, authoritative hashing/signing, and durable application dispatch remain incomplete.
- The Worker queue handler retries messages because no durable processor is implemented. No message is reported as successfully processed.

The Cloudflare design below is the intended architecture, not evidence that these production paths are complete.

## Target Modular Monolith Boundaries
1. **Application Platform (`packages/core`)**: Workspace/project/environment lifecycle and authoritative analytics.
2. **Domain Engines (`packages/models`, `identity`, `ledger`, `integrity`, `evidence`, `provenance`, `automation`)**: Business rules that should depend exclusively on interfaces in `packages/contracts`. Several currently import Node crypto APIs and need portability work before Worker integration.
3. **Infrastructure Adapters (`packages/adapters/cloudflare`, `packages/adapters/local`)**:
   - **Cloudflare Workers + Hono (`src/worker/index.ts`)**: Versioned `/v1/*` gateway.
   - **Durable Objects with SQLite (`LedgerStreamDO`)**: Single-writer per-stream serialization and transactional outbox.
   - **D1 (`migrations/0001_initial.sql`)**: Operational relational database for workspaces, models, records, and ledger read-model indexes.
   - **R2 (`EVIDENCE_VAULT`)**: Private content-addressed evidence files and sealed Merkle ledger segments.
   - **Queues + DLQ (`LEDGER_OUTBOX`, `rockit-ledger-dlq-*`)**: Idempotent async delivery and failure isolation.
   - **Optional K2 Adapter**: Non-authoritative public beta mirror, disabled by default.
   - **Local Runtime Adapters (`server.ts`)**: File-persisted atomic store, path-confined vault, and async per-stream mutex for local preview and fast hermetic testing.
