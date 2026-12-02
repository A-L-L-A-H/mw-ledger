/**
 * ROCK IT @ IT! — Database Model Studio & Dynamic Data Engine
 * First-party typed model definitions, field validation, safe structured querying,
 * field-level permission filtering, schema versioning, migrations, and export/import.
 * Never exposes arbitrary user SQL.
 */
import crypto from 'node:crypto';
import type {
  DynamicRecord,
  MemberRole,
  ModelDefinition,
  ModelFieldDefinition,
  ModelIndexDefinition,
  ModelMigrationEntry,
  ModelPermissionPolicy,
  PlatformRepository,
} from '../contracts';
import { FIELD_TYPES } from '../contracts';

export class ModelError extends Error {
  status: number;
  code: string;
  details?: Record<string, string>;
  constructor(status: number, code: string, message: string, details?: Record<string, string>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const SLUG_RE = /^[a-z][a-z0-9_-]{1,47}$/;
const FIELD_RE = /^[a-z][a-z0-9_]{0,47}$/;

export const DEFAULT_MODEL_PERMISSIONS: ModelPermissionPolicy = {
  read: ['owner', 'admin', 'builder', 'auditor', 'viewer'],
  create: ['owner', 'admin', 'builder'],
  update: ['owner', 'admin', 'builder'],
  delete: ['owner', 'admin'],
};

export interface QueryFilter {
  field: string;
  op: 'eq' | 'neq' | 'contains' | 'gt' | 'lt';
  value: string | number | boolean;
}

export interface RecordQueryOptions {
  filters?: QueryFilter[];
  sort_by?: string;
  sort_dir?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}

export function validateFieldDefinitions(fields: ModelFieldDefinition[]): void {
  if (!Array.isArray(fields) || fields.length === 0) {
    throw new ModelError(400, 'FIELDS_REQUIRED', 'A model must define at least one field.');
  }
  const seen = new Set<string>();
  for (const field of fields) {
    if (!field.name || !FIELD_RE.test(field.name)) {
      throw new ModelError(
        400,
        'INVALID_FIELD_NAME',
        `Field name '${field.name}' must be lowercase alphanumeric/underscore starting with a letter.`
      );
    }
    if (seen.has(field.name)) {
      throw new ModelError(400, 'DUPLICATE_FIELD', `Duplicate field '${field.name}'.`);
    }
    seen.add(field.name);
    if (!FIELD_TYPES.includes(field.type)) {
      throw new ModelError(400, 'INVALID_FIELD_TYPE', `Unsupported field type '${field.type}'.`);
    }
    if (field.type === 'enum' && (!field.enum_values || field.enum_values.length === 0)) {
      throw new ModelError(
        400,
        'ENUM_VALUES_REQUIRED',
        `Enum field '${field.name}' must define at least one allowed value.`
      );
    }
    if (field.pattern) {
      try {
        new RegExp(field.pattern);
      } catch {
        throw new ModelError(400, 'INVALID_REGEX', `Field '${field.name}' has an invalid regex pattern.`);
      }
    }
  }
}

export function validateRecordData(
  model: ModelDefinition,
  data: Record<string, unknown>,
  existingRecords: DynamicRecord[],
  ignoreRecordId?: string
): Record<string, unknown> {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new ModelError(400, 'INVALID_PAYLOAD', 'Record data must be a JSON object.');
  }

  const errors: Record<string, string> = {};
  const cleaned: Record<string, unknown> = {};
  const definedFields = new Map(model.fields.map((f) => [f.name, f]));

  // Reject undeclared fields to keep schema strict
  for (const key of Object.keys(data)) {
    if (!definedFields.has(key)) {
      errors[key] = `Unknown field '${key}' is not declared on model '${model.slug}'.`;
    }
  }

  for (const field of model.fields) {
    const val = data[field.name];
    const isMissing = val === undefined || val === null || val === '';

    if (isMissing) {
      if (field.required) {
        errors[field.name] = `Field '${field.name}' is required.`;
      }
      continue;
    }

    switch (field.type) {
      case 'string':
      case 'relation': {
        if (typeof val !== 'string') {
          errors[field.name] = `Expected string for '${field.name}'.`;
          break;
        }
        if (field.min_length !== undefined && val.length < field.min_length) {
          errors[field.name] = `Minimum length is ${field.min_length}.`;
        }
        if (field.max_length !== undefined && val.length > field.max_length) {
          errors[field.name] = `Maximum length is ${field.max_length}.`;
        }
        if (field.pattern && !new RegExp(field.pattern).test(val)) {
          errors[field.name] = `Value does not match pattern ${field.pattern}.`;
        }
        cleaned[field.name] = val;
        break;
      }
      case 'number': {
        const num = typeof val === 'number' ? val : Number(val);
        if (Number.isNaN(num)) {
          errors[field.name] = `Expected numeric value for '${field.name}'.`;
          break;
        }
        if (field.min_value !== undefined && num < field.min_value) {
          errors[field.name] = `Minimum value is ${field.min_value}.`;
        }
        if (field.max_value !== undefined && num > field.max_value) {
          errors[field.name] = `Maximum value is ${field.max_value}.`;
        }
        cleaned[field.name] = num;
        break;
      }
      case 'boolean': {
        if (typeof val !== 'boolean') {
          errors[field.name] = `Expected boolean for '${field.name}'.`;
        } else {
          cleaned[field.name] = val;
        }
        break;
      }
      case 'datetime': {
        if (typeof val !== 'string' || Number.isNaN(Date.parse(val))) {
          errors[field.name] = `Expected ISO datetime string for '${field.name}'.`;
        } else {
          cleaned[field.name] = new Date(val).toISOString();
        }
        break;
      }
      case 'enum': {
        if (typeof val !== 'string' || !field.enum_values?.includes(val)) {
          errors[field.name] = `Must be one of: ${(field.enum_values ?? []).join(', ')}.`;
        } else {
          cleaned[field.name] = val;
        }
        break;
      }
      case 'json': {
        if (typeof val !== 'object') {
          errors[field.name] = `Expected JSON object or array for '${field.name}'.`;
        } else {
          cleaned[field.name] = val;
        }
        break;
      }
    }

    // Uniqueness constraint check
    if (field.unique && cleaned[field.name] !== undefined) {
      const collision = existingRecords.find(
        (r) =>
          r.model_id === model.model_id &&
          r.record_id !== ignoreRecordId &&
          r.data[field.name] === cleaned[field.name]
      );
      if (collision) {
        errors[field.name] = `Value '${String(cleaned[field.name])}' violates unique constraint on '${field.name}'.`;
      }
    }
  }

  if (Object.keys(errors).length > 0) {
    throw new ModelError(422, 'VALIDATION_FAILED', 'Record failed schema validation.', errors);
  }
  return cleaned;
}

export function filterFieldsForRole(
  model: ModelDefinition,
  data: Record<string, unknown>,
  role: MemberRole
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const field of model.fields) {
    if (field.read_roles && field.read_roles.length > 0 && !field.read_roles.includes(role)) {
      continue;
    }
    if (field.name in data) {
      result[field.name] = data[field.name];
    }
  }
  return result;
}

