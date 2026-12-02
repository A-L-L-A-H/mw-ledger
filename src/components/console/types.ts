import type { Project, PublicUser, Workspace } from '../../../packages/contracts';

export type ConsoleSectionId =
  | 'overview'
  | 'workspaces'
  | 'projects'
  | 'environments'
  | 'models'
  | 'data'
  | 'identity'
  | 'storage'
  | 'streams'
  | 'ledger'
  | 'evidence'
  | 'integrity'
  | 'provenance'
  | 'realtime'
  | 'functions'
  | 'webhooks'
  | 'workflows'
  | 'analytics'
  | 'logs'
  | 'usage'
  | 'health'
  | 'api-explorer'
  | 'sdk'
  | 'cli'
  | 'docs'
  | 'settings';

export interface ConsoleNavGroup {
  group: string;
  items: Array<{ id: ConsoleSectionId; label: string }>;
}

export const CONSOLE_NAV_GROUPS: ConsoleNavGroup[] = [
  {
    group: 'Control Room',
    items: [
      { id: 'overview', label: 'Overview' },
      { id: 'workspaces', label: 'Workspaces' },
      { id: 'projects', label: 'Projects' },
      { id: 'environments', label: 'Environments' },
    ],
  },
  {
    group: 'Build Shop',
    items: [
      { id: 'models', label: 'Model Studio' },
      { id: 'data', label: 'Data Explorer' },
      { id: 'identity', label: 'Identity' },
      { id: 'storage', label: 'Storage' },
    ],
  },
  {
    group: 'The Ledger',
    items: [
      { id: 'streams', label: 'Event Streams' },
      { id: 'ledger', label: 'Ledger Explorer' },
      { id: 'evidence', label: 'Evidence Vault' },
      { id: 'integrity', label: 'Integrity Check' },
      { id: 'provenance', label: 'Provenance Graph' },
    ],
  },
  {
    group: 'Automation Garage',
    items: [
      { id: 'realtime', label: 'Realtime' },
      { id: 'functions', label: 'Functions & Outbox' },
      { id: 'webhooks', label: 'Webhooks' },
      { id: 'workflows', label: 'Workflows' },
    ],
  },
  {
    group: 'Observatory',
    items: [
      { id: 'analytics', label: 'Analytics' },
      { id: 'logs', label: 'Audit Logs' },
      { id: 'usage', label: 'Usage' },
      { id: 'health', label: 'System Health' },
    ],
  },
  {
    group: 'Developer Lab',
    items: [
      { id: 'api-explorer', label: 'API Explorer' },
      { id: 'sdk', label: 'SDK' },
      { id: 'cli', label: 'CLI' },
      { id: 'docs', label: 'Documentation' },
      { id: 'settings', label: 'Settings' },
    ],
  },
];

export interface ConsoleContextProps {
  user: PublicUser;
  workspaces: Array<Workspace & { role: string }>;
  activeWorkspace: (Workspace & { role: string }) | null;
  projects: Project[];
  activeProject: Project | null;
  onSelectWorkspace: (workspaceId: string) => void;
  onSelectProject: (projectId: string) => void;
  onRefreshContext: (preferredWorkspaceId?: string, preferredProjectId?: string) => Promise<void>;
  onNavigate: (section: ConsoleSectionId) => void;
}
