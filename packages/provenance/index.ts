/**
 * ROCK IT @ IT! — Provenance & Relationship Engine
 * Tracks sources, actors, entities, typed relationships, evidence attribution,
 * correction history, and timeline reconstruction. Derived records are explicitly tagged.
 */
import crypto from 'node:crypto';
import type {
  LedgerEvent,
  PlatformRepositories,
  ProjectScope,
  ProvenanceEntity,
  ProvenanceRelation,
} from '../contracts';

export class ProvenanceError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export class ProvenanceEngine {
  constructor(private readonly repo: PlatformRepositories) {}

  async createEntity(
    workspaceId: string,
    projectId: string,
    input: {
      kind: ProvenanceEntity['kind'];
      name: string;
      external_ref?: string;
      is_derived?: boolean;
      metadata?: Record<string, unknown>;
    }
  ): Promise<ProvenanceEntity> {
    const name = input.name.trim();
    if (!name) throw new ProvenanceError(400, 'INVALID_NAME', 'Entity name is required.');
    const entity: ProvenanceEntity = {
      entity_id: `ent_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
      workspace_id: workspaceId,
      project_id: projectId,
      kind: input.kind,
      name,
      external_ref: (input.external_ref ?? '').trim(),
      is_derived: Boolean(input.is_derived),
      metadata: input.metadata ?? {},
      created_at: new Date().toISOString(),
    };
    await this.repo.transactions.createProvenanceEntity(entity);
    return entity;
  }

  private async assertRelationResources(
    scope: ProjectScope,
    input: { from_id: string; to_id: string; evidence_id?: string | null; event_id?: string | null }
  ): Promise<void> {
    const eventIdsToCheck = [
      ...new Set([input.from_id, input.to_id, input.event_id].filter((id): id is string => Boolean(id))),
    ];
    const evidenceIdsToCheck = [
      ...new Set([input.from_id, input.to_id, input.evidence_id].filter((id): id is string => Boolean(id))),
    ];
    const [entities, events, evidence] = await Promise.all([
      this.repo.provenance.listEntities(scope),
      Promise.all(eventIdsToCheck.map((id) => this.repo.ledger.getEvent(scope, id))),
      Promise.all(evidenceIdsToCheck.map((id) => this.repo.evidence.getEvidence(scope, id))),
    ]);

    const entityIds = new Set(entities.map((entity) => entity.entity_id));
    const eventIds = new Set(events.flatMap((event) => (event ? [event.event_id] : [])));
    const evidenceIds = new Set(evidence.flatMap((item) => (item ? [item.evidence_id] : [])));
    const resourceIds = new Set([...entityIds, ...eventIds, ...evidenceIds]);

    for (const id of [input.from_id, input.to_id]) {
      if (!resourceIds.has(id)) {
        throw new ProvenanceError(404, 'RESOURCE_NOT_FOUND', 'Relation endpoint not found in this project.');
      }
    }
    if (input.event_id && !eventIds.has(input.event_id)) {
      throw new ProvenanceError(404, 'EVENT_NOT_FOUND', 'Relation event not found in this project.');
    }
    if (input.evidence_id && !evidenceIds.has(input.evidence_id)) {
      throw new ProvenanceError(404, 'EVIDENCE_NOT_FOUND', 'Relation evidence not found in this project.');
    }
  }

  async createRelation(
    workspaceId: string,
    projectId: string,
    input: {
      from_id: string;
      to_id: string;
      relation_type: ProvenanceRelation['relation_type'];
      evidence_id?: string | null;
      event_id?: string | null;
      is_derived?: boolean;
    }
  ): Promise<ProvenanceRelation> {
    if (!input.from_id || !input.to_id) {
      throw new ProvenanceError(400, 'INVALID_RELATION', 'from_id and to_id are required.');
    }
    const scope = { workspace_id: workspaceId, project_id: projectId };
    await this.assertRelationResources(scope, input);
    const relation: ProvenanceRelation = {
      relation_id: `rel_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
      workspace_id: workspaceId,
      project_id: projectId,
      from_id: input.from_id,
      to_id: input.to_id,
      relation_type: input.relation_type,
      evidence_id: input.evidence_id ?? null,
      event_id: input.event_id ?? null,
      is_derived: Boolean(input.is_derived),
      created_at: new Date().toISOString(),
    };
    await this.repo.transactions.createProvenanceRelation(relation);
    return relation;
  }

  async getGraph(workspaceId: string, projectId: string): Promise<{
    entities: ProvenanceEntity[];
    relations: ProvenanceRelation[];
    correction_chains: Array<{
      original_event_id: string;
      correction_event_id: string;
      stream_id: string;
      recorded_at: string;
      reason: string;
    }>;
    timeline: Array<{
      id: string;
      kind: 'event' | 'evidence' | 'entity';
      timestamp: string;
      label: string;
      classification?: string;
      actor_id?: string;
      is_derived: boolean;
    }>;
  }> {
    const scope = { workspace_id: workspaceId, project_id: projectId };
    const [entities, relations, events, evidence] = await Promise.all([
      this.repo.provenance.listEntities(scope),
      this.repo.provenance.listRelations(scope),
      this.repo.ledger.listEvents(scope),
      this.repo.evidence.listEvidence(scope),
    ]);

    const correctionChains = events
      .filter((e): e is LedgerEvent & { corrects_event_id: string } => Boolean(e.corrects_event_id))
      .map((e) => ({
        original_event_id: e.corrects_event_id,
        correction_event_id: e.event_id,
        stream_id: e.stream_id,
        recorded_at: e.recorded_at,
        reason:
          typeof e.payload.reason === 'string'
            ? e.payload.reason
            : typeof e.payload.summary === 'string'
              ? e.payload.summary
              : 'Correction appended',
      }));

    const timeline = [
      ...events.map((e) => ({
        id: e.event_id,
        kind: 'event' as const,
        timestamp: e.recorded_at,
        label: `${e.stream_id} #${e.sequence_number} · ${e.event_type}`,
        classification: e.classification,
        actor_id: e.actor_id,
        is_derived: e.classification === 'interpretation',
      })),
      ...evidence.map((ev) => ({
        id: ev.evidence_id,
        kind: 'evidence' as const,
        timestamp: ev.created_at,
        label: `Evidence · ${ev.filename} (${ev.sha256.slice(0, 12)})`,
        classification: ev.classification,
        actor_id: ev.uploaded_by,
        is_derived: false,
      })),
      ...entities.map((ent) => ({
        id: ent.entity_id,
        kind: 'entity' as const,
        timestamp: ent.created_at,
        label: `${ent.kind} · ${ent.name}`,
        is_derived: ent.is_derived,
      })),
    ].sort((a, b) => b.timestamp.localeCompare(a.timestamp));

    return {
      entities,
      relations,
      correction_chains: correctionChains,
      timeline,
    };
  }
}
