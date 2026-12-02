# ADR-002: Raqib–Atid Epistemic Taxonomy & Cryptographic Humility

- **Status:** Accepted
- **Context:** The platform draws philosophical inspiration from Raqib–Atid (faithful recording and accountability) while serving real technical software systems.
- **Decision:** Require every ledger event to carry an explicit epistemic classification (`observation`, `testimony`, `claim`, `interpretation`, `decision`, `correction`, `system_event`) and distinguish signature attestation levels. Refuse silent mutation/deletion (`405 LEDGER_APPEND_ONLY`) in favor of append-only corrections. Explicitly communicate that hashes/signatures establish post-recording integrity and key provenance, never external factual truth or omniscience.
- **Consequences:** Respectful ethical alignment, transparent provenance graphs, and auditability for downstream MoonWitness ecosystem applications.
