/**
 * ROCK IT @ IT! — Full-Stack Runtime Server (Port 3000)
 * Exposes versioned /v1/* REST API backed by modular domain engines,
 * strict server-side auth & tenant isolation, and Vite frontend middleware.
 */
import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import path from 'node:path';
import {
  AsyncStreamLockAdapter,
  FilePlatformRepository,
  LocalFileBlobAdapter,
  OptionalK2Adapter,
} from './packages/adapters/local';
import { AutomationError } from './packages/automation';
import type { AuthContext, MemberRole } from './packages/contracts';
import { PlatformError, RockItPlatform } from './packages/core';
import { EvidenceError } from './packages/evidence';
import { AuthError } from './packages/identity';
import { LedgerError } from './packages/ledger';
import { ModelError } from './packages/models';
import { buildOpenApiSpec } from './packages/openapi';
import { ProvenanceError } from './packages/provenance';

interface AuthedRequest extends Request {
  auth?: AuthContext;
}

function getParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? '' : value ?? '';
}

function handleError(err: unknown, res: Response): void {
  if (
    err instanceof AuthError ||
    err instanceof PlatformError ||
    err instanceof ModelError ||
    err instanceof LedgerError ||
    err instanceof EvidenceError ||
    err instanceof ProvenanceError ||
    err instanceof AutomationError
  ) {
    res.status(err.status).json({
      error: err.message,
      code: err.code,
      ...(err instanceof ModelError && err.details ? { details: err.details } : {}),
    });
    return;
  }
  const message = err instanceof Error ? err.message : 'Internal server error';
  res.status(500).json({ error: message, code: 'INTERNAL_ERROR' });
}

