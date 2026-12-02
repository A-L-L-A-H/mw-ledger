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
  PlatformRepositories,
  ProjectScope,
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
  existingRecords: DynamicRecord[] = [],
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
  constructor(private readonly repo: PlatformRepositories) {}

  async listModels(workspaceId: string, projectId: string): Promise<ModelDefinition[]> {
    return this.repo.models.listModels({ workspace_id: workspaceId, project_id: projectId });
  }

  async getModelBySlug(workspaceId: string, projectId: string, slug: string): Promise<ModelDefinition> {
    const model = await this.repo.models.getModelBySlug(
      { workspace_id: workspaceId, project_id: projectId },
      slug
    );
    if (!model) {
      throw new ModelError(404, 'MODEL_NOT_FOUND', `Model '${slug}' not found in this project.`);
    }
    return model;
  }

  async createModel(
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
  ): Promise<{ model: ModelDefinition; migration: ModelMigrationEntry }> {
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

    const scope = { workspace_id: workspaceId, project_id: projectId };
    if (await this.repo.models.getModelBySlug(scope, slug)) {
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
    await this.repo.transactions.createModelWithMigration({ model, migration });
    return { model, migration };
  }

  async updateModel(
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
  ): Promise<{ model: ModelDefinition; migration: ModelMigrationEntry }> {
    validateFieldDefinitions(input.fields);
    const scope = { workspace_id: workspaceId, project_id: projectId };
    const current = await this.repo.models.getModelBySlug(scope, slug);
    if (!current) {
      throw new ModelError(404, 'MODEL_NOT_FOUND', `Model '${slug}' not found.`);
    }

    const model = structuredClone(current);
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
    await this.repo.transactions.updateModelWithMigration({ model, migration });
    return { model, migration };
  }

  async listMigrations(workspaceId: string, projectId: string): Promise<ModelMigrationEntry[]> {
    return this.repo.models.listMigrations({ workspace_id: workspaceId, project_id: projectId });
  }

  async exportProjectSchema(workspaceId: string, projectId: string): Promise<{
    schema_format: 'rockit-model-bundle/v1';
    exported_at: string;
    models: Array<Pick<ModelDefinition, 'slug' | 'name' | 'description' | 'fields' | 'indexes' | 'permissions'>>;
  }> {
    const models = await this.listModels(workspaceId, projectId);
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

  async importProjectSchema(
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
  ): Promise<{ created: string[]; updated: string[] }> {
    if (!bundle || !Array.isArray(bundle.models) || bundle.models.length === 0) {
      throw new ModelError(400, 'INVALID_BUNDLE', 'Schema bundle must contain a non-empty models array.');
    }
    const created: string[] = [];
    const updated: string[] = [];
    const modelsBySlug = new Map(
      (await this.listModels(workspaceId, projectId)).map((model) => [model.slug, model])
    );
    for (const def of bundle.models) {
      const existing = modelsBySlug.get(def.slug);
      if (existing) {
        const result = await this.updateModel(workspaceId, projectId, def.slug, actorId, {
          name: def.name,
          description: def.description,
          fields: def.fields,
          indexes: def.indexes,
          permissions: def.permissions,
          summary: `Imported schema bundle for '${def.slug}'.`,
        });
        modelsBySlug.set(def.slug, result.model);
        updated.push(def.slug);
      } else {
        const result = await this.createModel(workspaceId, projectId, actorId, def);
        modelsBySlug.set(result.model.slug, result.model);
        created.push(def.slug);
      }
    }
    return { created, updated };
  }

  private async assertUniqueFieldValues(
    scope: ProjectScope,
    model: ModelDefinition,
    data: Record<string, unknown>,
    ignoreRecordId?: string
  ): Promise<void> {
    const errors: Record<string, string> = {};
    for (const field of model.fields) {
      const value = data[field.name];
      if (!field.unique || value === undefined) continue;

      let collision = false;
      if (typeof value === 'object' && value !== null) {
        let offset = 0;
        while (true) {
          const page = await this.repo.records.queryRecords(scope, model.model_id, {
            limit: 200,
            offset,
          });
          collision = page.items.some(
            (record) =>
              record.record_id !== ignoreRecordId &&
              JSON.stringify(record.data[field.name]) === JSON.stringify(value)
          );
          if (collision || page.items.length === 0 || offset + page.items.length >= page.total) break;
          offset += page.items.length;
        }
      } else if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        const page = await this.repo.records.queryRecords(scope, model.model_id, {
          filters: [{ field: field.name, op: 'eq', value }],
          limit: 1,
        });
        collision = page.items.some((record) => record.record_id !== ignoreRecordId);
      }

      if (collision) {
        errors[field.name] = `Value '${String(value)}' violates unique constraint on '${field.name}'.`;
      }
    }

    if (Object.keys(errors).length > 0) {
      throw new ModelError(422, 'VALIDATION_FAILED', 'Record failed schema validation.', errors);
    }
  }

  async createRecord(
    workspaceId: string,
    projectId: string,
    modelSlug: string,
    actorId: string,
    role: MemberRole,
    data: Record<string, unknown>
  ): Promise<DynamicRecord> {
    const scope = { workspace_id: workspaceId, project_id: projectId };
    const model = await this.getModelBySlug(workspaceId, projectId, modelSlug);
    if (!model.permissions.create.includes(role)) {
      throw new ModelError(403, 'MODEL_CREATE_FORBIDDEN', `Role '${role}' cannot create '${modelSlug}' records.`);
    }

    const cleaned = validateRecordData(model, data);
    await this.assertUniqueFieldValues(scope, model, cleaned);
    const now = new Date().toISOString();
    const record: DynamicRecord = {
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
    await this.repo.transactions.createRecord(record);
    return record;
  }

  async queryRecords(
    workspaceId: string,
    projectId: string,
    modelSlug: string,
    role: MemberRole,
    options: RecordQueryOptions = {}
  ): Promise<{ total: number; limit: number; offset: number; records: DynamicRecord[] }> {
    const scope = { workspace_id: workspaceId, project_id: projectId };
    const model = await this.getModelBySlug(workspaceId, projectId, modelSlug);
    if (!model.permissions.read.includes(role)) {
      throw new ModelError(403, 'MODEL_READ_FORBIDDEN', `Role '${role}' cannot read '${modelSlug}' records.`);
    }

    const fieldSet = new Set(model.fields.map((f) => f.name));
    for (const f of options.filters ?? []) {
      if (!fieldSet.has(f.field)) {
        throw new ModelError(400, 'INVALID_FILTER_FIELD', `Field '${f.field}' does not exist on '${modelSlug}'.`);
      }
    }

    if (options.sort_by && options.sort_by !== 'created_at' && !fieldSet.has(options.sort_by)) {
      throw new ModelError(
        400,
        'INVALID_SORT_FIELD',
        `Field '${options.sort_by}' does not exist on '${modelSlug}'.`
      );
    }

    const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
    const offset = Math.max(options.offset ?? 0, 0);
    const page = await this.repo.records.queryRecords(scope, model.model_id, {
      filters: options.filters,
      sort_by: options.sort_by,
      sort_dir: options.sort_dir ?? 'desc',
      limit,
      offset,
    });

    return {
      total: page.total,
      limit: page.limit,
      offset: page.offset,
      records: page.items.map((record) => ({
        ...record,
        data: filterFieldsForRole(model, record.data, role),
      })),
    };
  }

  async updateRecord(
    workspaceId: string,
    projectId: string,
    modelSlug: string,
    recordId: string,
    role: MemberRole,
    patch: Record<string, unknown>
  ): Promise<DynamicRecord> {
    const scope = { workspace_id: workspaceId, project_id: projectId };
    const model = await this.getModelBySlug(workspaceId, projectId, modelSlug);
    if (!model.permissions.update.includes(role)) {
      throw new ModelError(403, 'MODEL_UPDATE_FORBIDDEN', `Role '${role}' cannot update '${modelSlug}' records.`);
    }

    const current = await this.repo.records.getRecord(scope, model.model_id, recordId);
    if (!current) throw new ModelError(404, 'RECORD_NOT_FOUND', 'Record not found.');
    const updated = structuredClone(current);
    updated.data = validateRecordData(model, { ...updated.data, ...patch });
    await this.assertUniqueFieldValues(scope, model, updated.data, recordId);
    updated.schema_version = model.version;
    updated.updated_at = new Date().toISOString();
    if (!(await this.repo.transactions.updateRecord(updated))) {
      throw new ModelError(404, 'RECORD_NOT_FOUND', 'Record not found.');
    }
    return updated;
  }

  async deleteRecord(
    workspaceId: string,
    projectId: string,
    modelSlug: string,
    recordId: string,
    role: MemberRole
  ): Promise<void> {
    const model = await this.getModelBySlug(workspaceId, projectId, modelSlug);
    if (!model.permissions.delete.includes(role)) {
      throw new ModelError(403, 'MODEL_DELETE_FORBIDDEN', `Role '${role}' cannot delete '${modelSlug}' records.`);
    }
    if (
      !(await this.repo.transactions.deleteRecord(
        { workspace_id: workspaceId, project_id: projectId },
        model.model_id,
        recordId
      ))
    ) {
      throw new ModelError(404, 'RECORD_NOT_FOUND', 'Record not found.');
    }
  }
}
