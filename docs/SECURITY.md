# ROCK IT @ IT! — Security & Privacy Architecture

## Verified Controls
- **Local Runtime Password Storage**: The local Express implementation uses server-side `crypto.scryptSync` with per-user 16-byte random salt and `crypto.timingSafeEqual` verification.
- **Local Runtime Sessions & API Keys**: Local sessions use server-verified HMAC-SHA256 Bearer tokens held in client JS memory (never `localStorage`/`sessionStorage`). API keys are stored as SHA-256 hashes and support rotation/revocation and workspace/project scopes.
- **Cloudflare Runtime Status**: The unauthenticated Worker stream and evidence inspection routes have been removed. The Worker does not yet expose the application API or provide D1-backed authentication and tenant authorization; it is not safe to deploy as a production application.
- **Local Runtime Tenant Isolation**: The implemented local `/v1/workspaces/:workspaceId/*` routes validate membership and minimum RBAC role before resource access; test evidence is in `tests/platform.test.ts`.
- **SSRF Protection**: Webhook registration validates URL scheme (`https:`/`http:`) and rejects loopback (`127.0.0.1`, `localhost`, `::1`), RFC1918 private networks (`10/8`, `172.16/12`, `192.168/16`), and cloud metadata endpoints (`169.254.169.254`).
- **Path Confinement**: Local vault storage hashes object keys and asserts `resolvedPath.startsWith(rootDir + path.sep)`.
- **No Raw User SQL**: Dynamic queries accept strictly allowlisted field names and typed operators (`eq`, `neq`, `contains`, `gt`, `lt`).
- **Secrets Hygiene**: Local secrets are read from server environment variables. Cloudflare signing/session secrets must be configured as Workers Secrets before an authenticated Worker runtime can be deployed.

## Cloudflare Controls Not Yet Verified

The controls below are production requirements, not claims about the current Worker:

- The Worker currently has no application authentication, tenant authorization, or D1-backed application routes. Keep application ingress closed until those paths and their Workers-runtime tests exist.
- Replace the synchronous local snapshot repository with granular asynchronous ports before implementing D1 persistence. Every tenant-owned operation must scope reads and writes by trusted workspace/project records.
- Select one Console session authority only after verifying secure same-origin cookies, CSRF protections, expiry, logout/revocation, restart persistence, and required recovery/MFA flows. Better Auth remains a candidate pending an official-source review and Workers+D1 proof-of-concept; if it fails the gates, use one D1-backed custom session implementation.
- Session identity does not grant workspace/project access by itself. Application-owned policy checks membership, project ownership, role, API-key scope, and resource authorization on every request.
- Store API keys as hashes and keep issuance, scopes, last-used tracking, rotation, and revocation in application policy regardless of session provider.
- Queue work is at-least-once. Consumers must be idempotent; unprocessed messages must not be acknowledged. Keep undispatched outbox work recoverable and exhausted deliveries auditable through DLQ handling.
- R2 object access must resolve through authorized metadata. Verify uploaded and archived bytes on read-back before marking them durable or verified; do not prune ledger data before independent archive verification.
- Hashes and signatures attest recorded integrity and key provenance; they do not prove the factual truth of external claims.

Production status must distinguish implemented and tested controls from planned controls. See [ADR-004](./decisions/ADR-004-cloudflare-runtime.md) for the architecture choice and release gates.
