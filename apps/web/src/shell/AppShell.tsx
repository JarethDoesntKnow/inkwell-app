import { removeDeletedDocuments } from '../kernel/document/removeDeletedDocuments.js';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Command as CmdIcon, FilePlus2, FolderOpen, Keyboard, LayoutGrid, Network, PanelLeft, Settings, Search, Printer, BarChart3, Waypoints, Home, Presentation, Target } from 'lucide-react';
import { useStore, useLayoutFor, allLeaves } from '../lib/store.js';
import { api, cachedApi, ApiError } from '../lib/api.js';
import { executeCommand, useGlobalHotkeys } from '../lib/commands.js';
import { useMobileKeyboard } from '../lib/useMobileKeyboard.js';
import { getOpenModalCount, subscribeModalStack } from '../kernel/ui/ModalFrame.js';
import { newDocument } from '../kernel/document/createDocument.js';
import { refreshProject, refreshProjects } from '../kernel/document/refreshProject.js';
import { navigate } from '../kernel/navigation/location.js';
import { allConnections } from '../kernel/sync/connections.js';
import { viewsFor } from '../kernel/editor/registry.js';
import { Workspace } from './Workspace.js';
import { LeftSidebar } from './LeftSidebar.js';
import { RightSidebar } from './RightSidebar.js';
import { StatusBar } from './StatusBar.js';
import { Modals } from './Modals.js';
import { Toasts } from './Toasts.js';
import { webModules } from '../core/modules/current.js';
import { ProjectEffectHost, ShellSlot } from '../core/modules/hosts.js';