export class ModelEngine {
  constructor(private readonly repo: PlatformRepository) {}

  listModels(workspaceId: string, projectId: string): ModelDefinition[] {
    return this.repo
      .readState()
      .models.filter((m) => m.workspace_id === workspaceId && m.project_id === projectId);
  }

  getModelBySlug(workspaceId: string, projectId: string, slug: string): ModelDefinition {
    const model = this.repo
      .readState()
      .models.find((m) => m.workspace_id === workspaceId && m.project_id === projectId && m.slug === slug);
    if (!model) {
      throw new ModelError(404, 'MODEL_NOT_FOUND', `Model '${slug}' not found in this project.`);
    }
    return model;
  }

  createModel(
    workspaceId: string,
    projectId: string,
    actorId: string,
    input: {
      slug: string;
      name: string;
      description?: string;
      fields: ModelFieldDefinition[];
      indexes?: ModelIndexDefinition[];
      permissions?: Partial<ModelPermissionPolicy>;
    }
  ): { model: ModelDefinition; migration: ModelMigrationEntry } {
    const slug = input.slug.trim().toLowerCase();
    if (!SLUG_RE.test(slug)) {
      throw new ModelError(
        400,
        'INVALID_SLUG',
        'Model slug must be 2–48 lowercase characters (letters, digits, hyphens, underscores).'
      );
    }
    const name = input.name.trim();
    if (!name) throw new ModelError(400, 'INVALID_NAME', 'Model display name is required.');
    validateFieldDefinitions(input.fields);

    const permissions: ModelPermissionPolicy = {
      read: input.permissions?.read ?? DEFAULT_MODEL_PERMISSIONS.read,
      create: input.permissions?.create ?? DEFAULT_MODEL_PERMISSIONS.create,
      update: input.permissions?.update ?? DEFAULT_MODEL_PERMISSIONS.update,
      delete: input.permissions?.delete ?? DEFAULT_MODEL_PERMISSIONS.delete,
    };

    const indexes: ModelIndexDefinition[] = input.indexes ?? [];

    return this.repo.mutateState((state) => {
      const exists = state.models.some(
        (m) => m.workspace_id === workspaceId && m.project_id === projectId && m.slug === slug
      );
      if (exists) {
        throw new ModelError(409, 'MODEL_EXISTS', `Model '${slug}' already exists in this project.`);
      }
      const now = new Date().toISOString();
      const model: ModelDefinition = {
        model_id: `mdl_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
        workspace_id: workspaceId,
        project_id: projectId,
        slug,
        name,
        description: (input.description ?? '').trim(),
        version: 1,
        fields: input.fields,
        indexes,
        permissions,
        created_at: now,
        updated_at: now,
      };
      const migration: ModelMigrationEntry = {
        migration_id: `mig_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
        model_id: model.model_id,
        workspace_id: workspaceId,
        project_id: projectId,
        version: 1,
        summary: `Initial model '${slug}' created with ${model.fields.length} field(s).`,
        schema_snapshot: structuredClone(model),
        created_by: actorId,
        created_at: now,
      };
      state.models.push(model);
      state.model_migrations.push(migration);
      return { model, migration };
    });
  }