export function createPlatformApp(platform: RockItPlatform) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '8mb' }));

  const requireAuth = async (req: AuthedRequest, res: Response, next: NextFunction) => {
    try {
      const auth = await platform.identity.authenticateRequest(
        req.header('authorization') ?? undefined,
        req.header('x-api-key') ?? undefined
      );
      req.auth = auth;
      next();
    } catch (err) {
      handleError(err, res);
    }
  };

  // --- Public System & OpenAPI Routes ---
  app.get('/v1/health', (_req, res) => {
    res.json({
      product: 'ROCK IT @ IT!',
      tagline: 'Every Act Leaves a Trace.',
      universe: 'MOONWITNESS · THE WITNESS UNIVERSE',
      status: 'operational',
      contract_version: 'v1',
      active_signing_key_id: platform.keyRing.getActiveKeyId(),
      public_keys: platform.keyRing.listPublicKeys(),
      k2_adapter: {
        enabled: platform.k2.enabled,
        note: platform.k2.statusNote,
      },
      checked_at: new Date().toISOString(),
    });
  });

  app.get('/v1/openapi.json', (req, res) => {
    const origin = `${req.protocol}://${req.get('host')}`;
    res.json(buildOpenApiSpec(origin));
  });

  // --- Auth Routes ---
  app.get('/v1/auth/status', async (_req, res) => {
    try {
      res.json(await platform.identity.getBootstrapStatus());
    } catch (err) {
      handleError(err, res);
    }
  });

  app.post('/v1/auth/bootstrap', async (req, res) => {
    try {
      const result = await platform.identity.bootstrapAdmin({
        email: String(req.body?.email ?? ''),
        display_name: String(req.body?.display_name ?? ''),
        password: String(req.body?.password ?? ''),
      });
      res.status(201).json(result);
    } catch (err) {
      handleError(err, res);
    }
  });

  app.post('/v1/auth/register', async (req, res) => {
    try {
      const result = await platform.identity.register({
        email: String(req.body?.email ?? ''),
        display_name: String(req.body?.display_name ?? ''),
        password: String(req.body?.password ?? ''),
      });
      res.status(201).json(result);
    } catch (err) {
      handleError(err, res);
    }
  });

  app.post('/v1/auth/login', async (req, res) => {
    try {
      const result = await platform.identity.login({
        email: String(req.body?.email ?? ''),
        password: String(req.body?.password ?? ''),
      });
      res.json(result);
    } catch (err) {
      handleError(err, res);
    }
  });

  app.get('/v1/auth/me', requireAuth, async (req: AuthedRequest, res) => {
    res.json({ auth: req.auth });
  });

  // --- Workspaces & Projects ---
  app.get('/v1/workspaces', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const workspaces = await platform.identity.listAccessibleWorkspaces(req.auth!);
      res.json({ workspaces });
    } catch (err) {
      handleError(err, res);
    }
  });

  app.post('/v1/workspaces', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const workspace = await platform.createWorkspace(req.auth!, {
        slug: String(req.body?.slug ?? ''),
        name: String(req.body?.name ?? ''),
        description: String(req.body?.description ?? ''),
      });
      res.status(201).json({ workspace });
    } catch (err) {
      handleError(err, res);
    }
  });

  app.post('/v1/workspaces/:workspaceId/seed-sample', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const workspaceId = getParam(req.params.workspaceId);
      const project = await platform.seedSampleProject(req.auth!, workspaceId);
      res.status(201).json({ project });
    } catch (err) {
      handleError(err, res);
    }
  });

  app.get('/v1/workspaces/:workspaceId/projects', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const workspaceId = getParam(req.params.workspaceId);
      const projects = await platform.listProjects(req.auth!, workspaceId);
      res.json({ projects });
    } catch (err) {
      handleError(err, res);
    }
  });

  app.post('/v1/workspaces/:workspaceId/projects', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const workspaceId = getParam(req.params.workspaceId);
      const created = await platform.createProject(req.auth!, workspaceId, {
        slug: String(req.body?.slug ?? ''),
        name: String(req.body?.name ?? ''),
        description: String(req.body?.description ?? ''),
        ecosystem_app: String(req.body?.ecosystem_app ?? 'custom'),
      });
      res.status(201).json(created);
    } catch (err) {
      handleError(err, res);
    }
  });

  app.get(
    '/v1/workspaces/:workspaceId/projects/:projectId/environments',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const workspaceId = getParam(req.params.workspaceId);
        const projectId = getParam(req.params.projectId);
        const environments = await platform.listEnvironments(req.auth!, workspaceId, projectId);
        res.json({ environments });
      } catch (err) {
        handleError(err, res);
      }
    }
  );

  // --- Identity & API Keys ---
  app.get('/v1/workspaces/:workspaceId/api-keys', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const workspaceId = getParam(req.params.workspaceId);
      const keys = await platform.identity.listApiKeys(req.auth!, workspaceId);
      res.json({ api_keys: keys });
    } catch (err) {
      handleError(err, res);
    }
  });

  app.post('/v1/workspaces/:workspaceId/api-keys', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const workspaceId = getParam(req.params.workspaceId);
      const created = await platform.identity.createApiKey(req.auth!, {
        workspace_id: workspaceId,
        project_id: req.body?.project_id ?? null,
        name: String(req.body?.name ?? ''),
        role: (req.body?.role ?? 'builder') as MemberRole,
        scopes: Array.isArray(req.body?.scopes) ? req.body.scopes : undefined,
        rotated_from_id: req.body?.rotated_from_id ?? null,
      });
      const { key_hash: _hidden, ...safeMeta } = created.api_key;
      res.status(201).json({ api_key: safeMeta, secret_key: created.secret_key });
    } catch (err) {
      handleError(err, res);
    }
  });

  app.delete(
    '/v1/workspaces/:workspaceId/api-keys/:apiKeyId',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const workspaceId = getParam(req.params.workspaceId);
        const apiKeyId = getParam(req.params.apiKeyId);
        const revoked = await platform.identity.revokeApiKey(req.auth!, workspaceId, apiKeyId);
        const { key_hash: _hidden, ...safeMeta } = revoked;
        res.json({ api_key: safeMeta });
      } catch (err) {
        handleError(err, res);
      }
    }
  );

  app.post('/v1/workspaces/:workspaceId/signing-keys/rotate', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const workspaceId = getParam(req.params.workspaceId);
      await platform.identity.requireWorkspaceAccess(req.auth!, workspaceId, 'owner');
      const rotated = platform.keyRing.rotateKey();
      await platform.identity.recordAudit({
        workspace_id: workspaceId,
        project_id: null,
        actor_id: req.auth!.actor_id,
        action: 'signing_key.rotate',
        resource_type: 'signing_key',
        resource_id: rotated.key_id,
        outcome: 'allowed',
        detail: `Rotated active Ed25519 ledger signing key to ${rotated.key_id}`,
      });
      res.status(201).json({ key: rotated, public_keys: platform.keyRing.listPublicKeys() });
    } catch (err) {
      handleError(err, res);
    }
  });

  // --- Model Studio & Dynamic CRUD ---
  app.get(
    '/v1/workspaces/:workspaceId/projects/:projectId/models',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const workspaceId = getParam(req.params.workspaceId);
        const projectId = getParam(req.params.projectId);
        await platform.identity.requireWorkspaceAccess(req.auth!, workspaceId, 'viewer', projectId);
        const [models, migrations] = await Promise.all([
          platform.models.listModels(workspaceId, projectId),
          platform.models.listMigrations(workspaceId, projectId),
        ]);
        res.json({ models, migrations });
      } catch (err) {
        handleError(err, res);
      }
    }
  );

  app.get(
    '/v1/workspaces/:workspaceId/projects/:projectId/models/export',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const workspaceId = getParam(req.params.workspaceId);
        const projectId = getParam(req.params.projectId);
        await platform.identity.requireWorkspaceAccess(req.auth!, workspaceId, 'viewer', projectId);
        res.json(await platform.models.exportProjectSchema(workspaceId, projectId));
      } catch (err) {
        handleError(err, res);
      }
    }
  );

  app.post(
    '/v1/workspaces/:workspaceId/projects/:projectId/models/import',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const workspaceId = getParam(req.params.workspaceId);
        const projectId = getParam(req.params.projectId);
        await platform.identity.requireWorkspaceAccess(req.auth!, workspaceId, 'admin', projectId);
        const result = await platform.models.importProjectSchema(
          workspaceId,
          projectId,
          req.auth!.actor_id,
          req.body
        );
        res.status(201).json(result);
      } catch (err) {
        handleError(err, res);
      }
    }
  );

  app.post(
    '/v1/workspaces/:workspaceId/projects/:projectId/models',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const workspaceId = getParam(req.params.workspaceId);
        const projectId = getParam(req.params.projectId);
        await platform.identity.requireWorkspaceAccess(req.auth!, workspaceId, 'builder', projectId);
        const created = await platform.models.createModel(workspaceId, projectId, req.auth!.actor_id, {
          slug: String(req.body?.slug ?? ''),
          name: String(req.body?.name ?? ''),
          description: String(req.body?.description ?? ''),
          fields: req.body?.fields ?? [],
          indexes: req.body?.indexes ?? [],
          permissions: req.body?.permissions,
        });
        res.status(201).json(created);
      } catch (err) {
        handleError(err, res);
      }
    }
  );

  app.get(
    '/v1/workspaces/:workspaceId/projects/:projectId/records/:modelSlug',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const workspaceId = getParam(req.params.workspaceId);
        const projectId = getParam(req.params.projectId);
        const modelSlug = getParam(req.params.modelSlug);
        const role = await platform.identity.requireWorkspaceAccess(
          req.auth!,
          workspaceId,
          'viewer',
          projectId
        );
        const result = await platform.models.queryRecords(workspaceId, projectId, modelSlug, role, {
          sort_by: typeof req.query.sort_by === 'string' ? req.query.sort_by : undefined,
          sort_dir: req.query.sort_dir === 'asc' ? 'asc' : 'desc',
          limit: req.query.limit ? Number(req.query.limit) : 50,
          offset: req.query.offset ? Number(req.query.offset) : 0,
        });
        res.json(result);
      } catch (err) {
        handleError(err, res);
      }
    }
  );

  app.post(
    '/v1/workspaces/:workspaceId/projects/:projectId/records/:modelSlug',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const workspaceId = getParam(req.params.workspaceId);
        const projectId = getParam(req.params.projectId);
        const modelSlug = getParam(req.params.modelSlug);
        const role = await platform.identity.requireWorkspaceAccess(
          req.auth!,
          workspaceId,
          'builder',
          projectId
        );
        const record = await platform.models.createRecord(
          workspaceId,
          projectId,
          modelSlug,
          req.auth!.actor_id,
          role,
          req.body?.data ?? {}
        );
        res.status(201).json({ record });
      } catch (err) {
        handleError(err, res);
      }
    }
  );

  app.delete(
    '/v1/workspaces/:workspaceId/projects/:projectId/records/:modelSlug/:recordId',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const workspaceId = getParam(req.params.workspaceId);
        const projectId = getParam(req.params.projectId);
        const modelSlug = getParam(req.params.modelSlug);
        const recordId = getParam(req.params.recordId);
        const role = await platform.identity.requireWorkspaceAccess(
          req.auth!,
          workspaceId,
          'admin',
          projectId
        );
        await platform.models.deleteRecord(workspaceId, projectId, modelSlug, recordId, role);
        res.json({ deleted: true, record_id: recordId });
      } catch (err) {
        handleError(err, res);
      }
    }
  );

  // --- Raqib–Atid Cryptographic Ledger ---
  app.get(
    '/v1/workspaces/:workspaceId/projects/:projectId/ledger/streams',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const workspaceId = getParam(req.params.workspaceId);
        const projectId = getParam(req.params.projectId);
        await platform.identity.requireWorkspaceAccess(req.auth!, workspaceId, 'viewer', projectId);
        const [streams, segments] = await Promise.all([
          platform.ledger.listStreams(workspaceId, projectId),
          platform.ledger.listSegments(workspaceId, projectId),
        ]);
        res.json({ streams, segments });
      } catch (err) {
        handleError(err, res);
      }
    }
  );

  app.get(
    '/v1/workspaces/:workspaceId/projects/:projectId/ledger/events',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const workspaceId = getParam(req.params.workspaceId);
        const projectId = getParam(req.params.projectId);
        await platform.identity.requireWorkspaceAccess(req.auth!, workspaceId, 'viewer', projectId);
        const events = await platform.ledger.listEvents(workspaceId, projectId, {
          stream_id: typeof req.query.stream_id === 'string' ? req.query.stream_id : undefined,
          classification:
            typeof req.query.classification === 'string' ? req.query.classification : undefined,
        });
        res.json({ events });
      } catch (err) {
        handleError(err, res);
      }
    }
  );

  app.post(
    '/v1/workspaces/:workspaceId/projects/:projectId/ledger/events',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const workspaceId = getParam(req.params.workspaceId);
        const projectId = getParam(req.params.projectId);
        await platform.identity.requireWorkspaceAccess(req.auth!, workspaceId, 'builder', projectId);
        const result = await platform.ledger.appendEvent({
          tenant_id: workspaceId,
          project_id: projectId,
          stream_id: String(req.body?.stream_id ?? ''),
          event_type: String(req.body?.event_type ?? ''),
          actor_id: req.auth!.actor_id,
          source: String(req.body?.source ?? 'console-api'),
          occurred_at: typeof req.body?.occurred_at === 'string' ? req.body.occurred_at : undefined,
          classification: req.body?.classification,
          schema_version:
            typeof req.body?.schema_version === 'string' ? req.body.schema_version : '1.0.0',
          idempotency_key:
            typeof req.body?.idempotency_key === 'string' ? req.body.idempotency_key : undefined,
          payload: req.body?.payload ?? {},
          evidence_references: Array.isArray(req.body?.evidence_references)
            ? req.body.evidence_references
            : [],
          corrects_event_id:
            typeof req.body?.corrects_event_id === 'string' ? req.body.corrects_event_id : null,
        });
        res.status(result.idempotent_replay ? 200 : 201).json(result);
      } catch (err) {
        handleError(err, res);
      }
    }
  );

  // Explicit append-only immutability enforcement on REST routes
  app.patch(
    '/v1/workspaces/:workspaceId/projects/:projectId/ledger/events/:eventId',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        platform.ledger.refuseEventMutation(getParam(req.params.eventId), 'update');
      } catch (err) {
        handleError(err, res);
      }
    }
  );

  app.delete(
    '/v1/workspaces/:workspaceId/projects/:projectId/ledger/events/:eventId',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        platform.ledger.refuseEventMutation(getParam(req.params.eventId), 'delete');
      } catch (err) {
        handleError(err, res);
      }
    }
  );

  app.get(
    '/v1/workspaces/:workspaceId/projects/:projectId/ledger/streams/:streamId/verify',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const workspaceId = getParam(req.params.workspaceId);
        const projectId = getParam(req.params.projectId);
        const streamId = getParam(req.params.streamId);
        await platform.identity.requireWorkspaceAccess(req.auth!, workspaceId, 'viewer', projectId);
        const report = await platform.ledger.verifyStream(workspaceId, projectId, streamId);
        res.json({ report });
      } catch (err) {
        handleError(err, res);
      }
    }
  );

  app.post(
    '/v1/workspaces/:workspaceId/projects/:projectId/ledger/streams/:streamId/seal',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const workspaceId = getParam(req.params.workspaceId);
        const projectId = getParam(req.params.projectId);
        const streamId = getParam(req.params.streamId);
        await platform.identity.requireWorkspaceAccess(req.auth!, workspaceId, 'admin', projectId);
        const manifest = await platform.ledger.sealSegment(workspaceId, projectId, streamId);
        res.status(201).json({ segment: manifest });
      } catch (err) {
        handleError(err, res);
      }
    }
  );

  app.get(
    '/v1/workspaces/:workspaceId/projects/:projectId/ledger/segments/:segmentId/verify',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const workspaceId = getParam(req.params.workspaceId);
        const projectId = getParam(req.params.projectId);
        const segmentId = getParam(req.params.segmentId);
        await platform.identity.requireWorkspaceAccess(req.auth!, workspaceId, 'viewer', projectId);
        const verification = await platform.ledger.verifySegment(workspaceId, projectId, segmentId);
        res.json(verification);
      } catch (err) {
        handleError(err, res);
      }
    }
  );

  // --- Evidence Vault ---
  app.get(
    '/v1/workspaces/:workspaceId/projects/:projectId/evidence',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const workspaceId = getParam(req.params.workspaceId);
        const projectId = getParam(req.params.projectId);
        await platform.identity.requireWorkspaceAccess(req.auth!, workspaceId, 'viewer', projectId);
        const evidence = await platform.evidence.listEvidence(workspaceId, projectId);
        res.json({ evidence });
      } catch (err) {
        handleError(err, res);
      }
    }
  );

  app.post(
    '/v1/workspaces/:workspaceId/projects/:projectId/evidence',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const workspaceId = getParam(req.params.workspaceId);
        const projectId = getParam(req.params.projectId);
        await platform.identity.requireWorkspaceAccess(req.auth!, workspaceId, 'builder', projectId);
        const evidence = await platform.evidence.uploadEvidence(
          workspaceId,
          projectId,
          req.auth!.actor_id,
          {
            filename: String(req.body?.filename ?? ''),
            content_type: typeof req.body?.content_type === 'string' ? req.body.content_type : undefined,
            content_base64: String(req.body?.content_base64 ?? ''),
            retention_policy: req.body?.retention_policy,
            classification: req.body?.classification,
            description: typeof req.body?.description === 'string' ? req.body.description : '',
          }
        );
        res.status(201).json({ evidence });
      } catch (err) {
        handleError(err, res);
      }
    }
  );

  app.get(
    '/v1/workspaces/:workspaceId/projects/:projectId/evidence/:evidenceId/download',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const workspaceId = getParam(req.params.workspaceId);
        const projectId = getParam(req.params.projectId);
        const evidenceId = getParam(req.params.evidenceId);
        await platform.identity.requireWorkspaceAccess(req.auth!, workspaceId, 'viewer', projectId);
        const result = await platform.evidence.downloadEvidence(workspaceId, projectId, evidenceId);
        res.json({
          meta: result.meta,
          sha256_verified: result.sha256_verified,
          content_base64: Buffer.from(result.bytes).toString('base64'),
        });
      } catch (err) {
        handleError(err, res);
      }
    }
  );

  // --- Provenance Graph ---
  app.get(
    '/v1/workspaces/:workspaceId/projects/:projectId/provenance',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const workspaceId = getParam(req.params.workspaceId);
        const projectId = getParam(req.params.projectId);
        await platform.identity.requireWorkspaceAccess(req.auth!, workspaceId, 'viewer', projectId);
        res.json(await platform.provenance.getGraph(workspaceId, projectId));
      } catch (err) {
        handleError(err, res);
      }
    }
  );

  app.post(
    '/v1/workspaces/:workspaceId/projects/:projectId/provenance/entities',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const workspaceId = getParam(req.params.workspaceId);
        const projectId = getParam(req.params.projectId);
        await platform.identity.requireWorkspaceAccess(req.auth!, workspaceId, 'builder', projectId);
        const entity = await platform.provenance.createEntity(workspaceId, projectId, {
          kind: req.body?.kind ?? 'subject',
          name: String(req.body?.name ?? ''),
          external_ref: String(req.body?.external_ref ?? ''),
          is_derived: Boolean(req.body?.is_derived),
          metadata: req.body?.metadata ?? {},
        });
        res.status(201).json({ entity });
      } catch (err) {
        handleError(err, res);
      }
    }
  );

  app.post(
    '/v1/workspaces/:workspaceId/projects/:projectId/provenance/relations',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const workspaceId = getParam(req.params.workspaceId);
        const projectId = getParam(req.params.projectId);
        await platform.identity.requireWorkspaceAccess(req.auth!, workspaceId, 'builder', projectId);
        const relation = await platform.provenance.createRelation(workspaceId, projectId, {
          from_id: String(req.body?.from_id ?? ''),
          to_id: String(req.body?.to_id ?? ''),
          relation_type: req.body?.relation_type ?? 'cites_evidence',
          evidence_id: req.body?.evidence_id ?? null,
          event_id: req.body?.event_id ?? null,
          is_derived: Boolean(req.body?.is_derived),
        });
        res.status(201).json({ relation });
      } catch (err) {
        handleError(err, res);
      }
    }
  );

  // --- Automation: Webhooks, Outbox/DLQ, Workflows ---
  app.get(
    '/v1/workspaces/:workspaceId/projects/:projectId/webhooks',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const workspaceId = getParam(req.params.workspaceId);
        const projectId = getParam(req.params.projectId);
        await platform.identity.requireWorkspaceAccess(req.auth!, workspaceId, 'viewer', projectId);
        const [webhooks, outboxJobs] = await Promise.all([
          platform.automation.listWebhooks(workspaceId, projectId),
          platform.automation.listOutboxJobs(workspaceId, projectId),
        ]);
        res.json({ webhooks, outbox_jobs: outboxJobs });
      } catch (err) {
        handleError(err, res);
      }
    }
  );

  app.post(
    '/v1/workspaces/:workspaceId/projects/:projectId/webhooks',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const workspaceId = getParam(req.params.workspaceId);
        const projectId = getParam(req.params.projectId);
        await platform.identity.requireWorkspaceAccess(req.auth!, workspaceId, 'admin', projectId);
        const webhook = await platform.automation.createWebhook(workspaceId, projectId, {
          name: String(req.body?.name ?? ''),
          target_url: String(req.body?.target_url ?? ''),
          event_types: Array.isArray(req.body?.event_types) ? req.body.event_types : ['*'],
          max_retries: req.body?.max_retries ? Number(req.body.max_retries) : 3,
        });
        res.status(201).json({ webhook });
      } catch (err) {
        handleError(err, res);
      }
    }
  );

  app.delete(
    '/v1/workspaces/:workspaceId/projects/:projectId/webhooks/:webhookId',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const workspaceId = getParam(req.params.workspaceId);
        const projectId = getParam(req.params.projectId);
        const webhookId = getParam(req.params.webhookId);
        await platform.identity.requireWorkspaceAccess(req.auth!, workspaceId, 'admin', projectId);
        await platform.automation.deleteWebhook(workspaceId, projectId, webhookId);
        res.json({ deleted: true });
      } catch (err) {
        handleError(err, res);
      }
    }
  );

  app.post(
    '/v1/workspaces/:workspaceId/projects/:projectId/outbox/:jobId/replay',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const workspaceId = getParam(req.params.workspaceId);
        const projectId = getParam(req.params.projectId);
        const jobId = getParam(req.params.jobId);
        await platform.identity.requireWorkspaceAccess(req.auth!, workspaceId, 'admin', projectId);
        const job = await platform.automation.replayDeadLetterJob(workspaceId, projectId, jobId);
        res.json({ job });
      } catch (err) {
        handleError(err, res);
      }
    }
  );

  app.get(
    '/v1/workspaces/:workspaceId/projects/:projectId/workflows',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const workspaceId = getParam(req.params.workspaceId);
        const projectId = getParam(req.params.projectId);
        await platform.identity.requireWorkspaceAccess(req.auth!, workspaceId, 'viewer', projectId);
        res.json({ workflows: await platform.automation.listWorkflows(workspaceId, projectId) });
      } catch (err) {
        handleError(err, res);
      }
    }
  );

  app.post(
    '/v1/workspaces/:workspaceId/projects/:projectId/workflows',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const workspaceId = getParam(req.params.workspaceId);
        const projectId = getParam(req.params.projectId);
        await platform.identity.requireWorkspaceAccess(req.auth!, workspaceId, 'builder', projectId);
        const workflow = await platform.automation.createWorkflow(workspaceId, projectId, {
          name: String(req.body?.name ?? ''),
          trigger_event_id: req.body?.trigger_event_id ?? null,
          approval_label: req.body?.approval_label,
        });
        res.status(201).json({ workflow });
      } catch (err) {
        handleError(err, res);
      }
    }
  );

  app.post(
    '/v1/workspaces/:workspaceId/projects/:projectId/workflows/:workflowId/decision',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const workspaceId = getParam(req.params.workspaceId);
        const projectId = getParam(req.params.projectId);
        const workflowId = getParam(req.params.workflowId);
        await platform.identity.requireWorkspaceAccess(req.auth!, workspaceId, 'admin', projectId);
        const decision = req.body?.decision === 'rejected' ? 'rejected' : 'approved';
        const workflow = await platform.automation.decideWorkflowStep(
          workspaceId,
          projectId,
          workflowId,
          req.auth!.actor_id,
          decision,
          typeof req.body?.note === 'string' ? req.body.note : undefined
        );
        res.json({ workflow });
      } catch (err) {
        handleError(err, res);
      }
    }
  );

  // --- Observatory: Authoritative Analytics & Audit Logs ---
  app.get(
    '/v1/workspaces/:workspaceId/projects/:projectId/analytics',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const workspaceId = getParam(req.params.workspaceId);
        const projectId = getParam(req.params.projectId);
        const analytics = await platform.getProjectAnalytics(req.auth!, workspaceId, projectId);
        res.json(analytics);
      } catch (err) {
        handleError(err, res);
      }
    }
  );

  app.get('/v1/workspaces/:workspaceId/audit-logs', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const workspaceId = getParam(req.params.workspaceId);
      await platform.identity.requireWorkspaceAccess(req.auth!, workspaceId, 'auditor');
      const firstPage = await platform.repo.audit.listAuditLogs(
        { workspace_id: workspaceId },
        { limit: 100, offset: 0 }
      );
      const latestPage =
        firstPage.total > firstPage.limit
          ? await platform.repo.audit.listAuditLogs(
              { workspace_id: workspaceId },
              { limit: firstPage.limit, offset: firstPage.total - firstPage.limit }
            )
          : firstPage;
      res.json({ logs: [...latestPage.items].reverse() });
    } catch (err) {
      handleError(err, res);
    }
  });

  return app;
}

async function startServer() {
  const dataDir = path.resolve(process.cwd(), 'data');
  const repo = new FilePlatformRepository(path.join(dataDir, 'rockit-state.json'));
  const blobAdapter = new LocalFileBlobAdapter(path.join(dataDir, 'vault'));
  const streamLock = new AsyncStreamLockAdapter();
  const k2Adapter = new OptionalK2Adapter();

  const platform = new RockItPlatform(repo, blobAdapter, streamLock, k2Adapter);
  const app = createPlatformApp(platform);

  const PORT = Number(process.env.PORT ?? 3000);
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ROCK IT @ IT! server listening on http://0.0.0.0:${PORT}`);
  });
}

// Only bind HTTP port when invoked directly as entrypoint
const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve('server.ts');

if (invokedDirectly) {
  startServer().catch((err) => {
    console.error('Failed to start ROCK IT @ IT! server:', err);
    process.exit(1);
  });
}
