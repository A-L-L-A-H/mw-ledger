# ROCK IT @ IT! — Cloudflare Deployment Runbook

## Prerequisites
1. Authenticated Cloudflare account with `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` configured.
2. Provision environment-specific resources. Repeat with the corresponding `-dev`, `-staging`, or `-prod` names:
   - `bunx wrangler d1 create rockit-db-dev`
   - `bunx wrangler r2 bucket create rockit-evidence-dev`
   - `bunx wrangler queues create rockit-ledger-outbox-dev`
   - `bunx wrangler queues create rockit-ledger-dlq-dev`
   - `bunx wrangler kv namespace create CONFIG_KV`
   - `bunx wrangler kv namespace create CONFIG_KV --env staging`
   - `bunx wrangler kv namespace create CONFIG_KV --env production`
   - Durable Object SQLite namespaces are created through the Worker binding and migration.
3. Copy each created D1 and KV namespace ID into the matching environment in `wrangler.jsonc`. Deployment must fail while any `REPLACE_WITH_*` value remains. Queue, bucket, Durable Object, and Analytics Engine bindings must also be provisioned in the matching environment.
4. Configure Workers Secrets for each environment without committing values:
   - `bunx wrangler secret put ROCKIT_SESSION_SECRET --env staging`
   - `bunx wrangler secret put ROCKIT_ADMIN_PASSCODE --env staging`
   - `bunx wrangler secret put ROCKIT_SIGNING_PRIVATE_KEY_PEM --env staging`
   - Repeat with `--env production` for production-specific values.

## Deploy & Verify
```bash
bun install --frozen-lockfile
bun run cf:types
bun run security:audit
bun run typecheck
bun run test
bun run build
bunx wrangler d1 migrations apply rockit-db-prod --remote --env production
bunx wrangler deploy --env production
```

Verify post-deploy with `GET https://<worker-url>/v1/health` and `GET https://<worker-url>/v1/openapi.json`. The health route only checks binding availability; it does not mean the application API is complete.

The Worker currently has no D1-backed application services, authentication, or queue processor. The unauthenticated stream and evidence routes have been disabled. Do not deploy this Worker as a production application until those controls and the application API are implemented and tested.

The GitHub Actions workflow runs Bun-based CI, then requires configured resource IDs, Cloudflare credentials, and an environment-specific smoke-test URL before deployment. Production deployment uses the protected `production` GitHub environment.
