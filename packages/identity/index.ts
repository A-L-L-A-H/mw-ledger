/**
 * ROCK IT @ IT! — Identity, Authentication & Authorization Engine
 * Uses Node scrypt password hashing, timing-safe comparisons, HMAC-SHA256 tokens,
 * SHA-256 hashed tenant-scoped API keys, and strict tenant isolation checks.
 */
import crypto from 'node:crypto';
import type {
  ApiKeyRecord,
  AuditLogEntry,
  AuthContext,
  MemberRole,
  PlatformRepositories,
  PublicUser,
  SessionRecord,
  UserAccount,
  Workspace,
} from '../contracts';

export class AuthError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const ROLE_WEIGHT: Record<MemberRole, number> = {
  viewer: 1,
  auditor: 2,
  builder: 3,
  admin: 4,
  owner: 5,
};

export function hasMinimumRole(actual: MemberRole | undefined, required: MemberRole): boolean {
  if (!actual) return false;
  return ROLE_WEIGHT[actual] >= ROLE_WEIGHT[required];
}

export function hashPasswordScrypt(password: string, salt?: string): { hash: string; salt: string } {
  const actualSalt = salt ?? crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, actualSalt, 64, { N: 16384, r: 8, p: 1 });
  return { hash: derived.toString('hex'), salt: actualSalt };
}

