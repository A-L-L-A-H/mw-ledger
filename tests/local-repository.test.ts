import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { FilePlatformRepository, MemoryPlatformRepository } from '../packages/adapters/local';
import type {
  AuditLogEntry,
  EnvironmentConfig,
  Project,
  SessionRecord,
  UserAccount,
  Workspace,
  WorkspaceMembership,
} from '../packages/contracts';

const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'rockit-repositories-'));
after(() => fs.rmSync(temporaryDirectory, { recursive: true, force: true }));

function createUser(userId = 'usr_owner', email = 'owner@example.test'): UserAccount {
  return {
    user_id: userId,
    email,
    display_name: 'Owner',
    password_hash: 'hash',
    password_salt: 'salt',
    is_platform_admin: true,
    created_at: '2026-01-01T00:00:00.000Z',
  };
}

function createAudit(userId = 'usr_owner'): AuditLogEntry {
  return {
    audit_id: `aud_${userId}`,
    workspace_id: null,
    project_id: null,
    actor_id: userId,
    action: 'auth.bootstrap_admin',
    resource_type: 'user',
    resource_id: userId,
    outcome: 'allowed',
    detail: 'Initial admin claim',
    created_at: '2026-01-01T00:00:00.000Z',
  };
}

test('file repository persists asynchronous transactions across restart', async () => {
  const filePath = path.join(temporaryDirectory, 'persistent-state.json');
  const repository = new FilePlatformRepository(filePath);
  const user = createUser();
  const session: SessionRecord = {
    session_id: 'ses_alpha',
    user_id: user.user_id,
    token_hash: 'token-hash',
    expires_at: '2026-01-02T00:00:00.000Z',
    revoked_at: null,
    created_at: '2026-01-01T00:00:00.000Z',
  };

  assert.equal(await repository.transactions.createFirstAdmin(user, createAudit()), 'created');
  await repository.transactions.createSession(session);

  const restarted = new FilePlatformRepository(filePath);
  assert.deepEqual(await restarted.identity.getUserByEmail(user.email), user);
  assert.deepEqual(await restarted.identity.getSessionByTokenHash(session.token_hash), session);
  assert.equal(
    await restarted.transactions.createFirstAdmin(createUser('usr_second'), createAudit('usr_second')),
    'already_initialized'
  );
  assert.equal(await restarted.identity.countUsers(), 1);
});

test('workspace and project setup commit all scoped rows together', async () => {
  const repository = new MemoryPlatformRepository();
  const user = createUser();
  await repository.transactions.createFirstAdmin(user, createAudit());

  const workspace: Workspace = {
    workspace_id: 'wks_alpha',
    slug: 'alpha',
    name: 'Alpha',
    description: '',
    owner_user_id: user.user_id,
    created_at: '2026-01-01T00:00:00.000Z',
  };
  const membership: WorkspaceMembership = {
    membership_id: 'mem_alpha',
    workspace_id: workspace.workspace_id,
    user_id: user.user_id,
    role: 'owner',
    created_at: workspace.created_at,
  };
  await repository.transactions.createWorkspaceWithOwner({
    workspace,
    ownerMembership: membership,
  });

  const project: Project = {
    project_id: 'prj_alpha',
    workspace_id: workspace.workspace_id,
    slug: 'alpha',
    name: 'Alpha',
    description: '',
    ecosystem_app: 'custom',
    created_at: workspace.created_at,
  };
  const environmentNames: EnvironmentConfig['name'][] = [
    'development',
    'staging',
    'production',
  ];
  const environments: EnvironmentConfig[] = environmentNames.map((name, index) => ({
    environment_id: `env_${index}`,
    project_id: project.project_id,
    workspace_id: workspace.workspace_id,
    name,
    retention_days_default: 30,
    signing_key_id: 'key-alpha',
    k2_mirror_enabled: false,
    created_at: workspace.created_at,
  }));
  await repository.transactions.createProjectWithEnvironments({ project, environments });

  assert.deepEqual(await repository.projects.getProject({
    workspace_id: workspace.workspace_id,
    project_id: project.project_id,
  }), project);
  assert.equal(
    (await repository.projects.listEnvironments({
      workspace_id: workspace.workspace_id,
      project_id: project.project_id,
    })).length,
    3
  );

  const invalidProject = { ...project, project_id: 'prj_invalid', slug: 'invalid' };
  const invalidEnvironments = environments.map((environment) => ({
    ...environment,
    project_id: 'prj_wrong',
  }));
  await assert.rejects(
    repository.transactions.createProjectWithEnvironments({
      project: invalidProject,
      environments: invalidEnvironments,
    }),
    /matching scope/
  );
  assert.equal((await repository.projects.listProjects(workspace.workspace_id)).length, 1);
});

test('duplicate writes reject without partial mutation', async () => {
  const repository = new MemoryPlatformRepository();
  const user = createUser();
  const audit = createAudit();
  await repository.transactions.createFirstAdmin(user, audit);

  await assert.rejects(
    repository.transactions.createUserWithAudit(
      createUser('usr_duplicate', user.email),
      createAudit('usr_duplicate')
    ),
    /email already exists/
  );
  assert.equal(await repository.identity.countUsers(), 1);
  assert.equal(repository.readState().audit_logs.length, 1);
});

test('file repository rejects corrupt persisted state instead of resetting it', () => {
  const filePath = path.join(temporaryDirectory, 'corrupt-state.json');
  fs.writeFileSync(filePath, '{"users":');
  assert.throws(() => new FilePlatformRepository(filePath), /Unable to load persisted platform state/);
});