export function AppShell({ path }: { path: string }) {
  useMobileKeyboard();
  const projectId = useStore((s) => s.projectId);
  const projects = useStore((s) => s.projects);
  const leftOpen = useStore((s) => s.leftOpen);
  const rightOpen = useStore((s) => s.rightOpen);
  const painted = useRef(false);
  useEffect(() => { painted.current = true; }, []);
  const leftWidth = useStore((s) => s.leftWidth);
  const rightWidth = useStore((s) => s.rightWidth);
  const me = useStore((s) => s.me)!;
  const set = useStore((s) => s.set);
  const fileInput = useRef<HTMLInputElement>(null);
  const importTarget = useRef<{ docId?: string } | null>(null);
  const workspaceRef = useRef<HTMLElement>(null);

  // keep the URL and the active document in sync with the active tab
  useEffect(() => {
    const sync = (s: ReturnType<typeof useStore.getState>) => {
      const leaf = allLeaves(s.layout).find((l) => l.id === s.activeLeaf);
      const tab = leaf?.tabs.find((t) => t.id === leaf.active);
      if (!s.projectId) return;
      const want = tab?.docId && ['script', 'notes', 'mindmap'].includes(tab.kind) ? `/p/${s.projectId}/d/${tab.docId}` : `/p/${s.projectId}`;
      if (location.pathname !== want && location.pathname.startsWith('/p/')) history.replaceState(null, '', want + location.search);
      if (tab?.docId && tab.docId !== s.activeDocId) useStore.setState({ activeDocId: tab.docId, activeView: tab.kind === 'script' ? viewsFor(tab.docId)[0] ?? null : s.activeView });
    };
    sync(useStore.getState());
    return useStore.subscribe((s, prev) => {
      if (s.layout === prev.layout && s.activeLeaf === prev.activeLeaf) return;
      sync(s);
    });
  }, []);

  // route -> project / document
  const m = path.match(/^\/p\/([\w-]+)(?:\/d\/([\w-]+))?/);
  const routeProject = m?.[1] || null;
  const routeDoc = m?.[2] || null;
  const routeKey = routeProject && routeDoc ? `${routeProject}/${routeDoc}` : null;
  const [settledRoute, setSettledRoute] = useState<string | null>(null);
  const activeTabDocId = useStore((st) => {
    const leaf = allLeaves(st.layout).find((l) => l.id === st.activeLeaf);
    return leaf?.tabs.find((t) => t.id === leaf.active)?.docId ?? null;
  });

  useEffect(() => {
    cachedApi<{ projects: typeof projects }>('/api/projects')
      .then((r) => useStore.setState({ projects: r.projects }))
      .catch((e) => useStore.getState().toast((e as Error).message, 'error'));
  }, []);

  useEffect(() => {
    if (routeProject === projectId) return;
    let cancelled = false;
    useLayoutFor(routeProject);
    if (routeProject) {
      localStorage.setItem('inkwell:lastProject', routeProject);
      api(`projects/${routeProject}`)
        .then((r) => {
          const p = (r as { project: (typeof projects)[number] }).project;
          useStore.setState({ projects: [...useStore.getState().projects.filter((x) => x.id !== p.id), p] });
          if (!cancelled && routeKey && !p.documents.some((d) => d.id === routeDoc)) setSettledRoute(routeKey);
        })
        .catch((e: ApiError) => {
          if (e.status === 423) set({ modal: { kind: 'unlock', projectId: routeProject } });
          else if (e.status !== 0) useStore.getState().toast(e.message, 'error');
          if (!cancelled && routeKey) setSettledRoute(routeKey);
        });
      api<{ members: never[] }>(`projects/${routeProject}/members`)
        .then((r) => useStore.setState({ members: r.members }))
        .catch(() => undefined);
    }
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeProject]);

  // open the routed document once its kind is known (opening it before the
  // document list arrives would open a note or mind map as a script)
  const routeDocKind = useStore((st) => (routeDoc ? st.projects.find((x) => x.id === routeProject)?.documents.find((x) => x.id === routeDoc)?.kind : undefined));
  const routeProjectLoaded = useStore((st) => !!st.projects.find((x) => x.id === routeProject));
  useEffect(() => {
    if (!routeDoc || projectId !== routeProject) return;
    if (!routeDocKind) {
      // a document the list doesn't know yet (just created elsewhere): refresh once
      if (routeProjectLoaded) {
        let cancelled = false;
        void refreshProject().finally(() => {
          if (cancelled || !routeKey) return;
          const has = useStore.getState().projects.find((x) => x.id === routeProject)?.documents.some((d) => d.id === routeDoc);
          if (!has) setSettledRoute(routeKey);
        });
        return () => { cancelled = true; };
      }
      return;
    }
    const kind = routeDocKind === 'notes' ? 'notes' : routeDocKind === 'mindmap' ? 'mindmap' : 'script';
    useStore.getState().openTab({ kind, docId: routeDoc }, { passive: !useStore.getState().activeDocId });
    if (routeKey) setSettledRoute(routeKey);
  }, [routeDoc, projectId, routeProject, routeDocKind, routeProjectLoaded, routeKey]);

  useEffect(() => {
    if (routeKey && projectId === routeProject && activeTabDocId === routeDoc) setSettledRoute(routeKey);
  }, [routeKey, projectId, routeProject, activeTabDocId, routeDoc]);

  const waitingForRouteDoc = !!routeKey && settledRoute !== routeKey && !(projectId === routeProject && activeTabDocId === routeDoc);

  // permissions changed while connected (role change, removal)
  useEffect(() => {
    let last = 0;
    let lastKey = '';
    const on = (e: Event) => {
      const m = (e as CustomEvent).detail as { revoked?: boolean; locked?: boolean; role?: string; reason?: string; docId?: string };
      // a password was added or changed: unlock again with the new one
      const pid = useStore.getState().projectId;
      if (m.reason === 'document-deleted' && m.docId) {
        removeDeletedDocuments([m.docId]);
        return;
      }
      if (m.revoked && (m.locked || m.reason === 'project-locked') && pid) {
        if (useStore.getState().modal?.kind !== 'unlock') {
          useStore.getState().set({ modal: { kind: 'unlock', projectId: pid } });
          useStore.getState().toast('This project now has a new password. Enter it to keep working.', 'info');
        }
        return;
      }
      if (m.revoked) {
        if (location.pathname !== '/') {
          navigate('/');
          useStore.getState().toast('Your access to this project was removed.', 'error');
        }
        void refreshProjects().catch(() => undefined);
        return;
      }
      void refreshProject();
      // one change arrives once per open connection (script, comments, chat…): show it once
      const key = JSON.stringify([m.role, (m as { revisionAdmin?: boolean }).revisionAdmin, (m as { readOnly?: boolean }).readOnly]);
      if (key === lastKey && Date.now() - last < 2000) return;
      last = Date.now();
      lastKey = key;
      const x = m as { revisionAdminChanged?: boolean; revisionAdmin?: boolean };
      if (x.revisionAdminChanged) useStore.getState().toast(x.revisionAdmin ? 'You can now accept and reject revisions.' : 'You can no longer accept or reject revisions.', 'info');
      else useStore.getState().toast(`Your role changed to ${m.role === 'viewer' ? 'read-only' : m.role}.`, 'info');
    };
    window.addEventListener('inkwell:access-changed', on);
    return () => window.removeEventListener('inkwell:access-changed', on);
  }, []);

  // mobile: sidebars become overlays, closed by default
  useEffect(() => {
    const m = matchMedia('(max-width: 760px)');
    const on = () => m.matches && useStore.setState({ leftOpen: false, rightOpen: false });
    on();
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);

  // global hotkeys
  useGlobalHotkeys();

  // import
  useEffect(() => {
    const on = (e: Event) => {
      importTarget.current = (e as CustomEvent).detail || {};
      fileInput.current?.click();
    };
    window.addEventListener('inkwell:import', on);
    return () => window.removeEventListener('inkwell:import', on);
  }, []);
  const doImport = async (file: File) => {
    const pid = useStore.getState().projectId;
    if (!pid) return useStore.getState().toast('Open a project first.', 'error');
    const form = new FormData();
    form.append('file', file);
    try {
      useStore.getState().toast(`Importing ${file.name}…`);
      const target = importTarget.current?.docId;
      const r = await api<{ document?: { id: string; kind: string }; elements?: number }>(target ? `docs/${target}/import` : `projects/${pid}/import`, { form });
      await refreshProject();
      if (r.document) useStore.getState().openTab({ kind: r.document.kind === 'notes' ? 'notes' : 'script', docId: r.document.id });
      useStore.getState().toast(`Imported ${file.name}${r.elements ? ` (${r.elements} elements)` : ''}.`, 'success');
    } catch (e) {
      useStore.getState().toast((e as Error).message, 'error');
    }
  };

  useEffect(() => {
    const effects = webModules().appEffects.list().map(effect => effect.start({ getState: useStore.getState, allConnections }));
    const before = () => {
      for (const effect of effects) effect.beforeUnload?.();
    };
    window.addEventListener('beforeunload', before);
    return () => {
      for (const effect of effects) effect.dispose();
      window.removeEventListener('beforeunload', before);
    };
  }, []);

  const ribbon = (icon: React.ReactNode, label: string, onClick: () => void, extra = '') => (
    <button className={`icon-btn ${extra}`} aria-label={label} data-tooltip={label} onClick={onClick}>
      {icon}
    </button>
  );
  const cmd = (id: string) => () => {
    void executeCommand(id);
  };

  const startResize = (side: 'left' | 'right') => (e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = side === 'left' ? leftWidth : rightWidth;
    const move = (ev: PointerEvent) => {
      const w = Math.max(180, Math.min(600, startW + (side === 'left' ? ev.clientX - startX : startX - ev.clientX)));
      useStore.setState(side === 'left' ? { leftWidth: w } : { rightWidth: w });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      localStorage.setItem(`inkwell:${side}Width`, String(side === 'left' ? useStore.getState().leftWidth : useStore.getState().rightWidth));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
  };

  const focus = useStore((s) => s.prefs.focusMode);
  const modal = useStore((s) => s.modal);
  const hasMountedModal = useSyncExternalStore(subscribeModalStack, () => getOpenModalCount() > 0, () => false);
  const workspaceInert = !!modal || hasMountedModal;

  // Synchronously toggle workspace inertness on modal/stack changes so no input can
  // reach the script between a lazy-command launch and React's commit.
  useEffect(() => {
    const syncInert = () => {
      if (workspaceRef.current) workspaceRef.current.inert = !!useStore.getState().modal || getOpenModalCount() > 0;
    };
    syncInert();
    const unsubStore = useStore.subscribe((st, prev) => { if (st.modal !== prev.modal) syncInert(); });
    const unsubStack = subscribeModalStack(syncInert);
    return () => { unsubStore(); unsubStack(); };
  }, []);

  useEffect(() => {
    if (!focus) return;
    const on = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !useStore.getState().modal && getOpenModalCount() === 0 && !document.querySelector('.find-bar, .ac-popup[style*="block"]')) {
        useStore.getState().setPrefs({ focusMode: false });
        if (document.fullscreenElement) void document.exitFullscreen();
      }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [focus]);
  return (
    <div className={`app ${focus ? 'focus' : ''}`}>
      <ShellSlot slot="effects" />
      {projectId && <ProjectEffectHost key={projectId} projectId={projectId} />}
      {focus && (
        <button className="btn small focus-exit" onClick={() => { useStore.getState().setPrefs({ focusMode: false }); if (document.fullscreenElement) void document.exitFullscreen(); }} data-tooltip="Exit focus mode (Esc)">
          Exit focus
        </button>
      )}
      <nav className="ribbon" aria-label="Ribbon">
        {ribbon(<PanelLeft size={18} />, 'Toggle left sidebar', () => set({ leftOpen: !leftOpen }))}
        {ribbon(<Search size={18} />, 'Quick switcher (Ctrl/Cmd+O)', cmd('app:switcher'))}
        {ribbon(<FilePlus2 size={18} />, 'New script', () => void newDocument('script'))}
        {ribbon(<LayoutGrid size={18} />, 'Index cards', cmd('view:cards'))}
        {ribbon(<Presentation size={18} />, 'Card canvas', cmd('view:canvas'), 'desktop-only')}
        {ribbon(<Waypoints size={18} />, 'Graph view', cmd('view:graph'), 'desktop-only')}
        {ribbon(<Network size={18} />, 'New mind map', cmd('file:new-mindmap'), 'desktop-only')}
        {ribbon(<Printer size={18} />, 'Print preview', cmd('view:preview'), 'desktop-only')}
        {ribbon(<BarChart3 size={18} />, 'Reports', cmd('view:reports'), 'desktop-only')}
        {ribbon(<CmdIcon size={18} />, 'Command palette (Ctrl/Cmd+P)', cmd('app:palette'))}
        <div className="spacer" />
        {ribbon(<Target size={18} />, 'Writing goals', cmd('app:goals'), 'desktop-only')}
        <ShellSlot slot="ribbon" />
        {ribbon(<Home size={18} />, 'All projects', () => navigate('/'), 'desktop-only')}
        {ribbon(<Keyboard size={18} />, 'Keyboard shortcuts', cmd('app:shortcuts'), 'desktop-only')}
        {ribbon(<Settings size={18} />, 'Settings', cmd('app:settings'))}
        <button className="avatar" style={{ background: me.color, marginTop: 4, cursor: 'pointer', border: 0 }} data-tooltip={`${me.name} (${me.email})`} aria-label="Account settings" onClick={() => set({ modal: { kind: 'settings', section: 'account' } })}>
          {me.name.slice(0, 1).toUpperCase()}
        </button>
      </nav>
      <aside className={`sidebar left ${leftOpen ? '' : 'collapsed'}`} style={{ width: leftWidth }} aria-label="Left sidebar">
        {leftOpen && <LeftSidebar openedByUser={painted.current} />}
        <div className="resizer" onPointerDown={startResize('left')} role="separator" aria-orientation="vertical" aria-label="Resize left sidebar" />
      </aside>
      <main className="workspace" aria-label="Workspace" ref={workspaceRef} inert={workspaceInert}>
        {waitingForRouteDoc ? <div className="empty" data-view-loading tabIndex={-1}>Loading…</div> : <Workspace />}
      </main>
      <aside className={`sidebar right ${rightOpen ? '' : 'collapsed'}`} style={{ width: rightWidth }} aria-label="Right sidebar">
        {rightOpen && <RightSidebar openedByUser={painted.current} />}
        <div className="resizer" onPointerDown={startResize('right')} role="separator" aria-orientation="vertical" aria-label="Resize right sidebar" />
      </aside>
      <StatusBar />
      <input
        ref={fileInput}
        type="file"
        hidden
        accept=".fountain,.spmd,.txt,.fdx,.json,.html,.htm,.docx,.rtf,.celtx,.pdf,.md,.inkwell-production.zip"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void doImport(f);
          e.target.value = '';
        }}
      />
      <Modals />
      <Toasts />
      {!projectId && <ProjectsHomeHint />}
    </div>
  );
}

function ProjectsHomeHint() {
  return null;
}

export { FolderOpen };