  updateModel(
    workspaceId: string,
    projectId: string,
    slug: string,
    actorId: string,
    input: {
      name?: string;
      description?: string;
      fields: ModelFieldDefinition[];
      indexes?: ModelIndexDefinition[];
      permissions?: Partial<ModelPermissionPolicy>;
      summary?: string;
    }
  ): { model: ModelDefinition; migration: ModelMigrationEntry } {
    validateFieldDefinitions(input.fields);
    return this.repo.mutateState((state) => {
      const model = state.models.find(
        (m) => m.workspace_id === workspaceId && m.project_id === projectId && m.slug === slug
      );
      if (!model) {
        throw new ModelError(404, 'MODEL_NOT_FOUND', `Model '${slug}' not found.`);
      }
      const now = new Date().toISOString();
      model.version += 1;
      if (input.name) model.name = input.name.trim();
      if (input.description !== undefined) model.description = input.description.trim();
      model.fields = input.fields;
      if (input.indexes) model.indexes = input.indexes;
      if (input.permissions) {
        model.permissions = { ...model.permissions, ...input.permissions };
      }
      model.updated_at = now;

      const migration: ModelMigrationEntry = {
        migration_id: `mig_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
        model_id: model.model_id,
        workspace_id: workspaceId,
        project_id: projectId,
        version: model.version,
        summary: input.summary?.trim() || `Schema updated to v${model.version} (${model.fields.length} fields).`,
        schema_snapshot: structuredClone(model),
        created_by: actorId,
        created_at: now,
      };
      state.model_migrations.push(migration);
      return { model, migration };
    });
  }

  listMigrations(workspaceId: string, projectId: string): ModelMigrationEntry[] {
    return this.repo
      .readState()
      .model_migrations.filter((m) => m.workspace_id === workspaceId && m.project_id === projectId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  exportProjectSchema(workspaceId: string, projectId: string): {
    schema_format: 'rockit-model-bundle/v1';
    exported_at: string;
    models: Array<Pick<ModelDefinition, 'slug' | 'name' | 'description' | 'fields' | 'indexes' | 'permissions'>>;
  } {
    const models = this.listModels(workspaceId, projectId);
    return {
      schema_format: 'rockit-model-bundle/v1',
      exported_at: new Date().toISOString(),
      models: models.map((m) => ({
        slug: m.slug,
        name: m.name,
        description: m.description,
        fields: m.fields,
        indexes: m.indexes,
        permissions: m.permissions,
      })),
    };
  }

  importProjectSchema(
    workspaceId: string,
    projectId: string,
    actorId: string,
    bundle: {
      models: Array<{
        slug: string;
        name: string;
        description?: string;
        fields: ModelFieldDefinition[];
        indexes?: ModelIndexDefinition[];
        permissions?: Partial<ModelPermissionPolicy>;
      }>;
    }
  ): { created: string[]; updated: string[] } {
    if (!bundle || !Array.isArray(bundle.models) || bundle.models.length === 0) {
      throw new ModelError(400, 'INVALID_BUNDLE', 'Schema bundle must contain a non-empty models array.');
    }
    const created: string[] = [];
    const updated: string[] = [];
    for (const def of bundle.models) {
      const existing = this.repo
        .readState()
        .models.find(
          (m) => m.workspace_id === workspaceId && m.project_id === projectId && m.slug === def.slug
        );
      if (existing) {
        this.updateModel(workspaceId, projectId, def.slug, actorId, {
          name: def.name,
          description: def.description,
          fields: def.fields,
          indexes: def.indexes,
          permissions: def.permissions,
          summary: `Imported schema bundle for '${def.slug}'.`,
        });
        updated.push(def.slug);
      } else {
        this.createModel(workspaceId, projectId, actorId, def);
        created.push(def.slug);
      }
    }
    return { created, updated };
  }

  // Dynamic CRUD operations
  createRecord(
    workspaceId: string,
    projectId: string,
    modelSlug: string,
    actorId: string,
    role: MemberRole,
    data: Record<string, unknown>
  ): DynamicRecord {
    const model = this.getModelBySlug(workspaceId, projectId, modelSlug);
    if (!model.permissions.create.includes(role)) {
      throw new ModelError(403, 'MODEL_CREATE_FORBIDDEN', `Role '${role}' cannot create '${modelSlug}' records.`);
    }

    return this.repo.mutateState((state) => {
      const cleaned = validateRecordData(model, data, state.records);
      const now = new Date().toISOString();
      const rec: DynamicRecord = {
        record_id: `rec_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
        workspace_id: workspaceId,
        project_id: projectId,
        model_id: model.model_id,
        model_slug: model.slug,
        schema_version: model.version,
        data: cleaned,
        created_by: actorId,
        created_at: now,
        updated_at: now,
      };
      state.records.push(rec);
      return rec;
    });
  }

