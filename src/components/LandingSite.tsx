import { useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Check,
  Copy,
  Database,
  FileCheck2,
  GitBranch,
  Layers,
  Lock,
  Radio,
  ShieldCheck,
  Terminal,
} from 'lucide-react';

const HERO_IMG = '/src/assets/images/hero_witness_hoodie_1796193780041.jpg';
const LEDGER_IMG = '/src/assets/images/ledger_chain_zine_1796193781705.jpg';
const VAULT_IMG = '/src/assets/images/vault_provenance_manga_1796193781457.jpg';

interface LandingSiteProps {
  onOpenConsole: () => void;
}

const EPISTEMIC_CLASSES = [
  {
    name: 'Observation',
    summary: 'Direct sensor, system, or field sighting logged with source attribution.',
  },
  {
    name: 'Testimony',
    summary: 'Signed statement submitted by an identified witness or operator.',
  },
  {
    name: 'Claim',
    summary: 'Assertion pending independent corroboration; hash proves integrity, not truth.',
  },
  {
    name: 'Interpretation',
    summary: 'Derived analysis explicitly tagged so it never overwrites original records.',
  },
  {
    name: 'Decision',
    summary: 'Authorized action or approval recorded with policy context and actor ID.',
  },
  {
    name: 'Correction',
    summary: 'Append-only amendment referencing a prior event while preserving history.',
  },
  {
    name: 'System Event',
    summary: 'Deterministic infrastructure or workflow transition emitted by runtime engines.',
  },
];

const CODE_SNIPPETS = {
  sdk: `import { RockItClient } from '@rockit-at-it/sdk';

const client = new RockItClient({
  baseUrl: 'https://api.rockit-at-it.workers.dev',
  apiKey: process.env.ROCKIT_API_KEY,
  workspaceId: 'wks_moonwitness',
  projectId: 'prj_field_registry',
});

const receipt = await client.appendEvent({
  stream_id: 'custody.berth-04',
  event_type: 'custody.seal_inspected',
  source: 'moonwitness-mobile-v1',
  classification: 'observation',
  idempotency_key: 'berth-04-2026-12-01-001',
  payload: { seal_number: 'MW-2026-8841', intact: true },
  evidence_references: ['evd_8f1c9a20b4'],
});

const check = await client.verifyStream('custody.berth-04');`,
  rest: `POST /v1/workspaces/{workspaceId}/projects/{projectId}/ledger/events
Authorization: Bearer <token>
Content-Type: application/json

{
  "stream_id": "custody.berth-04",
  "event_type": "custody.seal_clarification",
  "classification": "correction",
  "corrects_event_id": "evt_019a7c2e91f0",
  "idempotency_key": "clarify-berth-04-002",
  "payload": {
    "reason": "Updated UTC gate timestamp; original observation preserved."
  }
}`,
  cli: `# Inspect platform signing keys and runtime health
npx tsx packages/cli/index.ts health --url http://localhost:3000

# Verify sequence continuity, SHA-256 hash chain, and Ed25519 signatures
npx tsx packages/cli/index.ts verify \\
  --workspace wks_moonwitness \\
  --project prj_field_registry \\
  --stream custody.berth-04 \\
  --api-key "$ROCKIT_API_KEY"

# Export typed project model schemas
npx tsx packages/cli/index.ts schema:export \\
  --workspace wks_moonwitness \\
  --project prj_field_registry`,
};

const DOC_INDEX = [
  {
    file: 'docs/PRODUCT.md',
    title: 'Product Identity & Ethical Boundaries',
    desc: 'MoonWitness universe context, Raqib–Atid philosophy, and strict limits on software claims.',
  },
  {
    file: 'docs/ARCHITECTURE.md',
    title: 'Cloudflare-Native Modular Monolith',
    desc: 'Domain engine boundaries, D1 operational database, SQLite Durable Objects, R2 vault, and Queues.',
  },
  {
    file: 'docs/EVENT-CONTRACT.md',
    title: 'Verifiable Event & Integrity Spec',
    desc: 'Canonical JSON serialization, SHA-256 hash chaining, Ed25519 signing, and Merkle checkpoints.',
  },
  {
    file: 'docs/SECURITY.md',
    title: 'Tenant Isolation & Cryptographic Hygiene',
    desc: 'Scrypt credentials, scoped API keys, RBAC policies, SSRF guards, and audit trails.',
  },
  {
    file: 'docs/DEPLOYMENT.md',
    title: 'Wrangler, D1 Migrations & CI/CD',
    desc: 'Environment bindings for dev/staging/prod, Durable Object migrations, and secret rotation.',
  },
  {
    file: 'docs/ROADMAP.md',
    title: 'Delivery Phases (P0 · P1 · P2)',
    desc: 'Working vertical slice milestones, archive hardening, and optional K2/Vectorize adapters.',
  },
];

