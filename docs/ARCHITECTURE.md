# ROCK IT @ IT! — Architecture

## Current Runtime Status

- `server.ts` is the application runtime. It uses synchronous snapshot repositories backed by memory or local files.
- `PlatformRepository` exposes synchronous whole-state `readState()` and `mutateState()` operations. This is a local implementation contract, not the production D1 interface.
- The Cloudflare Worker currently serves health and OpenAPI only. Application API routes, authentication, and D1-backed repositories are not implemented.
- `migrations/0001_initial.sql` defines an operational schema, but no adapter currently persists application state to D1.
- The Cloudflare R2 adapter handles blob bytes; evidence metadata is not backed by a Cloudflare application service.
- `LedgerStreamDO` is not an authoritative event recorder. Its former public ingress routes are disabled; event validation, authoritative hashing/signing, and durable application dispatch remain incomplete.
- The Worker queue handler retries messages because no durable processor is implemented. No message is reported as successfully processed.

The Cloudflare design below is the intended architecture, not evidence that these production paths are complete.

## Persistence and Runtime Decision

The accepted production direction is recorded in [ADR-004](./decisions/ADR-004-cloudflare-runtime.md). Domain packages will use typed asynchronous repository ports; D1 will not be hidden behind a synchronous snapshot cache or full-state rewrite. The local adapter remains available while services and HTTP routes are converted to async operations.

| Concern | Production owner | Required guarantee |
|---|---|---|
| Relational application state | D1 repositories | Bound parameters, explicit transactions, tenant-scoped operations, additive migrations |
| Authoritative ordered ledger writes | Durable Object per authorized workspace/project/stream | Server-derived sequence/hash, canonical signing, idempotency, atomic event plus outbox |
| Ledger query/read model | D1 | Idempotent projections; never an authority for accepting sequence or hash from callers |
| Evidence and sealed archive bytes | Private R2 bucket | Tenant-authorized metadata lookup and verified read-back before marking durable |
| Asynchronous work | Transactional outbox plus Queue/DLQ | At-least-once delivery, idempotent effects, retries and recovery for undispatched work |
| Optional mirror | K2 | Disabled by default and never authoritative |

Application ingress stays disabled until authenticated Worker routes, tenant authorization, and Workers-runtime integration tests pass. A schema, local test, or Wrangler dry-run alone is not evidence that Cloudflare application persistence works.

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

## Authentication Boundary

The identity provider authenticates Console users and manages only the session lifecycle. Workspace membership, project ownership, RBAC, API-key issuance/scopes/revocation, tenant filtering, ledger signing, and audit decisions remain application-owned. Better Auth is an evaluation candidate only; it is not selected until its official Workers/D1 compatibility and required session flows pass a proof-of-concept. The fallback is one persisted asynchronous custom session authority, never two authorities in parallel. See [ADR-004](./decisions/ADR-004-cloudflare-runtime.md).
