# ROCK IT @ IT! — Product Specification

- **Parent Universe:** MOONWITNESS — THE WITNESS UNIVERSE
- **Product:** ROCK IT @ IT! (`rockit-at-it`, pronounced *Rock It At It*)
- **Tagline:** Every Act Leaves a Trace.
- **Category:** Verifiable Ledger & Backend Platform
- **Philosophical Inspiration:** Inspired by Raqib — Atid
- **Core Capabilities:** RECORD · PRESERVE · VERIFY · CONNECT

## Purpose
ROCK IT @ IT! is being developed as multi-tenant application backend infrastructure fused with an append-only cryptographic event ledger and private evidence vault. The local runtime implements the application API and domain flows; Cloudflare production services remain under implementation. Independent applications (`MoonWitness`, `ROCKSOUL`, `MYLUFT`, `A-L-L-A-H.COM`, `ARSY`, `SIDRA`, `HUMAN-PEN`) are intended to integrate through versioned REST contracts, scoped API keys, TypeScript SDKs, and auditable event schemas.

## Current Runtime Status

The existing application API and domain flows run through the local Express runtime. The Cloudflare Worker is not yet a production application: it exposes health and OpenAPI only, and the D1 repository, authenticated Worker API, authoritative Durable Object ledger path, and queue processor remain incomplete. Deployment is blocked until those paths are implemented and Cloudflare resources and credentials are configured.

## Ethical & Epistemic Boundaries
- Records only authorized data submitted by applications and users.
- Explicitly categorizes every record as `observation`, `testimony`, `claim`, `interpretation`, `decision`, `correction`, or `system_event`.
- Never simulates angels, claims knowledge of the unseen, computes moral worth, or enables covert surveillance.
- Clearly communicates that a SHA-256 digest proves immutability after recording and an Ed25519 signature proves key attestation—neither guarantees the external factual truth of a claim.
