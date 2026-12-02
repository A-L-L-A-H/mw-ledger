/**
 * ROCK IT @ IT! — Core Platform Application Orchestrator
 * Combines Workspace/Project/Environment management with all domain engines.
 * Strictly decoupled from Cloudflare or Node HTTP transport details.
 */
import crypto from 'node:crypto';
import type {
  AuthContext,
  EnvironmentConfig,
  EvidenceBlobAdapter,
  K2Adapter,
  MemberRole,
  PlatformRepository,
  PlatformSnapshotState,
  Project,
  StreamLockAdapter,
  Workspace,
} from '../contracts';
import { AutomationEngine } from '../automation';
import { EvidenceEngine } from '../evidence';
import { AuthError, IdentityEngine } from '../identity';
import { Ed25519KeyRing } from '../integrity';
import { LedgerEngine } from '../ledger';
import { ModelEngine } from '../models';
import { ProvenanceEngine } from '../provenance';

export function createEmptyPlatformState(): PlatformSnapshotState {
  return {
    users: [],
    workspaces: [],
    memberships: [],
    projects: [],
    environments: [],
    api_keys: [],
    models: [],
    model_migrations: [],
    records: [],
    ledger_events: [],
    sealed_segments: [],
    evidence_objects: [],
    provenance_entities: [],
    provenance_relations: [],
    webhooks: [],
    outbox_jobs: [],
    workflows: [],
    audit_logs: [],
  };
}

export class PlatformError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,47}$/;

export class RockItPlatform {
  public readonly identity: IdentityEngine;
  public readonly models: ModelEngine;
  public readonly ledger: LedgerEngine;
  public readonly evidence: EvidenceEngine;
  public readonly provenance: ProvenanceEngine;
  public readonly automation: AutomationEngine;
  public readonly keyRing: Ed25519KeyRing;
  public readonly k2: K2Adapter;

  constructor(
    public readonly repo: PlatformRepository,
    public readonly blobAdapter: EvidenceBlobAdapter,
    public readonly streamLock: StreamLockAdapter,
    k2Adapter: K2Adapter,
    options?: {
      sessionSecret?: string;
      adminPasscode?: string;
      signingPrivateKeyPem?: string;
      signingKeyId?: string;
    }
  ) {
    this.k2 = k2Adapter;
    this.keyRing = new Ed25519KeyRing(
      options?.signingPrivateKeyPem ?? process.env.ROCKIT_SIGNING_PRIVATE_KEY_PEM,
      options?.signingKeyId ?? process.env.ROCKIT_SIGNING_KEY_ID ?? 'rkit-ed25519-v1'
    );
    this.identity = new IdentityEngine(repo, {
      sessionSecret: options?.sessionSecret,
      adminPasscode: options?.adminPasscode,
    });
    this.models = new ModelEngine(repo);
    this.evidence = new EvidenceEngine(repo, blobAdapter);
    this.provenance = new ProvenanceEngine(repo);
    this.automation = new AutomationEngine(repo);
    this.ledger = new LedgerEngine(
      repo,
      streamLock,
      this.keyRing,
      blobAdapter,
      k2Adapter,
      (ev) => this.automation.publishLedgerEvent(ev)
    );
  }

