# AGENTS.md — ROCK IT @ IT! Engineering Governance

## Brand & Ethical Guardrails
1. Official identity is **ROCK IT @ IT!** (`Every Act Leaves a Trace.`), parent universe **MOONWITNESS — THE WITNESS UNIVERSE**, slug `rockit-at-it`.
2. Respect the Raqib–Atid philosophical inspiration:
   - Never simulate angels, claim omniscience, calculate moral worth, or build covert surveillance.
   - Distinguish `observation`, `testimony`, `claim`, `interpretation`, `decision`, `correction`, and `system_event`.
   - Clearly state that hashes/signatures attest integrity and key provenance, never factual truth of external claims.

## Architectural Rules
1. Keep domain engines in `packages/*` decoupled from Cloudflare/Node runtime primitives via interfaces in `packages/contracts`.
2. Never expose arbitrary user SQL through public APIs.
3. Keep K2 strictly optional and non-authoritative.
4. Archive ledger segments only after read-back cryptographic verification succeeds.
5. Never commit secrets; configure all runtime secrets via Workers Secrets or server-side environment variables.
6. Never render fabricated live metrics or fake verification pass states on empty projects.

## Quality Gates
Before merging changes, run:
- `bun run typecheck`
- `bun run test`
- `bun run build`
