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
  PlatformRepository,
  PublicUser,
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
  email: string;
  display_name: string;
  is_platform_admin: boolean;
  iat: number;
  exp: number;
}

export class IdentityEngine {
  private readonly sessionSecret: Buffer;
  private readonly envAdminPasscode: string;
  private readonly repo: PlatformRepository;

  constructor(
    repo: PlatformRepository,
    options?: { sessionSecret?: string; adminPasscode?: string }
  ) {
    this.repo = repo;
    const rawSecret = options?.sessionSecret ?? process.env.ROCKIT_SESSION_SECRET;
    this.sessionSecret =
      rawSecret && rawSecret.trim().length >= 16
        ? Buffer.from(rawSecret.trim(), 'utf8')
        : crypto.randomBytes(32);
    this.envAdminPasscode = (options?.adminPasscode ?? process.env.ROCKIT_ADMIN_PASSCODE ?? '').trim();
  }

  getBootstrapStatus(): {
    needs_bootstrap: boolean;
    has_env_admin_passcode: boolean;
    user_count: number;
  } {
    const state = this.repo.readState();
    return {
      needs_bootstrap: state.users.length === 0,
      has_env_admin_passcode: this.envAdminPasscode.length > 0,
      user_count: state.users.length,
    };
  }

  private issueToken(user: UserAccount): string {
    const now = Math.floor(Date.now() / 1000);
    const payload: SessionPayload = {
      sub: user.user_id,
      email: user.email,
      display_name: user.display_name,
      is_platform_admin: user.is_platform_admin,
      iat: now,
      exp: now + 60 * 60 * 12, // 12 hours
    };
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', this.sessionSecret).update(encoded).digest('base64url');
    return `rkits_${encoded}.${sig}`;
  }

  verifySessionToken(token: string): AuthContext | null {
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

    try {
      const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
      if (payload.exp < Math.floor(Date.now() / 1000)) return null;
      const user = this.repo.readState().users.find((u) => u.user_id === payload.sub);
      if (!user) return null;
      return {
        kind: 'session',
        actor_id: user.user_id,
        email: user.email,
        display_name: user.display_name,
        is_platform_admin: user.is_platform_admin,
        scopes: ['*'],
      };
    } catch {
      return null;
    }
  }

  verifyApiKey(rawKey: string): AuthContext | null {
    if (!rawKey.startsWith('rkit_')) return null;
    const keyHash = crypto.createHash('sha256').update(rawKey).digest('hex');
    const state = this.repo.readState();
    const record = state.api_keys.find((k) => k.key_hash === keyHash && !k.revoked_at);
    if (!record) return null;

    this.repo.mutateState((s) => {
      const target = s.api_keys.find((k) => k.api_key_id === record.api_key_id);
      if (target) target.last_used_at = new Date().toISOString();
    });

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

  authenticateRequest(authHeader?: string, apiKeyHeader?: string): AuthContext {
    if (apiKeyHeader && apiKeyHeader.trim().length > 0) {
      const ctx = this.verifyApiKey(apiKeyHeader.trim());
      if (!ctx) {
        throw new AuthError(401, 'INVALID_API_KEY', 'API key is invalid or revoked.');
      }
      return ctx;
    }
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice('Bearer '.length).trim();
      const ctx = this.verifySessionToken(token);
      if (!ctx) {
        throw new AuthError(401, 'INVALID_SESSION', 'Session token is invalid or expired.');
      }
      return ctx;
    }
    throw new AuthError(401, 'AUTH_REQUIRED', 'Authentication required via Bearer token or X-API-Key.');
  }