  queryRecords(
    workspaceId: string,
    projectId: string,
    modelSlug: string,
    role: MemberRole,
    options: RecordQueryOptions = {}
  ): { total: number; limit: number; offset: number; records: DynamicRecord[] } {
    const model = this.getModelBySlug(workspaceId, projectId, modelSlug);
    if (!model.permissions.read.includes(role)) {
      throw new ModelError(403, 'MODEL_READ_FORBIDDEN', `Role '${role}' cannot read '${modelSlug}' records.`);
    }

    const fieldSet = new Set(model.fields.map((f) => f.name));
    let rows = this.repo
      .readState()
      .records.filter(
        (r) =>
          r.workspace_id === workspaceId &&
          r.project_id === projectId &&
          r.model_id === model.model_id
      );

    for (const f of options.filters ?? []) {
      if (!fieldSet.has(f.field)) {
        throw new ModelError(400, 'INVALID_FILTER_FIELD', `Field '${f.field}' does not exist on '${modelSlug}'.`);
      }
      rows = rows.filter((r) => {
        const val = r.data[f.field];
        switch (f.op) {
          case 'eq':
            return val === f.value;
          case 'neq':
            return val !== f.value;
          case 'contains':
            return typeof val === 'string' && val.toLowerCase().includes(String(f.value).toLowerCase());
          case 'gt':
            return typeof val === 'number' && val > Number(f.value);
          case 'lt':
            return typeof val === 'number' && val < Number(f.value);
          default:
            return false;
        }
      });
    }

    const sortDir = options.sort_dir === 'asc' ? 1 : -1;
    const sortBy = options.sort_by;
    rows = [...rows].sort((a, b) => {
      if (!sortBy || sortBy === 'created_at') {
        return a.created_at.localeCompare(b.created_at) * sortDir;
      }
      const av = String(a.data[sortBy] ?? '');
      const bv = String(b.data[sortBy] ?? '');
      return av.localeCompare(bv) * sortDir;
    });

    const total = rows.length;
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
    const offset = Math.max(options.offset ?? 0, 0);
    const paged = rows.slice(offset, offset + limit).map((r) => ({
      ...r,
      data: filterFieldsForRole(model, r.data, role),
    }));

    return { total, limit, offset, records: paged };
  }

