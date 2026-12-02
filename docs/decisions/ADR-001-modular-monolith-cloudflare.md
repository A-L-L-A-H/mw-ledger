# ADR-001: Modular Monolith on Cloudflare Primitives

- **Status:** Accepted
- **Context:** ROCK IT @ IT! combines backend infrastructure, database modeling, evidence storage, and cryptographic event ledgers for multiple independent applications.
- **Decision:** Build a TypeScript modular monolith where domain packages (`packages/*`) depend solely on abstract adapter interfaces (`packages/contracts`), mapped to Cloudflare Workers + Hono, D1, SQLite Durable Objects, R2, Queues, KV, and Analytics Engine. Avoid VPS, Docker, Kubernetes, external Postgres, and external Redis.
- **Consequences:** Low operational overhead, clean horizontal scaling per stream via Durable Objects, and fast hermetic unit testing via in-memory/local adapters.