function EditorialImage({
  src,
  alt,
  aspectClass,
  fallbackTitle,
}: {
  src: string;
  alt: string;
  aspectClass: string;
  fallbackTitle: string;
}) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <div
        className={`${aspectClass} w-full bg-[#111111] text-[#F6F0E4] bg-halftone-dark border-2 border-[#111111] flex flex-col items-center justify-center p-8 text-center`}
      >
        <ShieldCheck className="w-10 h-10 text-[#FF5412] mb-3" />
        <p className="font-display text-lg font-bold">{fallbackTitle}</p>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={`${aspectClass} w-full object-cover border-2 border-[#111111] bg-[#EBE2D0]`}
    />
  );
}

export function LandingSite({ onOpenConsole }: LandingSiteProps) {
  const [codeTab, setCodeTab] = useState<'sdk' | 'rest' | 'cli'>('sdk');
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(CODE_SNIPPETS[codeTab]);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard may be unavailable in restricted frames
    }
  };

  return (
    <div className="min-h-screen bg-[#F6F0E4] text-[#111111] overflow-x-clip">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 bg-[#F6F0E4]/95 backdrop-blur-sm border-b-2 border-[#111111]">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="#top"
            className="font-display text-xl font-extrabold tracking-tight text-[#111111] whitespace-nowrap shrink-0"
          >
            ROCK IT @ IT!
          </a>

          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-7 text-sm font-semibold text-[#111111]"
          >
            <a
              href="#platform"
              className="hover:text-[#FF5412] transition-colors whitespace-nowrap shrink-0"
            >
              Platform
            </a>
            <a
              href="#ledger"
              className="hover:text-[#FF5412] transition-colors whitespace-nowrap shrink-0"
            >
              Ledger
            </a>
            <a
              href="#architecture"
              className="hover:text-[#FF5412] transition-colors whitespace-nowrap shrink-0"
            >
              Architecture
            </a>
            <a
              href="#developers"
              className="hover:text-[#FF5412] transition-colors whitespace-nowrap shrink-0"
            >
              Developers
            </a>
            <a
              href="#docs"
              className="hover:text-[#FF5412] transition-colors whitespace-nowrap shrink-0"
            >
              Docs
            </a>
          </nav>

          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={onOpenConsole}
              className="px-4 py-2 text-sm font-bold bg-[#FF5412] text-[#FFFFFF] border-2 border-[#111111] zine-shadow-sm hover:bg-[#D93F04] active:translate-x-[2px] active:translate-y-[2px] active:shadow-none transition-all whitespace-nowrap shrink-0 cursor-pointer"
            >
              Open Console
            </button>
          </div>
        </div>
      </header>

      <main id="top">
        {/* Hero Section */}
        <section className="relative bg-halftone border-b-2 border-[#111111]">
          <div className="max-w-7xl mx-auto px-6 py-12 lg:py-16">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch">
              <div className="lg:col-span-6 flex flex-col justify-between bg-[#F6F0E4] border-2 border-[#111111] p-7 lg:p-9 zine-shadow">
                <div>
                  <p className="font-mono text-xs font-semibold tracking-wider text-[#4A463F]">
                    MOONWITNESS · THE WITNESS UNIVERSE
                  </p>
                  <h1 className="mt-4 font-display text-[clamp(2.5rem,4.4vw,4rem)] font-extrabold leading-[1.03] tracking-tight text-[#111111] [text-wrap:balance]">
                    ROCK IT @ IT!
                    <span className="block mt-2 text-[#FF5412]">Every Act Leaves a Trace.</span>
                  </h1>
                  <p className="mt-5 text-base leading-relaxed text-[#2C2925] max-w-xl">
                    A Cloudflare-native backend and verifiable cryptographic ledger platform
                    inspired by Raqib — Atid. Define typed models, vault SHA-256 verified evidence,
                    and seal append-only event streams that independent auditors can verify.
                  </p>
                </div>

                <div className="mt-8 pt-6 border-t-2 border-[#111111]/15">
                  <div className="flex flex-wrap items-center gap-4">
                    <button
                      type="button"
                      onClick={onOpenConsole}
                      className="inline-flex items-center gap-2 px-6 py-3 text-sm font-bold bg-[#111111] text-[#FFD426] border-2 border-[#111111] hover:bg-[#FF5412] hover:text-[#FFFFFF] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Open Developer Console
                      <ArrowRight className="w-4 h-4" />
                    </button>
                    <a
                      href="#ledger"
                      className="inline-flex items-center gap-2 px-5 py-3 text-sm font-bold bg-[#FAF7F0] text-[#111111] border-2 border-[#111111] hover:bg-[#FFD426] transition-colors whitespace-nowrap shrink-0"
                    >
                      Inspect the Ledger
                    </a>
                  </div>
                  <p className="mt-5 font-mono text-xs font-semibold tracking-wider text-[#111111]">
                    RECORD · PRESERVE · VERIFY · CONNECT
                  </p>
                </div>
              </div>

              <div className="lg:col-span-6 flex flex-col">
                <div className="relative flex-1 zine-shadow bg-[#111111]">
                  <EditorialImage
                    src={HERO_IMG}
                    alt="Editorial manga illustration of a hooded witness figure standing before a monolithic archive ledger"
                    aspectClass="h-full min-h-[340px] lg:min-h-[440px]"
                    fallbackTitle="ROCK IT @ IT! — Verifiable Ledger Architecture"
                  />
                  <div className="absolute bottom-4 left-4 right-4 bg-[#111111]/92 text-[#F6F0E4] px-4 py-3 border border-[#FFD426]">
                    <p className="font-mono text-xs text-[#FFD426] font-semibold">
                      VERIFIABLE LEDGER &amp; BACKEND PLATFORM · INSPIRED BY RAQIB — ATID
                    </p>
                    <p className="text-xs text-[#EBE2D0] mt-1">
                      Records only authorized application and user data. Cryptographic integrity
                      proves tamper-evidence, never omniscience.
                    </p>
                  </div>
                </div>
              </div>
            </div>

            {/* Full-Width 4-Column Capability Strip Below Hero Split */}
            <div className="mt-10 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 border-2 border-[#111111] bg-[#FAF7F0]">
              {[
                {
                  num: '01',
                  verb: 'Record',
                  detail: 'Per-stream serialized writes with idempotency keys and canonical SHA-256 digests.',
                },
                {
                  num: '02',
                  verb: 'Preserve',
                  detail: 'Private R2 Evidence Vault with content addressing and opt-in retention locks.',
                },
                {
                  num: '03',
                  verb: 'Verify',
                  detail: 'Ed25519 versioned signatures, hash-chain audits, and sealed Merkle checkpoints.',
                },
                {
                  num: '04',
                  verb: 'Connect',
                  detail: 'Provenance graphs, correction chains, SSRF-guarded webhooks, and human workflows.',
                },
              ].map((item, idx) => (
                <div
                  key={item.num}
                  className={`p-5 ${idx > 0 ? 'border-t-2 sm:border-t-0 lg:border-l-2 border-[#111111]' : ''}`}
                >
                  <p className="font-mono text-xs font-semibold text-[#FF5412]">{item.num}</p>
                  <h2 className="mt-1 font-display text-lg font-extrabold text-[#111111]">
                    {item.verb}
                  </h2>
                  <p className="mt-1.5 text-sm leading-relaxed text-[#4A463F]">{item.detail}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Platform Capabilities — Asymmetric Zine Grid */}
        <section id="platform" className="max-w-7xl mx-auto px-6 py-16 lg:py-20">
          <div className="max-w-2xl">
            <p className="font-mono text-xs font-semibold text-[#FF5412]">01. Platform Core</p>
            <h2 className="mt-2 font-display text-3xl lg:text-4xl font-extrabold tracking-tight [text-wrap:balance]">
              Ten backend engines in one disciplined modular monolith.
            </h2>
            <p className="mt-3 text-base text-[#4A463F] leading-relaxed">
              Domain modules stay completely independent of Cloudflare runtime primitives through
              explicit storage, sequencer, vault, and queue interfaces.
            </p>
          </div>

          <div className="mt-10 grid grid-cols-1 lg:grid-cols-12 gap-6">
            <article className="lg:col-span-7 bg-[#FAF7F0] border-2 border-[#111111] p-7 zine-shadow-sm flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between text-xs font-mono text-[#4A463F]">
                  <span>Build Shop · D1 Operational Layer</span>
                  <span>Schema Versioned</span>
                </div>
                <h3 className="mt-3 font-display text-2xl font-extrabold">
                  Model Studio &amp; Dynamic Data API
                </h3>
                <p className="mt-2 text-sm text-[#4A463F] leading-relaxed">
                  Define workspace- and project-isolated collections with typed fields, uniqueness
                  constraints, regex and numeric validators, field-level role policies, JSON schema
                  export/import, and safe parameterized querying with zero raw SQL exposure.
                </p>
              </div>
              <div className="mt-6 pt-4 border-t border-[#111111]/15 grid grid-cols-3 gap-4 font-mono text-xs">
                <div>
                  <Database className="w-4 h-4 text-[#FF5412] mb-1" />
                  <span className="font-semibold block">7 Field Types</span>
                  <span className="text-[#4A463F]">Typed validation</span>
                </div>
                <div>
                  <Lock className="w-4 h-4 text-[#FF5412] mb-1" />
                  <span className="font-semibold block">5 RBAC Roles</span>
                  <span className="text-[#4A463F]">Tenant isolated</span>
                </div>
                <div>
                  <Layers className="w-4 h-4 text-[#FF5412] mb-1" />
                  <span className="font-semibold block">Migrations</span>
                  <span className="text-[#4A463F]">JSON snapshots</span>
                </div>
              </div>
            </article>

            <article className="lg:col-span-5 bg-[#FFD426] border-2 border-[#111111] p-7 zine-shadow-sm flex flex-col justify-between">
              <div>
                <p className="font-mono text-xs font-semibold text-[#111111]">
                  Identity &amp; Security
                </p>
                <h3 className="mt-3 font-display text-2xl font-extrabold text-[#111111]">
                  Zero cross-tenant leakage by design.
                </h3>
                <p className="mt-2 text-sm text-[#111111]/85 leading-relaxed">
                  Scrypt password hashing, server-verified session tokens, SHA-256 hashed scoped API
                  keys with instant rotation, and full auth audit trails on every protected route.
                </p>
              </div>
              <div className="mt-6 pt-4 border-t border-[#111111]/25 text-xs font-mono text-[#111111] flex items-center justify-between">
                <span>scrypt · HMAC-SHA256 · Ed25519</span>
                <button
                  type="button"
                  onClick={onOpenConsole}
                  className="font-bold underline underline-offset-4 hover:text-[#D93F04] cursor-pointer"
                >
                  Inspect Identity
                </button>
              </div>
            </article>

            <article className="lg:col-span-5 bg-[#111111] text-[#F6F0E4] border-2 border-[#111111] p-7 zine-shadow-sm">
              <p className="font-mono text-xs font-semibold text-[#FFD426]">
                Automation Garage
              </p>
              <h3 className="mt-3 font-display text-2xl font-extrabold">
                Transactional Outbox, DLQ &amp; Human Approvals
              </h3>
              <p className="mt-2 text-sm text-[#EBE2D0] leading-relaxed">
                Ledger writes persist outbox entries atomically before asynchronous delivery.
                Failed deliveries retry safely, isolate into a Dead-Letter Queue, and replay cleanly
                without duplicating side effects.
              </p>
              <div className="mt-5 flex items-center gap-4 text-xs font-mono text-[#FFD426]">
                <span className="inline-flex items-center gap-1.5">
                  <Radio className="w-3.5 h-3.5" /> Realtime Feeds
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <GitBranch className="w-3.5 h-3.5" /> SSRF-Guarded Webhooks
                </span>
              </div>
            </article>

            <article className="lg:col-span-7 bg-[#FAF7F0] border-2 border-[#111111] p-7 zine-shadow-sm">
              <div className="flex items-center justify-between text-xs font-mono text-[#4A463F]">
                <span>Independent Ecosystem Integration</span>
                <span>MoonWitness Universe</span>
              </div>
              <h3 className="mt-3 font-display text-2xl font-extrabold">
                Built to power independent applications through clean contracts.
              </h3>
              <p className="mt-2 text-sm text-[#4A463F] leading-relaxed">
                Each application remains an independent product integrating strictly through
                versioned REST endpoints, scoped API keys, typed SDKs, and auditable event schemas.
              </p>
              <div className="mt-5 pt-4 border-t border-[#111111]/15 flex flex-wrap gap-x-5 gap-y-2 font-mono text-xs font-semibold text-[#111111]">
                <span>MoonWitness</span>
                <span aria-hidden="true">·</span>
                <span>ROCKSOUL</span>
                <span aria-hidden="true">·</span>
                <span>MYLUFT</span>
                <span aria-hidden="true">·</span>
                <span>A-L-L-A-H.COM</span>
                <span aria-hidden="true">·</span>
                <span>ARSY</span>
                <span aria-hidden="true">·</span>
                <span>SIDRA</span>
                <span aria-hidden="true">·</span>
                <span>HUMAN-PEN</span>
              </div>
            </article>
          </div>
        </section>

        <div className="torn-divider" aria-hidden="true" />

        {/* Raqib–Atid Cryptographic Ledger Section */}
        <section id="ledger" className="bg-[#111111] text-[#F6F0E4] py-16 lg:py-20">
          <div className="max-w-7xl mx-auto px-6">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
              <div className="lg:col-span-5">
                <p className="font-mono text-xs font-semibold text-[#FFD426]">
                  02. The Raqib–Atid Ledger
                </p>
                <h2 className="mt-2 font-display text-3xl lg:text-4xl font-extrabold tracking-tight [text-wrap:balance]">
                  Append-only streams with cryptographic accountability and epistemic humility.
                </h2>
                <p className="mt-4 text-sm leading-relaxed text-[#EBE2D0]">
                  Inspired by the Islamic principle of witnessing and faithful recording, ROCK IT @
                  IT! separates what was observed from what was claimed, interpreted, or corrected.
                  No event is silently overwritten—corrections append new signed links that keep
                  history intact.
                </p>
                <div className="mt-6">
                  <EditorialImage
                    src={LEDGER_IMG}
                    alt="Grunge comic risograph illustration of a rotary ledger stamping linked cryptographic blocks"
                    aspectClass="aspect-[4/3]"
                    fallbackTitle="Raqib–Atid Append-Only Ledger Press"
                  />
                </div>
              </div>

              <div className="lg:col-span-7 space-y-6">
                <div className="border border-[#F6F0E4]/20 p-6 bg-[#191919]">
                  <h3 className="font-display text-xl font-bold text-[#FFD426]">
                    Seven Epistemic Classifications
                  </h3>
                  <p className="mt-1 text-xs text-[#C8C0B2]">
                    Every event declares its epistemic status before hashing and signing.
                  </p>
                  <div className="mt-4 divide-y divide-[#F6F0E4]/15">
                    {EPISTEMIC_CLASSES.map((item) => (
                      <div key={item.name} className="py-3 grid grid-cols-1 sm:grid-cols-12 gap-2">
                        <span className="sm:col-span-4 font-mono text-xs font-semibold text-[#FF5412]">
                          {item.name}
                        </span>
                        <span className="sm:col-span-8 text-sm text-[#EBE2D0]">{item.summary}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="border border-[#F6F0E4]/20 p-6 bg-[#191919]">
                  <h3 className="font-display text-lg font-bold text-[#F6F0E4]">
                    Ethical &amp; Cryptographic Boundaries
                  </h3>
                  <ul className="mt-3 space-y-2 text-sm text-[#EBE2D0]">
                    <li>
                      • A SHA-256 hash proves an event has not changed since recording—it never
                      proves an external statement is factually true.
                    </li>
                    <li>
                      • Digital signatures distinguish actor signatures, application signatures,
                      platform receipt attestations, and sealed Merkle segment proofs.
                    </li>
                    <li>
                      • The platform never simulates angels, claims knowledge of the unseen, scores
                      moral worth, or operates as covert surveillance.
                    </li>
                  </ul>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Architecture & Evidence Vault Section */}
        <section id="architecture" className="max-w-7xl mx-auto px-6 py-16 lg:py-20">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
            <div className="lg:col-span-6">
              <p className="font-mono text-xs font-semibold text-[#FF5412]">
                03. Cloudflare-Native Architecture
              </p>
              <h2 className="mt-2 font-display text-3xl lg:text-4xl font-extrabold tracking-tight [text-wrap:balance]">
                Durable write sequencing, private R2 vaulting, and verified segment rotation.
              </h2>
              <p className="mt-3 text-base text-[#4A463F] leading-relaxed">
                Zero external Postgres, zero Redis, zero Kubernetes sprawl. Every layer maps cleanly
                to Cloudflare primitives with strict adapter boundaries.
              </p>

              <div className="mt-6 border-2 border-[#111111] bg-[#FAF7F0] divide-y-2 divide-[#111111]">
                {[
                  ['Workers + Hono', 'Versioned /v1 REST gateway, auth middleware, and OpenAPI 3.1 contract'],
                  ['Durable Objects (SQLite)', 'Single-writer per-stream ledger sequencing and transactional outbox'],
                  ['D1 Operational Database', 'Tenant-isolated models, dynamic records, ledger read-model indexes'],
                  ['R2 Evidence Vault', 'Content-addressed SHA-256 artifacts and sealed Merkle archive segments'],
                  ['Queues + DLQ + Workflows', 'Idempotent event fan-out, dead-letter recovery, human approval steps'],
                  ['Optional K2 Adapter', 'Explicitly non-authoritative beta mirror; platform runs 100% without it'],
                ].map(([layer, desc]) => (
                  <div key={layer} className="px-4 py-3 grid grid-cols-1 sm:grid-cols-12 gap-2">
                    <span className="sm:col-span-5 font-mono text-xs font-bold text-[#111111]">
                      {layer}
                    </span>
                    <span className="sm:col-span-7 text-xs text-[#4A463F] leading-relaxed">
                      {desc}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="lg:col-span-6">
              <div className="zine-shadow bg-[#FAF7F0]">
                <EditorialImage
                  src={VAULT_IMG}
                  alt="Editorial manga cutaway illustration of a brutalist concrete evidence vault with orange provenance threads"
                  aspectClass="aspect-[4/3]"
                  fallbackTitle="R2 Private Evidence Vault & Provenance Graph"
                />
                <div className="p-4 border-x-2 border-b-2 border-[#111111] flex items-center justify-between gap-4 text-xs font-mono">
                  <span className="inline-flex items-center gap-1.5 font-semibold">
                    <FileCheck2 className="w-4 h-4 text-[#FF5412]" />
                    Read-back verified before segment rotation
                  </span>
                  <span className="text-[#4A463F]">Opt-in retention only</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Developers & Code Explorer */}
        <section
          id="developers"
          className="bg-[#EBE2D0] border-y-2 border-[#111111] py-16 lg:py-20"
        >
          <div className="max-w-7xl mx-auto px-6">
            <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6">
              <div className="max-w-2xl">
                <p className="font-mono text-xs font-semibold text-[#FF5412]">
                  04. Developer Experience
                </p>
                <h2 className="mt-2 font-display text-3xl lg:text-4xl font-extrabold tracking-tight">
                  Versioned REST, first-party TypeScript SDK, and verification CLI.
                </h2>
              </div>
              <div className="flex items-center gap-3">
                <a
                  href="/v1/openapi.json"
                  target="_blank"
                  rel="noreferrer"
                  className="px-4 py-2 text-xs font-mono font-semibold bg-[#FAF7F0] text-[#111111] border-2 border-[#111111] hover:bg-[#FFD426] transition-colors whitespace-nowrap shrink-0"
                >
                  OpenAPI 3.1 JSON
                </a>
                <button
                  type="button"
                  onClick={onOpenConsole}
                  className="px-4 py-2 text-xs font-bold bg-[#111111] text-[#F6F0E4] border-2 border-[#111111] hover:bg-[#FF5412] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Launch API Explorer
                </button>
              </div>
            </div>

            <div className="mt-8 border-2 border-[#111111] bg-[#111111] text-[#F6F0E4] zine-shadow overflow-hidden max-w-full">
              <div className="flex flex-wrap items-center justify-between px-4 py-3 border-b border-[#F6F0E4]/20 gap-3">
                <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Code examples">
                  {(
                    [
                      ['sdk', 'TypeScript SDK'],
                      ['rest', 'REST /v1'],
                      ['cli', 'CLI Verify'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      aria-selected={codeTab === id}
                      onClick={() => setCodeTab(id)}
                      className={`px-2.5 py-1.5 text-xs font-mono font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        codeTab === id
                          ? 'bg-[#FFD426] text-[#111111]'
                          : 'text-[#EBE2D0] hover:text-[#FFD426]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={handleCopy}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-mono text-[#EBE2D0] hover:text-[#FFD426] cursor-pointer whitespace-nowrap shrink-0"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-[#FFD426]" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </div>
              <pre className="p-5 overflow-x-auto max-w-full text-xs sm:text-sm font-mono leading-relaxed text-[#F6F0E4]">
                <code>{CODE_SNIPPETS[codeTab]}</code>
              </pre>
            </div>
          </div>
        </section>

        {/* Documentation Library Index */}
        <section id="docs" className="max-w-7xl mx-auto px-6 py-16 lg:py-20">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div>
              <p className="font-mono text-xs font-semibold text-[#FF5412]">
                05. Documentation &amp; Governance
              </p>
              <h2 className="mt-2 font-display text-3xl font-extrabold tracking-tight">
                Specs, ADRs, and deployment runbooks in-repo.
              </h2>
            </div>
            <button
              type="button"
              onClick={onOpenConsole}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-bold bg-[#FF5412] text-[#FFFFFF] border-2 border-[#111111] zine-shadow-sm hover:bg-[#D93F04] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Terminal className="w-4 h-4" />
              Enter Control Room
            </button>
          </div>

          <div className="mt-8 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {DOC_INDEX.map((doc) => (
              <div
                key={doc.file}
                className="bg-[#FAF7F0] border-2 border-[#111111] p-5 flex flex-col justify-between"
              >
                <div>
                  <p className="font-mono text-xs text-[#FF5412] font-semibold flex items-center gap-1.5">
                    <BookOpen className="w-3.5 h-3.5" />
                    {doc.file}
                  </p>
                  <h3 className="mt-2 font-display text-lg font-bold text-[#111111]">
                    {doc.title}
                  </h3>
                  <p className="mt-1.5 text-sm text-[#4A463F] leading-relaxed">{doc.desc}</p>
                </div>
              </div>
            ))}
          </div>
        </section>
      </main>

      {/* Quiet Editorial Footer */}
      <footer className="bg-[#111111] text-[#F6F0E4] border-t-2 border-[#111111]">
        <div className="max-w-7xl mx-auto px-6 py-10 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
          <div>
            <p className="font-display text-xl font-extrabold">ROCK IT @ IT!</p>
            <p className="text-xs font-mono text-[#FFD426] mt-1">
              Every Act Leaves a Trace. · MOONWITNESS · THE WITNESS UNIVERSE
            </p>
            <p className="text-xs text-[#C8C0B2] mt-2">
              Build with courage. Record with integrity. Preserve with care. Verify with humility.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-6 text-xs font-mono text-[#EBE2D0]">
            <a href="#platform" className="hover:text-[#FFD426]">
              Platform
            </a>
            <a href="#ledger" className="hover:text-[#FFD426]">
              Ledger
            </a>
            <a href="#architecture" className="hover:text-[#FFD426]">
              Architecture
            </a>
            <a href="/v1/health" target="_blank" rel="noreferrer" className="hover:text-[#FFD426]">
              Health JSON
            </a>
            <button
              type="button"
              onClick={onOpenConsole}
              className="text-[#FFD426] font-bold hover:underline cursor-pointer"
            >
              Open Console
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
