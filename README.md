# ROCK IT @ IT!
**Every Act Leaves a Trace.**

**MOONWITNESS X A-L-L-A-H.COM**

*Parent Universe:* **MOONWITNESS — THE WITNESS UNIVERSE**<br>
*Category:* Verifiable Ledger & Backend Platform<br>
*Philosophical Inspiration:* Inspired by Raqib — Atid<br>
*Core Capabilities:* `RECORD · PRESERVE · VERIFY · CONNECT`<br>
*Slug:* `rockit-at-it`

---

## Overview

ROCK IT @ IT! is being built as a Cloudflare-native modular monolith backend and cryptographic event ledger platform for independent applications in the MoonWitness ecosystem (`MoonWitness`, `ROCKSOUL`, `MYLUFT`, `A-L-L-A-H.COM`, `ARSY`, `SIDRA`, `HUMAN-PEN`) and external developers. Its local runtime is implemented; the Cloudflare application runtime is not yet production-ready.

### Core Modules
- **Application Platform (`packages/core`)**: Workspaces, projects, environments, authoritative analytics.
- **Model Studio & Data Engine (`packages/models`)**: Typed collections, validation rules, migrations, JSON schema export/import, safe querying (no arbitrary user SQL).
- **Identity & Access (`packages/identity`)**: Scrypt password hashing, HMAC-SHA256 sessions, SHA-256 hashed scoped API keys with rotation, RBAC, strict tenant isolation, auth audit trail.
- **Raqib–Atid Cryptographic Ledger (`packages/ledger`, `packages/integrity`)**: Append-only per-stream sequencing, canonical JSON serialization, SHA-256 hash chaining, versioned Ed25519 signing, correction chains, Merkle checkpoints, verified archive rotation.
- **Evidence Vault (`packages/evidence`)**: Private SHA-256 content-addressed file storage with opt-in retention policies.
- **Provenance Graph (`packages/provenance`)**: Sources, actors, entities, relations, correction lineage, derived-content labeling.
- **Automation Garage (`packages/automation`)**: SSRF-guarded webhooks, transactional outbox, Dead-Letter Queue (DLQ) recovery, and human-approval workflows.
- **Developer Tooling (`packages/sdk`, `packages/cli`, `packages/openapi`)**: Versioned `/v1` REST API, OpenAPI 3.1.0 spec, TypeScript SDK, and CLI verifier.

## Quickstart

```bash
bun install --frozen-lockfile
bun run typecheck
bun run test
bun run dev
```

Visit `http://localhost:3000` for the public website and `http://localhost:3000/console` for the Developer Console.

## Cloudflare Deployment

The Cloudflare Worker is not production-ready yet: the unauthenticated stream and evidence routes have been disabled, and the D1-backed application runtime and queue processor are not implemented. Do not deploy it as a complete application. Deployment also requires real environment-specific resource IDs in `wrangler.jsonc` and Cloudflare credentials; placeholder IDs are intentionally not treated as configured resources.

```bash
bun install --frozen-lockfile
bun run cf:types
bun run build
bun run cf:migrate:local
bun run cf:dev
```

See `docs/DEPLOYMENT.md` for staging/production secrets, D1 migrations, Durable Object SQLite migrations, and CI/CD.