  bootstrapAdmin(input: {
    email: string;
    display_name: string;
    password: string;
  }): { user: PublicUser; token: string } {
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

    const user = this.repo.mutateState((state) => {
      if (state.users.length > 0) {
        throw new AuthError(409, 'ALREADY_BOOTSTRAPPED', 'Platform admin has already been claimed.');
      }
      const { hash, salt } = hashPasswordScrypt(input.password);
      const account: UserAccount = {
        user_id: `usr_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
        email,
        display_name: displayName,
        password_hash: hash,
        password_salt: salt,
        is_platform_admin: true,
        created_at: new Date().toISOString(),
      };
      state.users.push(account);
      this.appendAuditInternal(state.audit_logs, {
        workspace_id: null,
        project_id: null,
        actor_id: account.user_id,
        action: 'auth.bootstrap_admin',
        resource_type: 'user',
        resource_id: account.user_id,
        outcome: 'allowed',
        detail: `Initial platform admin claimed by ${email}`,
      });
      return account;
    });

    return { user: toPublicUser(user), token: this.issueToken(user) };
  }

  register(input: {
    email: string;
    display_name: string;
    password: string;
  }): { user: PublicUser; token: string } {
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

    const user = this.repo.mutateState((state) => {
      if (state.users.some((u) => u.email === email)) {
        throw new AuthError(409, 'EMAIL_TAKEN', 'An account with this email already exists.');
      }
      const { hash, salt } = hashPasswordScrypt(input.password);
      const isFirst = state.users.length === 0;
      const account: UserAccount = {
        user_id: `usr_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
        email,
        display_name: displayName,
        password_hash: hash,
        password_salt: salt,
        is_platform_admin: isFirst,
        created_at: new Date().toISOString(),
      };
      state.users.push(account);
      this.appendAuditInternal(state.audit_logs, {
        workspace_id: null,
        project_id: null,
        actor_id: account.user_id,
        action: 'auth.register',
        resource_type: 'user',
        resource_id: account.user_id,
        outcome: 'allowed',
        detail: `User registered: ${email}`,
      });
      return account;
    });

    return { user: toPublicUser(user), token: this.issueToken(user) };
  }