export function verifyPasswordScrypt(password: string, expectedHash: string, salt: string): boolean {
  const { hash } = hashPasswordScrypt(password, salt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(expectedHash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function toPublicUser(user: UserAccount): PublicUser {
  return {
    user_id: user.user_id,
    email: user.email,
    display_name: user.display_name,
    is_platform_admin: user.is_platform_admin,
    created_at: user.created_at,
  };
}

interface SessionPayload {
  sub: string;
  sid: string;
  email: string;
  display_name: string;
  is_platform_admin: boolean;
  iat: number;
  exp: number;
}

export class IdentityEngine {
  private readonly sessionSecret: Buffer;
  private readonly envAdminPasscode: string;
  private readonly repositories: PlatformRepositories;

  constructor(
    repositories: PlatformRepositories,
    options?: { sessionSecret?: string; adminPasscode?: string }
  ) {
    this.repositories = repositories;
    const rawSecret = options?.sessionSecret ?? process.env.ROCKIT_SESSION_SECRET;
    this.sessionSecret =
      rawSecret && rawSecret.trim().length >= 16
        ? Buffer.from(rawSecret.trim(), 'utf8')
        : crypto.randomBytes(32);
    this.envAdminPasscode = (options?.adminPasscode ?? process.env.ROCKIT_ADMIN_PASSCODE ?? '').trim();
  }

  async getBootstrapStatus(): Promise<{
    needs_bootstrap: boolean;
    has_env_admin_passcode: boolean;
    user_count: number;
  }> {
    const userCount = await this.repositories.identity.countUsers();
    return {
      needs_bootstrap: userCount === 0,
      has_env_admin_passcode: this.envAdminPasscode.length > 0,
      user_count: userCount,
    };
  }

  private async issueToken(user: UserAccount): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const sessionId = `ses_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const payload: SessionPayload = {
      sub: user.user_id,
      sid: sessionId,
      email: user.email,
      display_name: user.display_name,
      is_platform_admin: user.is_platform_admin,
      iat: now,
      exp: now + 60 * 60 * 12, // 12 hours
    };
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', this.sessionSecret).update(encoded).digest('base64url');
    const token = `rkits_${encoded}.${sig}`;
    const session: SessionRecord = {
      session_id: sessionId,
      user_id: user.user_id,
      token_hash: crypto.createHash('sha256').update(token).digest('hex'),
      expires_at: new Date(payload.exp * 1000).toISOString(),
      revoked_at: null,
      created_at: new Date(now * 1000).toISOString(),
    };
    await this.repositories.transactions.createSession(session);
    return token;
  }

  async verifySessionToken(token: string): Promise<AuthContext | null> {
    if (!token.startsWith('rkits_')) return null;
    const raw = token.slice('rkits_'.length);
    const dotIdx = raw.indexOf('.');
    if (dotIdx <= 0) return null;
    const encoded = raw.slice(0, dotIdx);
    const sig = raw.slice(dotIdx + 1);
    const expectedSig = crypto
      .createHmac('sha256', this.sessionSecret)
      .update(encoded)
      .digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

    let payload: SessionPayload;
    try {
      payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
    } catch {
      return null;
    }
    if (
      typeof payload.sub !== 'string' ||
      typeof payload.sid !== 'string' ||
      typeof payload.exp !== 'number' ||
      payload.exp <= Math.floor(Date.now() / 1000)
    ) {
      return null;
    }

    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const session = await this.repositories.identity.getSessionByTokenHash(tokenHash);
    const expiresAt = Date.parse(session?.expires_at ?? '');
    if (
      !session ||
      session.session_id !== payload.sid ||
      session.user_id !== payload.sub ||
      session.revoked_at !== null ||
      !Number.isFinite(expiresAt) ||
      expiresAt <= Date.now()
    ) {
      return null;
    }

    const user = await this.repositories.identity.getUserById(payload.sub);
    if (!user) return null;
    return {
      kind: 'session',
      actor_id: user.user_id,
      email: user.email,
      display_name: user.display_name,
      is_platform_admin: user.is_platform_admin,
      scopes: ['*'],
    };
  }

  async verifyApiKey(rawKey: string): Promise<AuthContext | null> {
    if (!rawKey.startsWith('rkit_')) return null;
    const keyHash = crypto.createHash('sha256').update(rawKey).digest('hex');
    const record = await this.repositories.identity.getApiKeyByHash(keyHash);
    if (!record) return null;
    if (record.revoked_at) return null;
    const touched = await this.repositories.transactions.touchApiKey(
      record.workspace_id,
      record.api_key_id,
      new Date().toISOString()
    );
    if (!touched) return null;

    return {
      kind: 'api_key',
      actor_id: `apikey:${record.api_key_id}`,
      display_name: record.name,
      is_platform_admin: false,
      workspace_id: record.workspace_id,
      project_id: record.project_id,
      role: record.role,
      scopes: [...record.scopes],
    };
  }

  async authenticateRequest(authHeader?: string, apiKeyHeader?: string): Promise<AuthContext> {
    if (apiKeyHeader && apiKeyHeader.trim().length > 0) {
      const ctx = await this.verifyApiKey(apiKeyHeader.trim());
      if (!ctx) {
        throw new AuthError(401, 'INVALID_API_KEY', 'API key is invalid or revoked.');
      }
      return ctx;
    }
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice('Bearer '.length).trim();
      const ctx = await this.verifySessionToken(token);
      if (!ctx) {
        throw new AuthError(401, 'INVALID_SESSION', 'Session token is invalid or expired.');
      }
      return ctx;
    }
    throw new AuthError(401, 'AUTH_REQUIRED', 'Authentication required via Bearer token or X-API-Key.');
  }

  async bootstrapAdmin(input: {
    email: string;
    display_name: string;
    password: string;
  }): Promise<{ user: PublicUser; token: string }> {
    const email = input.email.trim().toLowerCase();
    const displayName = input.display_name.trim();
    if (!email || !email.includes('@')) {
      throw new AuthError(400, 'INVALID_EMAIL', 'A valid email address is required.');
    }
    if (!displayName || displayName.length < 2) {
      throw new AuthError(400, 'INVALID_NAME', 'Display name must be at least 2 characters.');
    }
    if (!input.password || input.password.length < 8) {
      throw new AuthError(400, 'WEAK_PASSWORD', 'Password must be at least 8 characters.');
    }

    const { hash, salt } = hashPasswordScrypt(input.password);
    const user: UserAccount = {
      user_id: `usr_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
      email,
      display_name: displayName,
      password_hash: hash,
      password_salt: salt,
      is_platform_admin: true,
      created_at: new Date().toISOString(),
    };
    const audit = this.createAuditEntry({
      workspace_id: null,
      project_id: null,
      actor_id: user.user_id,
      action: 'auth.bootstrap_admin',
      resource_type: 'user',
      resource_id: user.user_id,
      outcome: 'allowed',
      detail: `Initial platform admin claimed by ${email}`,
    });
    const result = await this.repositories.transactions.createFirstAdmin(user, audit);
    if (result !== 'created') {
      throw new AuthError(409, 'ALREADY_BOOTSTRAPPED', 'Platform admin has already been claimed.');
    }

    return { user: toPublicUser(user), token: await this.issueToken(user) };
  }

  async register(input: {
    email: string;
    display_name: string;
    password: string;
  }): Promise<{ user: PublicUser; token: string }> {
    const email = input.email.trim().toLowerCase();
    const displayName = input.display_name.trim();
    if (!email || !email.includes('@')) {
      throw new AuthError(400, 'INVALID_EMAIL', 'A valid email address is required.');
    }
    if (!displayName || displayName.length < 2) {
      throw new AuthError(400, 'INVALID_NAME', 'Display name must be at least 2 characters.');
    }
    if (!input.password || input.password.length < 8) {
      throw new AuthError(400, 'WEAK_PASSWORD', 'Password must be at least 8 characters.');
    }

    if ((await this.repositories.identity.countUsers()) === 0) {
      throw new AuthError(409, 'BOOTSTRAP_REQUIRED', 'The platform administrator must be created before registration.');
    }
    if (await this.repositories.identity.getUserByEmail(email)) {
      throw new AuthError(409, 'EMAIL_TAKEN', 'An account with this email already exists.');
    }
    const { hash, salt } = hashPasswordScrypt(input.password);
    const user: UserAccount = {
      user_id: `usr_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
      email,
      display_name: displayName,
      password_hash: hash,
      password_salt: salt,
      is_platform_admin: false,
      created_at: new Date().toISOString(),
    };
    const audit = this.createAuditEntry({
      workspace_id: null,
      project_id: null,
      actor_id: user.user_id,
      action: 'auth.register',
      resource_type: 'user',
      resource_id: user.user_id,
      outcome: 'allowed',
      detail: `User registered: ${email}`,
    });
    await this.repositories.transactions.createUserWithAudit(user, audit);
    return { user: toPublicUser(user), token: await this.issueToken(user) };
  }

  async login(input: { email: string; password: string }): Promise<{ user: PublicUser; token: string }> {
    const email = input.email.trim().toLowerCase();
    const user = await this.repositories.identity.getUserByEmail(email);

    // Support ROCKIT_ADMIN_PASSCODE override for platform admin if configured via server env
    if (
      user &&
      user.is_platform_admin &&
      this.envAdminPasscode.length > 0 &&
      input.password.length === this.envAdminPasscode.length &&
      crypto.timingSafeEqual(Buffer.from(input.password), Buffer.from(this.envAdminPasscode))
    ) {
      await this.recordAudit({
        workspace_id: null,
        project_id: null,
        actor_id: user.user_id,
        action: 'auth.login',
        resource_type: 'user',
        resource_id: user.user_id,
        outcome: 'allowed',
        detail: 'Platform admin authenticated via configured server passcode',
      });
      return { user: toPublicUser(user), token: await this.issueToken(user) };
    }

    if (!user || !verifyPasswordScrypt(input.password, user.password_hash, user.password_salt)) {
      await this.recordAudit({
        workspace_id: null,
        project_id: null,
        actor_id: user?.user_id ?? `anon:${email || 'unknown'}`,
        action: 'auth.login',
        resource_type: 'user',
        resource_id: email || 'unknown',
        outcome: 'denied',
        detail: 'Invalid credentials',
      });
      throw new AuthError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    }

    await this.recordAudit({
      workspace_id: null,
      project_id: null,
      actor_id: user.user_id,
      action: 'auth.login',
      resource_type: 'user',
      resource_id: user.user_id,
      outcome: 'allowed',
      detail: `Authenticated ${email}`,
    });

    return { user: toPublicUser(user), token: await this.issueToken(user) };
  }

  async revokeSession(auth: AuthContext, token: string): Promise<boolean> {
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const session = await this.repositories.identity.getSessionByTokenHash(tokenHash);
    if (!session) return false;
    if (auth.kind !== 'session' || auth.actor_id !== session.user_id) {
      throw new AuthError(403, 'SESSION_FORBIDDEN', 'A session can only be revoked by its owner.');
    }
    return this.repositories.transactions.revokeSession(
      session.user_id,
      session.session_id,
      new Date().toISOString()
    );
  }

  /**
   * Resolves the caller's role in a specific workspace (tenant isolation boundary).
   */
  async getWorkspaceRole(auth: AuthContext, workspaceId: string): Promise<MemberRole | null> {
    if (auth.kind === 'api_key') {
      if (auth.workspace_id !== workspaceId) return null;
      return auth.role ?? null;
    }
    const membership = await this.repositories.workspaces.getMembership(workspaceId, auth.actor_id);
    return membership?.role ?? null;
  }

  async requireWorkspaceAccess(
    auth: AuthContext,
    workspaceId: string,
    minRole: MemberRole = 'viewer',
    projectId?: string
  ): Promise<MemberRole> {
    const role = await this.getWorkspaceRole(auth, workspaceId);
    if (!role) {
      await this.recordAudit({
        workspace_id: workspaceId,
        project_id: projectId ?? null,
        actor_id: auth.actor_id,
        action: 'authz.tenant_boundary',
        resource_type: 'workspace',
        resource_id: workspaceId,
        outcome: 'denied',
        detail: `Cross-tenant or unauthorized workspace access blocked`,
      });
      throw new AuthError(
        403,
        'TENANT_FORBIDDEN',
        'Access denied: actor is not authorized for this workspace.'
      );
    }
    if (auth.kind === 'api_key' && auth.project_id && auth.project_id !== projectId) {
      throw new AuthError(
        403,
        'PROJECT_SCOPE_FORBIDDEN',
        'API key is scoped to a different project.'
      );
    }
    if (!hasMinimumRole(role, minRole)) {
      throw new AuthError(
        403,
        'INSUFFICIENT_ROLE',
        `Requires role '${minRole}' or higher; current role is '${role}'.`
      );
    }
    return role;
  }

  async listAccessibleWorkspaces(auth: AuthContext): Promise<Array<Workspace & { role: MemberRole }>> {
    if (auth.kind === 'api_key') {
      const ws = auth.workspace_id
        ? await this.repositories.workspaces.getWorkspace(auth.workspace_id)
        : null;
      if (!ws || !auth.role) return [];
      return [{ ...ws, role: auth.role }];
    }
    return this.repositories.workspaces.listWorkspacesForUser(auth.actor_id);
  }

  async listApiKeys(
    auth: AuthContext,
    workspaceId: string
  ): Promise<Array<Omit<ApiKeyRecord, 'key_hash'>>> {
    await this.requireWorkspaceAccess(auth, workspaceId, 'admin');
    const keys = await this.repositories.identity.listApiKeys(workspaceId);
    return keys.map(({ key_hash: _keyHash, ...key }) => key);
  }

  async createApiKey(
    auth: AuthContext,
    input: {
      workspace_id: string;
      project_id?: string | null;
      name: string;
      role: MemberRole;
      scopes?: string[];
      rotated_from_id?: string | null;
    }
  ): Promise<{ api_key: ApiKeyRecord; secret_key: string }> {
    await this.requireWorkspaceAccess(auth, input.workspace_id, 'admin', input.project_id ?? undefined);
    const name = input.name.trim();
    if (!name) throw new AuthError(400, 'INVALID_NAME', 'API key name is required.');

    const rawSecret = `rkit_live_${crypto.randomBytes(24).toString('base64url')}`;
    const prefix = rawSecret.slice(0, 16);
    const keyHash = crypto.createHash('sha256').update(rawSecret).digest('hex');

    if (input.project_id) {
      const project = await this.repositories.projects.getProject({
        workspace_id: input.workspace_id,
        project_id: input.project_id,
      });
      if (!project) {
        throw new AuthError(404, 'PROJECT_NOT_FOUND', 'API key project scope was not found in this workspace.');
      }
    }

    if (input.rotated_from_id) {
      const old = await this.repositories.identity.getApiKey(input.workspace_id, input.rotated_from_id);
      if (!old || old.revoked_at) {
        throw new AuthError(404, 'API_KEY_NOT_FOUND', 'API key to rotate was not found or is revoked.');
      }
    }
    const record: ApiKeyRecord = {
      api_key_id: `key_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
      workspace_id: input.workspace_id,
      project_id: input.project_id ?? null,
      name,
      prefix,
      key_hash: keyHash,
      role: input.role,
      scopes: input.scopes && input.scopes.length > 0 ? input.scopes : ['records:*', 'ledger:*', 'evidence:*'],
      created_by: auth.actor_id,
      created_at: new Date().toISOString(),
      rotated_from_id: input.rotated_from_id ?? null,
      revoked_at: null,
      last_used_at: null,
    };
    const audit = this.createAuditEntry({
      workspace_id: input.workspace_id,
      project_id: input.project_id ?? null,
      actor_id: auth.actor_id,
      action: input.rotated_from_id ? 'apikey.rotate' : 'apikey.create',
      resource_type: 'api_key',
      resource_id: record.api_key_id,
      outcome: 'allowed',
      detail: `API key '${name}' (${prefix}...) created with role ${input.role}`,
    });
    await this.repositories.transactions.createApiKeyWithAudit({
      apiKey: record,
      revokeApiKeyId: input.rotated_from_id ?? undefined,
      audit,
    });

    return { api_key: record, secret_key: rawSecret };
  }

  async revokeApiKey(auth: AuthContext, workspaceId: string, apiKeyId: string): Promise<ApiKeyRecord> {
    await this.requireWorkspaceAccess(auth, workspaceId, 'admin');
    const target = await this.repositories.identity.getApiKey(workspaceId, apiKeyId);
    if (!target) throw new AuthError(404, 'API_KEY_NOT_FOUND', 'API key not found.');
    const revokedAt = new Date().toISOString();
    const result = await this.repositories.transactions.revokeApiKeyWithAudit({
      workspaceId,
      apiKeyId,
      revokedAt,
      audit: this.createAuditEntry({
        workspace_id: workspaceId,
        project_id: target.project_id,
        actor_id: auth.actor_id,
        action: 'apikey.revoke',
        resource_type: 'api_key',
        resource_id: apiKeyId,
        outcome: 'allowed',
        detail: `API key '${target.name}' revoked`,
      }),
    });
    if (!result) throw new AuthError(404, 'API_KEY_NOT_FOUND', 'API key not found.');
    return result;
  }

  async recordAudit(entry: Omit<AuditLogEntry, 'audit_id' | 'created_at'>): Promise<void> {
    await this.repositories.transactions.appendAuditLog(this.createAuditEntry(entry));
  }

  private createAuditEntry(
    entry: Omit<AuditLogEntry, 'audit_id' | 'created_at'>
  ): AuditLogEntry {
    return {
      ...entry,
      audit_id: `aud_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
      created_at: new Date().toISOString(),
    };
  }
}
