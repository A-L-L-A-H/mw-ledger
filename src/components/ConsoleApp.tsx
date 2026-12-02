import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, LogOut, Menu, X } from 'lucide-react';
import type { Project, PublicUser, Workspace } from '../../packages/contracts';
import { apiRequest, setAuthToken } from '../lib/api';
import { AuthGate } from './console/AuthGate';
import { AutomationViews } from './console/AutomationViews';
import { BuildShopViews } from './console/BuildShopViews';
import { ControlRoomViews } from './console/ControlRoomViews';
import { LedgerViews } from './console/LedgerViews';
import { ObservatoryAndLabViews } from './console/ObservatoryAndLabViews';
import {
  CONSOLE_NAV_GROUPS,
  type ConsoleContextProps,
  type ConsoleSectionId,
} from './console/types';

interface ConsoleAppProps {
  onBackToSite: () => void;
}

export function ConsoleApp({ onBackToSite }: ConsoleAppProps) {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [workspaces, setWorkspaces] = useState<Array<Workspace & { role: string }>>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [section, setSection] = useState<ConsoleSectionId>('overview');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const refreshContext = useCallback(
    async (preferredWorkspaceId?: string, preferredProjectId?: string) => {
      const wsRes = await apiRequest<{ workspaces: Array<Workspace & { role: string }> }>(
        'GET',
        '/v1/workspaces'
      );
      setWorkspaces(wsRes.workspaces);

      const nextWsId =
        preferredWorkspaceId ??
        (wsRes.workspaces.some((w) => w.workspace_id === activeWorkspaceId)
          ? activeWorkspaceId
          : wsRes.workspaces[0]?.workspace_id ?? null);

      setActiveWorkspaceId(nextWsId);

      if (nextWsId) {
        const projRes = await apiRequest<{ projects: Project[] }>(
          'GET',
          `/v1/workspaces/${nextWsId}/projects`
        );
        setProjects(projRes.projects);
        const nextProjId =
          preferredProjectId ??
          (projRes.projects.some((p) => p.project_id === activeProjectId)
            ? activeProjectId
            : projRes.projects[0]?.project_id ?? null);
        setActiveProjectId(nextProjId);
      } else {
        setProjects([]);
        setActiveProjectId(null);
      }
    },
    [activeWorkspaceId, activeProjectId]
  );

  useEffect(() => {
    if (user) {
      void refreshContext();
    }
  }, [user]);

  const handleSelectWorkspace = async (workspaceId: string) => {
    setActiveWorkspaceId(workspaceId);
    const projRes = await apiRequest<{ projects: Project[] }>(
      'GET',
      `/v1/workspaces/${workspaceId}/projects`
    );
    setProjects(projRes.projects);
    setActiveProjectId(projRes.projects[0]?.project_id ?? null);
  };

  const handleSignOut = () => {
    setAuthToken(null);
    setUser(null);
    setWorkspaces([]);
    setProjects([]);
    setActiveWorkspaceId(null);
    setActiveProjectId(null);
  };

  if (!user) {
    return (
      <AuthGate
        onAuthenticated={(u) => setUser(u)}
        onBackToSite={onBackToSite}
      />
    );
  }

  const activeWorkspace = workspaces.find((w) => w.workspace_id === activeWorkspaceId) ?? null;
  const activeProject = projects.find((p) => p.project_id === activeProjectId) ?? null;

  const ctx: ConsoleContextProps = {
    user,
    workspaces,
    activeWorkspace,
    projects,
    activeProject,
    onSelectWorkspace: (id) => {
      void handleSelectWorkspace(id);
    },
    onSelectProject: (id) => setActiveProjectId(id),
    onRefreshContext: refreshContext,
    onNavigate: (next) => {
      setSection(next);
      setMobileNavOpen(false);
    },
  };

  const renderSection = () => {
    if (['overview', 'workspaces', 'projects', 'environments'].includes(section)) {
      return <ControlRoomViews section={section} ctx={ctx} />;
    }
    if (['models', 'data', 'identity', 'storage'].includes(section)) {
      return <BuildShopViews section={section} ctx={ctx} />;
    }
    if (['streams', 'ledger', 'evidence', 'integrity', 'provenance'].includes(section)) {
      return <LedgerViews section={section} ctx={ctx} />;
    }
    if (['realtime', 'functions', 'webhooks', 'workflows'].includes(section)) {
      return <AutomationViews section={section} ctx={ctx} />;
    }
    return <ObservatoryAndLabViews section={section} ctx={ctx} />;
  };

  const activeNavLabel =
    CONSOLE_NAV_GROUPS.flatMap((g) => g.items).find((i) => i.id === section)?.label ?? 'Overview';

  return (
    <div className="min-h-screen bg-[#FAF7F0] text-[#111111] flex flex-col">
      {/* Compact Console Top Bar */}
      <header className="sticky top-0 z-30 h-14 bg-[#111111] text-[#F6F0E4] border-b border-[#111111] px-4 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            aria-label="Toggle console menu"
            onClick={() => setMobileNavOpen((v) => !v)}
            className="lg:hidden p-1.5 text-[#F6F0E4] hover:text-[#FFD426] cursor-pointer"
          >
            {mobileNavOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
          <span className="font-display font-extrabold text-base tracking-tight whitespace-nowrap shrink-0 text-[#FFD426]">
            ROCK IT @ IT!
          </span>
          <span className="hidden sm:inline text-xs font-mono text-[#EBE2D0]/60">/</span>
          <span className="hidden sm:inline text-xs font-mono text-[#EBE2D0] truncate">
            {activeWorkspace ? activeWorkspace.name : 'No Workspace'}
            {activeProject ? ` / ${activeProject.name}` : ''}
            {` / ${activeNavLabel}`}
          </span>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          {workspaces.length > 0 && (
            <select
              aria-label="Active workspace"
              value={activeWorkspaceId ?? ''}
              onChange={(e) => void handleSelectWorkspace(e.target.value)}
              className="hidden md:block bg-[#222222] text-[#F6F0E4] border border-[#F6F0E4]/25 px-2.5 py-1 text-xs font-mono max-w-[160px]"
            >
              {workspaces.map((w) => (
                <option key={w.workspace_id} value={w.workspace_id}>
                  {w.name}
                </option>
              ))}
            </select>
          )}
          {projects.length > 0 && (
            <select
              aria-label="Active project"
              value={activeProjectId ?? ''}
              onChange={(e) => setActiveProjectId(e.target.value)}
              className="hidden md:block bg-[#222222] text-[#F6F0E4] border border-[#F6F0E4]/25 px-2.5 py-1 text-xs font-mono max-w-[180px]"
            >
              {projects.map((p) => (
                <option key={p.project_id} value={p.project_id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={onBackToSite}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-mono text-[#EBE2D0] hover:text-[#FFD426] cursor-pointer whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Site
          </button>

          <button
            type="button"
            onClick={handleSignOut}
            aria-label="Sign out"
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-mono bg-[#FF5412] text-[#FFFFFF] hover:bg-[#D93F04] cursor-pointer whitespace-nowrap shrink-0"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </header>

      <div className="flex-1 flex min-h-0">
        {/* Sidebar Navigation (6 Official Console Groups) */}
        <aside
          className={`${
            mobileNavOpen ? 'block fixed inset-y-14 left-0 z-20 w-64 shadow-xl' : 'hidden'
          } lg:block lg:static lg:w-60 shrink-0 bg-[#F6F0E4] border-r border-[#111111]/20 overflow-y-auto`}
        >
          <nav aria-label="Console navigation" className="p-3 space-y-3">
            {CONSOLE_NAV_GROUPS.map((grp) => (
              <div key={grp.group}>
                <p className="px-2 text-[10px] font-mono font-bold tracking-wider text-[#4A463F] uppercase">
                  {grp.group}
                </p>
                <ul className="mt-1 space-y-0.5">
                  {grp.items.map((item) => {
                    const active = section === item.id;
                    return (
                      <li key={item.id}>
                        <button
                          type="button"
                          onClick={() => ctx.onNavigate(item.id)}
                          className={`w-full text-left px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap truncate ${
                            active
                              ? 'bg-[#111111] text-[#FFD426]'
                              : 'text-[#111111] hover:bg-[#EBE2D0]'
                          }`}
                        >
                          {item.label}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </nav>
        </aside>

        {/* Main Dense Console Viewport */}
        <main className="flex-1 min-w-0 p-6 lg:p-8 overflow-y-auto">
          <div className="max-w-6xl mx-auto">{renderSection()}</div>
        </main>
      </div>
    </div>
  );
}