  createWorkspace(
    auth: AuthContext,
    input: { slug: string; name: string; description?: string }
  ): Workspace {
    if (auth.kind !== 'session') {
      throw new AuthError(403, 'SESSION_REQUIRED', 'Workspaces must be created by a signed-in user.');
    }
    const slug = input.slug.trim().toLowerCase();
    const name = input.name.trim();
    if (!SLUG_RE.test(slug)) {
      throw new PlatformError(400, 'INVALID_SLUG', 'Workspace slug must be 2–48 lowercase alphanumeric/hyphen characters.');
    }
    if (!name) throw new PlatformError(400, 'INVALID_NAME', 'Workspace name is required.');

    return this.repo.mutateState((state) => {
      if (state.workspaces.some((w) => w.slug === slug)) {
        throw new PlatformError(409, 'WORKSPACE_EXISTS', `Workspace slug '${slug}' is already taken.`);
      }
      const now = new Date().toISOString();
      const ws: Workspace = {
        workspace_id: `wks_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
        slug,
        name,
        description: (input.description ?? '').trim(),
        owner_user_id: auth.actor_id,
        created_at: now,
      };
      state.workspaces.push(ws);
      state.memberships.push({
        membership_id: `mem_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
        workspace_id: ws.workspace_id,
        user_id: auth.actor_id,
        role: 'owner',
        created_at: now,
      });
      return ws;
    });
  }

  addWorkspaceMember(
    auth: AuthContext,
    workspaceId: string,
    email: string,
    role: MemberRole
  ): { membership_id: string; user_id: string; role: MemberRole } {
    this.identity.requireWorkspaceAccess(auth, workspaceId, 'admin');
    const normalizedEmail = email.trim().toLowerCase();
    return this.repo.mutateState((state) => {
      const user = state.users.find((u) => u.email === normalizedEmail);
      if (!user) throw new PlatformError(404, 'USER_NOT_FOUND', `User '${normalizedEmail}' not found.`);
      const existing = state.memberships.find(
        (m) => m.workspace_id === workspaceId && m.user_id === user.user_id
      );
      if (existing) {
        existing.role = role;
        return { membership_id: existing.membership_id, user_id: user.user_id, role };
      }
      const mem = {
        membership_id: `mem_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
        workspace_id: workspaceId,
        user_id: user.user_id,
        role,
        created_at: new Date().toISOString(),
      };
      state.memberships.push(mem);
      return { membership_id: mem.membership_id, user_id: user.user_id, role };
    });
  }

  listProjects(auth: AuthContext, workspaceId: string): Project[] {
    this.identity.requireWorkspaceAccess(auth, workspaceId, 'viewer');
    const projects = this.repo.readState().projects.filter((p) => p.workspace_id === workspaceId);
    if (auth.kind === 'api_key' && auth.project_id) {
      return projects.filter((p) => p.project_id === auth.project_id);
    }
    return projects;
  }

  createProject(
    auth: AuthContext,
    workspaceId: string,
    input: { slug: string; name: string; description?: string; ecosystem_app?: string }
  ): { project: Project; environments: EnvironmentConfig[] } {
    this.identity.requireWorkspaceAccess(auth, workspaceId, 'admin');
    const slug = input.slug.trim().toLowerCase();
    const name = input.name.trim();
    if (!SLUG_RE.test(slug)) {
      throw new PlatformError(400, 'INVALID_SLUG', 'Project slug must be 2–48 lowercase alphanumeric/hyphen characters.');
    }
    if (!name) throw new PlatformError(400, 'INVALID_NAME', 'Project name is required.');

    return this.repo.mutateState((state) => {
      if (state.projects.some((p) => p.workspace_id === workspaceId && p.slug === slug)) {
        throw new PlatformError(409, 'PROJECT_EXISTS', `Project '${slug}' already exists in this workspace.`);
      }
      const now = new Date().toISOString();
      const project: Project = {
        project_id: `prj_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
        workspace_id: workspaceId,
        slug,
        name,
        description: (input.description ?? '').trim(),
        ecosystem_app: (input.ecosystem_app ?? 'custom').trim(),
        created_at: now,
      };
      state.projects.push(project);

      const envs: EnvironmentConfig[] = (['development', 'staging', 'production'] as const).map(
        (envName) => ({
          environment_id: `env_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
          project_id: project.project_id,
          workspace_id: workspaceId,
          name: envName,
          retention_days_default: envName === 'production' ? 365 : 30,
          signing_key_id: this.keyRing.getActiveKeyId(),
          k2_mirror_enabled: false,
          created_at: now,
        })
      );
      state.environments.push(...envs);
      return { project, environments: envs };
    });
  }

  listEnvironments(auth: AuthContext, workspaceId: string, projectId: string): EnvironmentConfig[] {
    this.identity.requireWorkspaceAccess(auth, workspaceId, 'viewer', projectId);
    return this.repo
      .readState()
      .environments.filter((e) => e.workspace_id === workspaceId && e.project_id === projectId);
  }

  /**
   * Authoritative analytics derived directly from stored state (never sampled, never fabricated).
   */
  getProjectAnalytics(auth: AuthContext, workspaceId: string, projectId: string) {
    this.identity.requireWorkspaceAccess(auth, workspaceId, 'viewer', projectId);
    const state = this.repo.readState();

    const models = state.models.filter(
      (m) => m.workspace_id === workspaceId && m.project_id === projectId
    );
    const records = state.records.filter(
      (r) => r.workspace_id === workspaceId && r.project_id === projectId
    );
    const events = state.ledger_events.filter(
      (e) => e.tenant_id === workspaceId && e.project_id === projectId
    );
    const segments = state.sealed_segments.filter(
      (s) => s.tenant_id === workspaceId && s.project_id === projectId
    );
    const evidence = state.evidence_objects.filter(
      (e) => e.workspace_id === workspaceId && e.project_id === projectId
    );
    const webhooks = state.webhooks.filter(
      (w) => w.workspace_id === workspaceId && w.project_id === projectId
    );
    const jobs = state.outbox_jobs.filter(
      (j) => j.workspace_id === workspaceId && j.project_id === projectId
    );
    const workflows = state.workflows.filter(
      (w) => w.workspace_id === workspaceId && w.project_id === projectId
    );
    const logs = state.audit_logs.filter(
      (l) => l.workspace_id === workspaceId && (!l.project_id || l.project_id === projectId)
    );

    const byClassification: Record<string, number> = {};
    const streams = new Set<string>();
    for (const ev of events) {
      streams.add(ev.stream_id);
      byClassification[ev.classification] = (byClassification[ev.classification] ?? 0) + 1;
    }

    const totalStorageBytes = evidence.reduce((sum, item) => sum + item.size_bytes, 0);

    return {
      authoritative: true,
      computed_at: new Date().toISOString(),
      counts: {
        models: models.length,
        records: records.length,
        streams: streams.size,
        ledger_events: events.length,
        sealed_segments: segments.length,
        evidence_objects: evidence.length,
        storage_bytes: totalStorageBytes,
        webhooks: webhooks.length,
        outbox_pending: jobs.filter((j) => j.status === 'pending' || j.status === 'retrying').length,
        outbox_delivered: jobs.filter((j) => j.status === 'delivered').length,
        outbox_dead_letter: jobs.filter((j) => j.status === 'dead_letter').length,
        workflows_pending_approval: workflows.filter((w) => w.status === 'pending_approval').length,
        audit_events: logs.length,
      },
      events_by_classification: byClassification,
      active_signing_key_id: this.keyRing.getActiveKeyId(),
      k2_adapter: {
        enabled: this.k2.enabled,
        note: this.k2.statusNote,
      },
    };
  }

  /**
   * Explicit opt-in sample project seeder (triggered only by user action, never fake telemetry).
   */
  async seedSampleProject(auth: AuthContext, workspaceId: string) {
    this.identity.requireWorkspaceAccess(auth, workspaceId, 'admin');
    const existing = this.listProjects(auth, workspaceId).find((p) => p.slug === 'moonwitness-field');
    const project =
      existing ??
      this.createProject(auth, workspaceId, {
        slug: 'moonwitness-field',
        name: 'MoonWitness Field Registry',
        description:
          'Reference vertical slice demonstrating typed models, R2-style evidence vaulting, and Raqib–Atid cryptographic ledger chains.',
        ecosystem_app: 'MoonWitness',
      }).project;

    const existingModels = this.models.listModels(workspaceId, project.project_id);
    if (!existingModels.some((m) => m.slug === 'field_report')) {
      this.models.createModel(workspaceId, project.project_id, auth.actor_id, {
        slug: 'field_report',
        name: 'Field Report',
        description: 'Structured witness observations and supply-chain custody filings.',
        fields: [
          { name: 'title', type: 'string', required: true, min_length: 3, max_length: 140 },
          { name: 'location', type: 'string', required: true },
          { name: 'epistemic_grade', type: 'enum', required: true, enum_values: ['observation', 'testimony', 'claim'] },
          { name: 'verified_attachments', type: 'number', required: false, min_value: 0 },
        ],
        indexes: [{ name: 'idx_location', fields: ['location'], unique: false }],
      });
    }

    const recList = this.models.queryRecords(workspaceId, project.project_id, 'field_report', 'admin');
    if (recList.total === 0) {
      this.models.createRecord(workspaceId, project.project_id, 'field_report', auth.actor_id, 'admin', {
        title: 'Container Seal Inspection — Berth 04',
        location: 'Tanjung Priok Terminal',
        epistemic_grade: 'observation',
        verified_attachments: 1,
      });
    }

    let evidenceObj = this.evidence.listEvidence(workspaceId, project.project_id)[0];
    if (!evidenceObj) {
      const sampleText = JSON.stringify(
        {
          document: 'Berth 04 Custody Checksheet',
          seal_number: 'MW-2026-8841',
          inspector_note: 'Outer tamper-evident band intact at 09:14 UTC.',
        },
        null,
        2
      );
      evidenceObj = await this.evidence.uploadEvidence(workspaceId, project.project_id, auth.actor_id, {
        filename: 'berth-04-checksheet.json',
        content_type: 'application/json',
        content_base64: Buffer.from(sampleText, 'utf8').toString('base64'),
        retention_policy: '90d',
        classification: 'observation',
        description: 'Signed inspection checksheet uploaded to the private Evidence Vault.',
      });
    }

    const existingEvents = this.ledger.listEvents(workspaceId, project.project_id, {
      stream_id: 'custody.berth-04',
    });
    if (existingEvents.length === 0) {
      const ev1 = await this.ledger.appendEvent({
        tenant_id: workspaceId,
        project_id: project.project_id,
        stream_id: 'custody.berth-04',
        event_type: 'custody.seal_inspected',
        actor_id: auth.actor_id,
        source: 'moonwitness-mobile-v1',
        classification: 'observation',
        idempotency_key: 'seed-custody-001',
        payload: {
          seal_number: 'MW-2026-8841',
          summary: 'Outer seal verified intact upon arrival at Berth 04.',
        },
        evidence_references: [evidenceObj.evidence_id],
      });

      const ev2 = await this.ledger.appendEvent({
        tenant_id: workspaceId,
        project_id: project.project_id,
        stream_id: 'custody.berth-04',
        event_type: 'custody.seal_clarification',
        actor_id: auth.actor_id,
        source: 'moonwitness-console',
        classification: 'correction',
        idempotency_key: 'seed-custody-002',
        corrects_event_id: ev1.event.event_id,
        payload: {
          reason: 'Clarified UTC offset on gate timestamp; original observation preserved verbatim.',
          gate_timestamp_utc: '2026-12-01T09:14:00Z',
        },
        evidence_references: [evidenceObj.evidence_id],
      });

      const entSource = this.provenance.createEntity(workspaceId, project.project_id, {
        kind: 'source',
        name: 'Berth 04 Gate Scanner',
        external_ref: 'sensor:priok-b04',
      });
      const entSubject = this.provenance.createEntity(workspaceId, project.project_id, {
        kind: 'subject',
        name: 'Shipment Seal MW-2026-8841',
        external_ref: 'seal:MW-2026-8841',
      });
      this.provenance.createRelation(workspaceId, project.project_id, {
        from_id: ev1.event.event_id,
        to_id: entSource.entity_id,
        relation_type: 'recorded_by',
        event_id: ev1.event.event_id,
        evidence_id: evidenceObj.evidence_id,
      });
      this.provenance.createRelation(workspaceId, project.project_id, {
        from_id: ev1.event.event_id,
        to_id: entSubject.entity_id,
        relation_type: 'applies_to',
        event_id: ev1.event.event_id,
        evidence_id: evidenceObj.evidence_id,
      });

      if (this.automation.listWorkflows(workspaceId, project.project_id).length === 0) {
        this.automation.createWorkflow(workspaceId, project.project_id, {
          name: 'Archive Berth 04 Checkpoint Segment',
          trigger_event_id: ev2.event.event_id,
          approval_label: 'Custody Auditor Sign-off',
        });
      }
    }

    return project;
  }
}
