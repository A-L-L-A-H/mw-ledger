/**
 * ROCK IT @ IT! — OpenAPI 3.1.0 Specification Generator
 * Versioned REST API contract for /v1/* endpoints.
 */
export function buildOpenApiSpec(serverUrl = '/'): Record<string, unknown> {
  return {
    openapi: '3.1.0',
    info: {
      title: 'ROCK IT @ IT! Platform API',
      version: '1.0.0',
      description:
        'Verifiable ledger and Cloudflare-native backend platform from MoonWitness: The Witness Universe. Every Act Leaves a Trace.',
    },
    servers: [{ url: serverUrl }],
    components: {
      securitySchemes: {
        BearerAuth: { type: 'http', scheme: 'bearer' },
        ApiKeyAuth: { type: 'apiKey', in: 'header', name: 'X-API-Key' },
      },
    },
    security: [{ BearerAuth: [] }, { ApiKeyAuth: [] }],
    paths: {
      '/v1/health': {
        get: { summary: 'Platform health & signing key status', tags: ['System'], security: [] },
      },
      '/v1/openapi.json': {
        get: { summary: 'OpenAPI 3.1.0 specification', tags: ['System'], security: [] },
      },
      '/v1/auth/status': {
        get: { summary: 'Check initial admin bootstrap state', tags: ['Auth'], security: [] },
      },
      '/v1/auth/bootstrap': {
        post: { summary: 'Claim first platform admin account (one-time)', tags: ['Auth'], security: [] },
      },
      '/v1/auth/register': {
        post: { summary: 'Register a new user account', tags: ['Auth'], security: [] },
      },
      '/v1/auth/login': {
        post: { summary: 'Authenticate and receive Bearer session token', tags: ['Auth'], security: [] },
      },
      '/v1/workspaces': {
        get: { summary: 'List authorized workspaces for caller', tags: ['Workspaces'] },
        post: { summary: 'Create a tenant-isolated workspace', tags: ['Workspaces'] },
      },
      '/v1/workspaces/{workspaceId}/projects': {
        get: { summary: 'List projects in workspace', tags: ['Projects'] },
        post: { summary: 'Create a project with dev/staging/prod environments', tags: ['Projects'] },
      },
      '/v1/workspaces/{workspaceId}/api-keys': {
        get: { summary: 'List workspace API keys (prefix + metadata only)', tags: ['Identity'] },
        post: { summary: 'Issue or rotate a scoped API key', tags: ['Identity'] },
      },
      '/v1/workspaces/{workspaceId}/projects/{projectId}/models': {
        get: { summary: 'List model schemas', tags: ['Model Studio'] },
        post: { summary: 'Create a typed model schema and v1 migration', tags: ['Model Studio'] },
      },
      '/v1/workspaces/{workspaceId}/projects/{projectId}/records/{modelSlug}': {
        get: { summary: 'Query dynamic records with typed filters & pagination', tags: ['Data Explorer'] },
        post: { summary: 'Validate and create a record for a model', tags: ['Data Explorer'] },
      },
      '/v1/workspaces/{workspaceId}/projects/{projectId}/ledger/events': {
        get: { summary: 'List append-only Raqib–Atid ledger events', tags: ['Ledger'] },
        post: { summary: 'Append a cryptographically chained & signed event', tags: ['Ledger'] },
      },
      '/v1/workspaces/{workspaceId}/projects/{projectId}/ledger/streams/{streamId}/verify': {
        get: { summary: 'Independently verify stream sequence, hash chain, and Ed25519 signatures', tags: ['Integrity'] },
      },
      '/v1/workspaces/{workspaceId}/projects/{projectId}/ledger/streams/{streamId}/seal': {
        post: { summary: 'Seal unarchived stream events into a signed Merkle checkpoint segment', tags: ['Integrity'] },
      },
      '/v1/workspaces/{workspaceId}/projects/{projectId}/evidence': {
        get: { summary: 'List Evidence Vault objects', tags: ['Evidence Vault'] },
        post: { summary: 'Upload content-addressed SHA-256 verified evidence', tags: ['Evidence Vault'] },
      },
      '/v1/workspaces/{workspaceId}/projects/{projectId}/evidence/{evidenceId}/download': {
        get: { summary: 'Authorized evidence download with SHA-256 check', tags: ['Evidence Vault'] },
      },
      '/v1/workspaces/{workspaceId}/projects/{projectId}/provenance': {
        get: { summary: 'Fetch provenance entities, relations, correction chains, and timeline', tags: ['Provenance'] },
      },
      '/v1/workspaces/{workspaceId}/projects/{projectId}/webhooks': {
        get: { summary: 'List SSRF-validated webhook subscriptions', tags: ['Automation'] },
        post: { summary: 'Register a webhook subscription', tags: ['Automation'] },
      },
      '/v1/workspaces/{workspaceId}/projects/{projectId}/workflows': {
        get: { summary: 'List durable workflows & human approval steps', tags: ['Automation'] },
        post: { summary: 'Start a human-approval workflow instance', tags: ['Automation'] },
      },
      '/v1/workspaces/{workspaceId}/projects/{projectId}/analytics': {
        get: { summary: 'Authoritative project counts and operational breakdown', tags: ['Observatory'] },
      },
    },
  };
}
