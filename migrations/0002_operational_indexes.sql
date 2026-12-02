-- D1 operational indexes and session persistence.
-- Migration 0001 is already deployed in earlier environments and remains immutable.

CREATE TABLE sessions (
  session_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);

ALTER TABLE evidence_objects
  ADD COLUMN linked_event_ids_json TEXT NOT NULL DEFAULT '[]';

ALTER TABLE evidence_objects
  ADD COLUMN linked_entity_ids_json TEXT NOT NULL DEFAULT '[]';

ALTER TABLE ledger_events_index
  ADD COLUMN actor_signature TEXT;

ALTER TABLE ledger_events_index
  ADD COLUMN application_signature TEXT;

ALTER TABLE ledger_sealed_segments
  ADD COLUMN attestation_type TEXT NOT NULL DEFAULT 'segment_integrity_proof';

CREATE UNIQUE INDEX idx_single_platform_admin
  ON users(is_platform_admin)
  WHERE is_platform_admin = 1;

CREATE UNIQUE INDEX idx_models_workspace_project_slug
  ON models(workspace_id, project_id, slug);

CREATE INDEX idx_memberships_user_workspace
  ON workspace_memberships(user_id, workspace_id);

CREATE INDEX idx_projects_workspace_project
  ON projects(workspace_id, project_id);

CREATE INDEX idx_environments_workspace_project
  ON environments(workspace_id, project_id);

CREATE INDEX idx_api_keys_workspace_project
  ON api_keys(workspace_id, project_id, revoked_at);

CREATE INDEX idx_sessions_user_expiry
  ON sessions(user_id, expires_at, revoked_at);

CREATE INDEX idx_model_migrations_scope_version
  ON model_migrations(workspace_id, project_id, model_id, version);

CREATE INDEX idx_ledger_events_scope_recorded
  ON ledger_events_index(tenant_id, project_id, recorded_at);

CREATE INDEX idx_ledger_segments_scope_stream
  ON ledger_sealed_segments(tenant_id, project_id, stream_id, sealed_at);

CREATE INDEX idx_provenance_entities_scope
  ON provenance_entities(workspace_id, project_id);

CREATE INDEX idx_provenance_relations_scope
  ON provenance_relations(workspace_id, project_id);

CREATE INDEX idx_webhooks_scope
  ON webhooks(workspace_id, project_id);

CREATE INDEX idx_outbox_jobs_scope_status
  ON outbox_jobs(workspace_id, project_id, status, updated_at);

CREATE INDEX idx_workflows_scope_status
  ON workflows(workspace_id, project_id, status, updated_at);

CREATE INDEX idx_audit_logs_scope_created
  ON audit_logs(workspace_id, project_id, created_at);
