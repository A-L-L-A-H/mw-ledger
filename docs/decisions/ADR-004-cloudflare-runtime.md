# ADR-004: Asynchronous Cloudflare Runtime and Authentication Boundaries

- **Status:** Accepted for implementation
- **Date:** 2026-12-02
- **Related:** [ADR-001](./ADR-001-modular-monolith-cloudflare.md), [ADR-002](./ADR-002-raqib-atid-epistemic-ledger.md), [ADR-003](./ADR-003-outbox-and-segment-archival.md)

## Context

The local application is backed by `PlatformRepository`, whose `readState()` and `mutateState()` methods synchronously expose and mutate a complete in-memory snapshot. D1 operations are asynchronous. Hiding them behind a synchronous cache or full-state rewrite would make persistence semantics misleading and risk lost or conflicting writes.

The Cloudflare Worker currently exposes health and OpenAPI only. Application authentication, tenant authorization, D1 repositories, and a queue processor are not implemented. Existing Wrangler resource IDs are placeholders. A successful build or Wrangler dry-run therefore does not establish that the application persists or operates safely in Cloudflare.

## Decision

1. Replace the snapshot production persistence contract with typed, granular asynchronous repository ports in `packages/contracts`. Keep runtime-specific types out of domain packages. Preserve local adapters while converting callers to await repository operations.
2. Use D1 as the durable relational source of truth for accounts, memberships, projects, models, records, evidence metadata, ledger read indexes, provenance, automation, and audit data. Apply additive, forward-only migrations.
3. Use a Durable Object as the authoritative single-writer coordinator for each authorized workspace/project/stream. It derives sequence and previous hash, calculates and signs the canonical event, and atomically persists the event with its outbox record. D1 receives idempotent read-model projections.
4. Keep evidence and verified archive bytes private in R2. Resolve R2 keys only from tenant-authorized metadata. Verify uploaded/archive bytes on read-back before marking them durable or verified. Never prune source data before archive verification succeeds.
5. Treat Queue delivery as at-least-once. Persist dispatch state, use stable idempotency keys, retry failed work, route exhausted messages to DLQ, and provide recovery for undispatched outbox records. Do not promise exactly-once network delivery.
6. Keep K2 optional and non-authoritative. Keep it disabled unless separately approved and verified.
7. Keep identity lifecycle and application authorization separate. The session provider may establish a user identity; application services remain authoritative for workspace membership, project ownership, role checks, API-key scope/revocation, rate limits, audit policy, ledger signing, and tenant constraints.
8. Better Auth is a candidate for Console session lifecycle, not an adopted dependency. T09 must review current official Better Auth and Cloudflare documentation and prove D1/Workers compatibility, secure cookie behavior, session expiry/revocation, and required recovery/MFA flows. Adopt it only if the required flows pass in the Workers test runtime. Otherwise use one asynchronous, persisted D1-backed custom session authority. Never operate both session authorities.
9. Keep unauthenticated application ingress disabled until authentication, tenant authorization, and D1-backed route tests pass. Do not report production readiness from local tests, schema presence, or deployment dry-runs alone.

## Authentication Requirements and Evaluation

The Console currently supports first-run admin bootstrap, login, account registration, and authenticated application requests. The production session flow must additionally support secure browser session handling, expiry, logout/revocation, persistence across Worker restarts, and explicit error behavior. API keys remain a separate application-managed mechanism with hashed storage, workspace/project scopes, role checks, rotation, and revocation.

The Better Auth proof-of-concept must record official-source URLs and test evidence for:

- Cloudflare Workers/Hono integration and D1 adapter/schema ownership.
- Secure, same-origin cookie configuration and CSRF protections for state-changing requests.
- Session expiry, logout/revocation, and state persistence across Worker restarts.
- Required account recovery, email verification, and administrator MFA capabilities.
- Migration and rollback costs without creating a second session authority.

If any mandatory capability is absent or unverified, use the custom-session fallback and record the reason. No provider is exempt from application authorization checks.

## Alternatives Considered

### Synchronous snapshots over D1

Rejected. A blocking/synchronous facade is incompatible with D1 I/O and creates stale snapshots, broad rewrites, and unclear transaction boundaries.

### D1-only ledger sequencing

Rejected as the sole authoritative write path. The Durable Object provides a single-writer boundary for each stream; D1 is the relational read model and application store. Independent verification remains required.

### Better Auth adopted immediately

Deferred pending official-source review and a Workers+D1 proof-of-concept. Selecting a library before proving runtime compatibility would create migration and session-security risk.

### Custom and provider-managed sessions in parallel

Rejected. Two authorities complicate expiry, logout, revocation, incident response, and account ownership.

## Consequences and Rollback

- The async contract change is a cross-package refactor; complete it before implementing D1 repositories. Keep local adapters and behavior covered by tests.
- Deploy additive migrations first. Roll back application code only while it remains compatible with the applied schema; otherwise use a forward fix.
- Ledger writes are append-only. Correct errors with linked correction events; do not delete or rewrite accepted events.
- A session-provider switch requires an explicit migration plan and tested logout/revocation behavior. Do not switch production traffic until the destination authority and rollback path are verified.
- Cloudflare credentials, resource IDs, secret provisioning, retention/legal-hold policy, and production approval are human gates.

## Acceptance Gates

1. Async repository contract and local adapter tests pass; no production caller relies on full-state snapshot mutation.
2. D1 repository tests prove bound parameters, tenant scoping, atomic operations, and persistence across Worker restarts.
3. Worker-runtime tests prove authenticated route behavior and deny cross-tenant access.
4. Node and Workers cryptographic test vectors match byte-for-byte; forged hashes/sequences are rejected.
5. Queue tests prove durable retries, idempotency, DLQ handling, and outbox recovery.
6. R2 tests prove authorized access and read-back verification before archival status changes.
7. Console browser journeys pass against the Worker API without fabricated responses or secrets in persistent browser storage.
8. Staging proves persistence, recovery, migration compatibility, alerting, and backup restoration before human production approval.

Until these gates pass on one candidate commit, Cloudflare production application readiness remains blocked.