  login(input: { email: string; password: string }): { user: PublicUser; token: string } {
    const email = input.email.trim().toLowerCase();
    const state = this.repo.readState();
    const user = state.users.find((u) => u.email === email);

    // Support ROCKIT_ADMIN_PASSCODE override for platform admin if configured via server env
    if (
      user &&
      user.is_platform_admin &&
      this.envAdminPasscode.length > 0 &&
      input.password.length === this.envAdminPasscode.length &&
      crypto.timingSafeEqual(Buffer.from(input.password), Buffer.from(this.envAdminPasscode))
    ) {
      this.recordAudit({
        workspace_id: null,
        project_id: null,
        actor_id: user.user_id,
        action: 'auth.login',
        resource_type: 'user',
        resource_id: user.user_id,
        outcome: 'allowed',
        detail: 'Platform admin authenticated via configured server passcode',
      });
      return { user: toPublicUser(user), token: this.issueToken(user) };
    }

    if (!user || !verifyPasswordScrypt(input.password, user.password_hash, user.password_salt)) {
      this.recordAudit({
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

    this.recordAudit({
      workspace_id: null,
      project_id: null,
      actor_id: user.user_id,
      action: 'auth.login',
      resource_type: 'user',
      resource_id: user.user_id,
      outcome: 'allowed',
      detail: `Authenticated ${email}`,
    });

    return { user: toPublicUser(user), token: this.issueToken(user) };
  }

  /**
   * Resolves the caller's role in a specific workspace (tenant isolation boundary).
   */
  getWorkspaceRole(auth: AuthContext, workspaceId: string): MemberRole | null {
    if (auth.kind === 'api_key') {
      if (auth.workspace_id !== workspaceId) return null;
      return auth.role ?? null;
    }
    const state = this.repo.readState();
    const membership = state.memberships.find(
      (m) => m.workspace_id === workspaceId && m.user_id === auth.actor_id
    );
    return membership?.role ?? null;
  }

  requireWorkspaceAccess(
    auth: AuthContext,
    workspaceId: string,
    minRole: MemberRole = 'viewer',
    projectId?: string
  ): MemberRole {
    const role = this.getWorkspaceRole(auth, workspaceId);
    if (!role) {
      this.recordAudit({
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
    if (auth.kind === 'api_key' && auth.project_id && projectId && auth.project_id !== projectId) {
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

  listAccessibleWorkspaces(auth: AuthContext): Array<Workspace & { role: MemberRole }> {
    const state = this.repo.readState();
    if (auth.kind === 'api_key') {
      const ws = state.workspaces.find((w) => w.workspace_id === auth.workspace_id);
      if (!ws || !auth.role) return [];
      return [{ ...ws, role: auth.role }];
    }
    const memberships = state.memberships.filter((m) => m.user_id === auth.actor_id);
    const result: Array<Workspace & { role: MemberRole }> = [];
    for (const m of memberships) {
      const ws = state.workspaces.find((w) => w.workspace_id === m.workspace_id);
      if (ws) result.push({ ...ws, role: m.role });
    }
    return result;
  }

  createApiKey(
    auth: AuthContext,
    input: {
      workspace_id: string;
      project_id?: string | null;
      name: string;
      role: MemberRole;
      scopes?: string[];
      rotated_from_id?: string | null;
    }
  ): { api_key: ApiKeyRecord; secret_key: string } {
    this.requireWorkspaceAccess(auth, input.workspace_id, 'admin', input.project_id ?? undefined);
    const name = input.name.trim();
    if (!name) throw new AuthError(400, 'INVALID_NAME', 'API key name is required.');

    const rawSecret = `rkit_live_${crypto.randomBytes(24).toString('base64url')}`;
    const prefix = rawSecret.slice(0, 16);
    const keyHash = crypto.createHash('sha256').update(rawSecret).digest('hex');

    const record = this.repo.mutateState((state) => {
      if (input.rotated_from_id) {
        const old = state.api_keys.find(
          (k) => k.api_key_id === input.rotated_from_id && k.workspace_id === input.workspace_id
        );
        if (old && !old.revoked_at) {
          old.revoked_at = new Date().toISOString();
        }
      }
      const created: ApiKeyRecord = {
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
      state.api_keys.push(created);
      this.appendAuditInternal(state.audit_logs, {
        workspace_id: input.workspace_id,
        project_id: input.project_id ?? null,
        actor_id: auth.actor_id,
        action: input.rotated_from_id ? 'apikey.rotate' : 'apikey.create',
        resource_type: 'api_key',
        resource_id: created.api_key_id,
        outcome: 'allowed',
        detail: `API key '${name}' (${prefix}...) created with role ${input.role}`,
      });
      return created;
    });

    return { api_key: record, secret_key: rawSecret };
  }

  revokeApiKey(auth: AuthContext, workspaceId: string, apiKeyId: string): ApiKeyRecord {
    this.requireWorkspaceAccess(auth, workspaceId, 'admin');
    return this.repo.mutateState((state) => {
      const target = state.api_keys.find(
        (k) => k.api_key_id === apiKeyId && k.workspace_id === workspaceId
      );
      if (!target) throw new AuthError(404, 'API_KEY_NOT_FOUND', 'API key not found.');
      target.revoked_at = new Date().toISOString();
      this.appendAuditInternal(state.audit_logs, {
        workspace_id: workspaceId,
        project_id: target.project_id,
        actor_id: auth.actor_id,
        action: 'apikey.revoke',
        resource_type: 'api_key',
        resource_id: apiKeyId,
        outcome: 'allowed',
        detail: `API key '${target.name}' revoked`,
      });
      return target;
    });
  }

  recordAudit(entry: Omit<AuditLogEntry, 'audit_id' | 'created_at'>): void {
    this.repo.mutateState((state) => {
      this.appendAuditInternal(state.audit_logs, entry);
    });
  }

  private appendAuditInternal(
    logs: AuditLogEntry[],
    entry: Omit<AuditLogEntry, 'audit_id' | 'created_at'>
  ): void {
    logs.push({
      ...entry,
      audit_id: `aud_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
      created_at: new Date().toISOString(),
    });
    if (logs.length > 2000) {
      logs.splice(0, logs.length - 2000);
    }
  }
}
