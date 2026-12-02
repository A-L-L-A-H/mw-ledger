# ROCK IT @ IT! — Domain Model

The intended D1 SQL schema lives in `migrations/0001_initial.sql`, and TypeScript domain contracts live in `packages/contracts/index.ts`. The current Cloudflare Worker does not persist application state to this schema; the implemented local runtimes use snapshot repositories.

## Core Entities
- `users`, `workspaces`, `workspace_memberships`, `projects`, `environments`, `api_keys`
- `models`, `model_migrations`, `dynamic_records`
- `ledger_events_index` (read-model index in D1), `stream_events` & `transactional_outbox` (ordered SQLite tables inside `LedgerStreamDO`), `ledger_sealed_segments`
- `evidence_objects`
- `provenance_entities`, `provenance_relations`
- `webhooks`, `outbox_jobs`, `workflows`, `audit_logs`

The schema includes workspace and project identifiers for tenant scoping. Those columns do not by themselves guarantee isolation: the not-yet-implemented D1 repository and Worker services must constrain every applicable query and mutation.
