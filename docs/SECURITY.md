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
