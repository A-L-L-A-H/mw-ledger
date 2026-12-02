/**
 * ROCK IT @ IT! — First-Party TypeScript SDK (v1)
 * Explicit contract client for MoonWitness, ROCKSOUL, MYLUFT, A-L-L-A-H.COM,
 * ARSY, SIDRA, HUMAN-PEN, and external developer applications.
 */
import type {
  AppendEventInput,
  DynamicRecord,
  EvidenceObject,
  LedgerEvent,
  ModelDefinition,
  StreamVerificationReport,
} from '../contracts';

export interface RockItClientConfig {
  baseUrl: string;
  apiKey?: string;
  bearerToken?: string;
  workspaceId: string;
  projectId: string;
}

export class RockItClient {
  private readonly baseUrl: string;

  constructor(private readonly config: RockItClientConfig) {
    this.baseUrl = config.baseUrl.replace(/\/$/, '');
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.config.apiKey) h['X-API-Key'] = this.config.apiKey;
    if (this.config.bearerToken) h['Authorization'] = `Bearer ${this.config.bearerToken}`;
    return h;
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: this.headers(),
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error((data as { error?: string }).error || `HTTP ${res.status}`);
    }
    return data as T;
  }

  private get projectPrefix(): string {
    return `/v1/workspaces/${this.config.workspaceId}/projects/${this.config.projectId}`;
  }

  listModels(): Promise<{ models: ModelDefinition[] }> {
    return this.request('GET', `${this.projectPrefix}/models`);
  }

  createRecord(modelSlug: string, data: Record<string, unknown>): Promise<{ record: DynamicRecord }> {
    return this.request('POST', `${this.projectPrefix}/records/${modelSlug}`, { data });
  }

  listRecords(modelSlug: string): Promise<{ total: number; records: DynamicRecord[] }> {
    return this.request('GET', `${this.projectPrefix}/records/${modelSlug}`);
  }

  appendEvent(
    input: Omit<AppendEventInput, 'tenant_id' | 'project_id' | 'actor_id'>
  ): Promise<{ event: LedgerEvent; idempotent_replay: boolean }> {
    return this.request('POST', `${this.projectPrefix}/ledger/events`, input);
  }

  verifyStream(streamId: string): Promise<{ report: StreamVerificationReport }> {
    return this.request(
      'GET',
      `${this.projectPrefix}/ledger/streams/${encodeURIComponent(streamId)}/verify`
    );
  }

  listEvidence(): Promise<{ evidence: EvidenceObject[] }> {
    return this.request('GET', `${this.projectPrefix}/evidence`);
  }
}
