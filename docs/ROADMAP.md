# ROCK IT @ IT! — Delivery Roadmap

## P0 — Local Foundation (Implemented; Cloudflare Runtime Incomplete)
- Local modular monolith, landing website, and 6-group Developer Console.
- Local identity, scrypt auth, RBAC, tenant isolation, scoped API keys, and Ed25519 key rotation.
- Local Model Studio, typed dynamic CRUD API, migration history, and JSON schema export/import.
- Local SHA-256 Evidence Vault, ledger, provenance, webhook/outbox, and workflow engines, covered by `tests/platform.test.ts`.
- Local versioned `/v1` API, OpenAPI spec, TypeScript SDK, and CLI.
- Cloudflare Worker currently exposes health and OpenAPI only; the schema migration and bindings are not a D1-backed application runtime. Unauthenticated stream and evidence routes are disabled.

## P1 — Cloudflare Runtime (Not Complete)
- Asynchronous D1 repositories and tenant-scoped authenticated Worker routes.
- Authoritative Durable Object event validation, canonical hashing, signing, idempotency, and atomic persistence.
- Authorized R2 evidence metadata/access, and a durable queue/outbox processor with recovery.
- Cloudflare integration and browser-level journey tests, followed by staging smoke tests.

## P2 — Intelligence & External Anchoring (Planned, Not Faked)
- Optional K2 public beta live mirror activation (interface ready, disabled by default).
- Optional Cloudflare Vectorize semantic discovery and Workers AI strictly labeled as derived content.
- External timestamp anchoring and multi-witness checkpoint publication.