  updateRecord(
    workspaceId: string,
    projectId: string,
    modelSlug: string,
    recordId: string,
    role: MemberRole,
    patch: Record<string, unknown>
  ): DynamicRecord {
    const model = this.getModelBySlug(workspaceId, projectId, modelSlug);
    if (!model.permissions.update.includes(role)) {
      throw new ModelError(403, 'MODEL_UPDATE_FORBIDDEN', `Role '${role}' cannot update '${modelSlug}' records.`);
    }

    return this.repo.mutateState((state) => {
      const target = state.records.find(
        (r) =>
          r.record_id === recordId &&
          r.workspace_id === workspaceId &&
          r.project_id === projectId &&
          r.model_id === model.model_id
      );
      if (!target) throw new ModelError(404, 'RECORD_NOT_FOUND', 'Record not found.');
      const merged = { ...target.data, ...patch };
      const cleaned = validateRecordData(model, merged, state.records, recordId);
      target.data = cleaned;
      target.schema_version = model.version;
      target.updated_at = new Date().toISOString();
      return target;
    });
  }

  deleteRecord(
    workspaceId: string,
    projectId: string,
    modelSlug: string,
    recordId: string,
    role: MemberRole
  ): void {
    const model = this.getModelBySlug(workspaceId, projectId, modelSlug);
    if (!model.permissions.delete.includes(role)) {
      throw new ModelError(403, 'MODEL_DELETE_FORBIDDEN', `Role '${role}' cannot delete '${modelSlug}' records.`);
    }
    this.repo.mutateState((state) => {
      const idx = state.records.findIndex(
        (r) =>
          r.record_id === recordId &&
          r.workspace_id === workspaceId &&
          r.project_id === projectId &&
          r.model_id === model.model_id
      );
      if (idx === -1) throw new ModelError(404, 'RECORD_NOT_FOUND', 'Record not found.');
      state.records.splice(idx, 1);
    });
  }
}
