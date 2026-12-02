# ADR-003: Transactional Outbox & Read-Back Verified Segment Archival

- **Status:** Accepted
- **Context:** A Durable Object SQLite write and a Cloudflare Queues publish do not share a single atomic transaction, and Durable Objects have a 10 GB storage ceiling.
- **Decision:** Persist outbox jobs atomically inside the ledger write transaction (`LedgerStreamDO` SQLite / repository mutation) before asynchronous delivery with idempotent consumers and Dead-Letter Queue (DLQ) recovery. Rotate sealed ledger segments to R2 with signed Merkle checkpoints and verify archive read-back SHA-256 + Merkle root + signatures BEFORE marking the archive verified or pruning hot state. Keep K2 strictly optional and non-authoritative.
- **Consequences:** Zero lost async events on transient queue outages and zero risk of unverified archive loss.
