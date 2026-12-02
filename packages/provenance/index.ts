/**
 * ROCK IT @ IT! — Provenance & Relationship Engine
 * Tracks sources, actors, entities, typed relationships, evidence attribution,
 * correction history, and timeline reconstruction. Derived records are explicitly tagged.
 */
import crypto from 'node:crypto';
import type {
  LedgerEvent,
  PlatformRepository,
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
  constructor(private readonly repo: PlatformRepository) {}

  createEntity(
    workspaceId: string,
    projectId: string,
    input: {
      kind: ProvenanceEntity['kind'];
      name: string;
      external_ref?: string;
      is_derived?: boolean;
      metadata?: Record<string, unknown>;
    }
  ): ProvenanceEntity {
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
    this.repo.mutateState((s) => s.provenance_entities.push(entity));
    return entity;
  }

  createRelation(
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
  ): ProvenanceRelation {
    if (!input.from_id || !input.to_id) {
      throw new ProvenanceError(400, 'INVALID_RELATION', 'from_id and to_id are required.');
    }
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
    this.repo.mutateState((s) => s.provenance_relations.push(relation));
    return relation;
  }

  getGraph(workspaceId: string, projectId: string): {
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
  } {
    const state = this.repo.readState();
    const entities = state.provenance_entities.filter(
      (e) => e.workspace_id === workspaceId && e.project_id === projectId
    );
    const relations = state.provenance_relations.filter(
      (r) => r.workspace_id === workspaceId && r.project_id === projectId
    );
    const events = state.ledger_events.filter(
      (e) => e.tenant_id === workspaceId && e.project_id === projectId
    );
    const evidence = state.evidence_objects.filter(
      (e) => e.workspace_id === workspaceId && e.project_id === projectId
    );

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
