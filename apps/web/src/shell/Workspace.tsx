import { LazySuspense } from '../kernel/ui/lazyLoading.js';
import { savedViewPayload } from '../core/modules/persistence.js';
import { useDoc } from '../kernel/sync/useDoc.js';
import { useModel } from '../kernel/document/useModel.js';
import { Component, type ReactNode, useRef, useState, useEffect, useLayoutEffect } from 'react';
import { PaneContext } from '../lib/pane.js';
import { X, FileText, LayoutGrid, Presentation, StickyNote, Network, Waypoints, Printer, BarChart3, History, HardDriveDownload, Download, Home, MapPin, Users, Columns2, ClipboardList, Box } from 'lucide-react';
import { useStore, type LayoutNode, type Leaf, type Tab } from '../lib/store.js';
import { webModules } from '../core/modules/current.js';
import { ActionHost, LoadingView, RegisteredView, viewSpec } from '../core/modules/hosts.js';
import { ScriptEditorContext } from '../kernel/editor/ScriptEditorContext.js';
import { useContext } from 'react';
const icons: Record<string, React.ReactNode> = {
  'layout-grid': <LayoutGrid size={14} />,
  presentation: <Presentation size={14} />,
  'sticky-note': <StickyNote size={14} />,
  network: <Network size={14} />,
  waypoints: <Waypoints size={14} />,
  printer: <Printer size={14} />,
  chart: <BarChart3 size={14} />,
  history: <History size={14} />,
  'hard-drive-download': <HardDriveDownload size={14} />,
  home: <Home size={14} />,
  'map-pin': <MapPin size={14} />,
  users: <Users size={14} />,
  clipboard: <ClipboardList size={14} />,
};

export function useTabTitle(tab: Tab): string {
  const doc = useStore((s) => s.projects.find((p) => p.id === s.projectId)?.documents.find((d) => d.id === tab.docId));
  const contributed = viewSpec(webModules(), tab.kind);
  const projectId = useStore(s => s.projectId);
  const project = useModel(useDoc(contributed?.scope === 'project' && !contributed.useWorkspaceBoundary && projectId ? `project:${projectId}` : null));
  if (tab.kind === 'script' || tab.kind === 'notes' || tab.kind === 'mindmap') return doc?.name || 'Untitled';
  if (contributed?.scope === 'project' && !contributed.useWorkspaceBoundary) {
    try { return contributed.title({ projectId, projectDoc: project?.ydoc, docId: tab.docId || null, activeTab: null, canEdit: false, payload: savedViewPayload(contributed, tab) }); } catch { return contributed.label; }
  }
  const base = contributed?.label || (tab.kind === 'admin' ? 'Admin' : tab.kind);
  return doc ? `${base}: ${doc.name}` : base;
}

class ViewBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <div role="alert">This view could not load. Close it and reopen it to try again.</div> : this.props.children; }
}

function TabContent({ tab, focusLoading }: { tab: Tab; focusLoading: boolean }) {
  const ScriptEditor = useContext(ScriptEditorContext);
  return tab.kind === 'script'
    ? ScriptEditor && <ScriptEditor docId={tab.docId!} tabId={tab.id} />
    : <RegisteredView tab={tab} focusLoading={focusLoading} />;
}

let dragTab: string | null = null;

function TabButton({ tab, leaf, active, index }: { tab: Tab; leaf: Leaf; active: boolean; index: number }) {
  const title = useTabTitle(tab);
  const tabRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const item = tabRef.current, list = item?.parentElement;
    if (!active || !item || !list) return;
    const reveal = () => { const r = item.getBoundingClientRect(), p = list.getBoundingClientRect(); if (r.left < p.left) list.scrollLeft -= p.left - r.left; else if (r.right > p.right) list.scrollLeft += r.right - p.right; };
    reveal(); const observer = new ResizeObserver(reveal); observer.observe(list); return () => observer.disconnect();
  }, [active, title, index]);
  const [dropBefore, setDropBefore] = useState(false);
  const st = useStore.getState;
  return (
    <div
      ref={tabRef}
      role="tab"
      aria-selected={active}
      tabIndex={0}
      className={`tab ${active ? 'active' : ''} ${dropBefore ? 'drop-before' : ''}`}
      draggable
      onDragStart={(e) => {
        dragTab = tab.id;
        e.dataTransfer.setData('text/x-inkwell-tab', tab.id);
        e.dataTransfer.effectAllowed = 'move';
      }}
      onDragEnd={() => (dragTab = null)}
      onDragOver={(e) => {
        if (!dragTab) return;
        e.preventDefault();
        setDropBefore(true);
      }}
      onDragLeave={() => setDropBefore(false)}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setDropBefore(false);
        if (dragTab) st().moveTab(dragTab, leaf.id, index);
        dragTab = null;
      }}
      onClick={() => st().activateTab(leaf.id, tab.id)}
      onAuxClick={(e) => e.button === 1 && st().closeTab(tab.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') st().activateTab(leaf.id, tab.id);
        if (e.key === 'Delete') st().closeTab(tab.id);
      }}
      data-tooltip={title}
    >
      {tab.kind === 'script' ? <FileText size={14} /> : icons[viewSpec(webModules(), tab.kind)?.icon || ''] || <Box size={14} />}
      <span className="tab-title">{title}</span>
      <span
        className="icon-btn tab-close"
        aria-hidden="true"
        data-tooltip="Close (Delete)"
        onClick={(e) => {
          e.stopPropagation();
          st().closeTab(tab.id);
        }}
      >
        <X size={12} />
      </span>
    </div>
  );
}

function LeafView({ leaf }: { leaf: Leaf }) {
  const activeLeaf = useStore((s) => s.activeLeaf);
  const focusLoadingTab = useStore(s => s.focusLoadingTab);
  const [hover, setHover] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const st = useStore.getState;
  const activeTab = leaf.tabs.find((t) => t.id === leaf.active);
  const documents = useStore(s => s.projects.find(p => p.id === s.projectId)?.documents);
  const splitView = activeTab && (activeTab.docId || viewSpec(webModules(), activeTab.kind)?.canSplit);
  const exportDoc = documents?.find(d => d.id === activeTab?.docId && ['script', 'notes', 'mindmap'].includes(d.kind));
  return (
    <div
      className={`leaf ${activeLeaf === leaf.id ? 'active-leaf' : ''}`}
      tabIndex={-1}
      ref={ref}
      onMouseDownCapture={() => st().activeLeaf !== leaf.id && useStore.setState({ activeLeaf: leaf.id })}
      onFocusCapture={event => {
        if (event.currentTarget.contains(event.target) && st().activeLeaf !== leaf.id) useStore.setState({ activeLeaf: leaf.id });
      }}
      onDragEnter={() => dragTab && setDragging(true)}
    >
      <div
        className="tabbar"
        onDragOver={(e) => dragTab && e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          if (dragTab) st().moveTab(dragTab, leaf.id);
          dragTab = null;
          setDragging(false);
        }}
      >
        <div role="tablist" aria-label="Open documents" className="tablist">
          {leaf.tabs.map((t, i) => (
            <TabButton key={t.id} tab={t} leaf={leaf} index={i} active={t.id === leaf.active} />
          ))}
        </div>
        <div className="tabbar-actions">
          <button className="btn small workspace-export" aria-label="Export / print" disabled={!exportDoc}
            data-tooltip={exportDoc ? `Export ${exportDoc.name} or open print preview` : 'Open a script, note, or mind map to export.'}
            onClick={() => exportDoc && st().set({ modal: { kind: 'export', docId: exportDoc.id, pdfSettings: activeTab?.pdfSettings } })}>
            <Download size={14} /> <span className="workspace-export-label">Export</span>
          </button>
          {exportDoc && <ActionHost slot="workspace.document-actions" docId={exportDoc.id} context={exportDoc} quiet />}
          {activeTab?.docId && activeTab.kind === 'script' && (
            <button className="icon-btn" data-tooltip="Open cards beside" aria-label="Open cards beside this script" onClick={() => st().openTab({ kind: 'cards', docId: activeTab.docId }, { split: 'row', leafId: leaf.id })}>
              <LayoutGrid size={15} />
            </button>
          )}
          {splitView && (
            <button className="icon-btn" data-tooltip="Split right" aria-label="Split right" onClick={() => st().openTab({ ...activeTab }, { split: 'row', leafId: leaf.id })}>
              <Columns2 size={15} />
            </button>
          )}
        </div>
      </div>
      <div className="leaf-body">
        {leaf.tabs.map((t) => {
          const focusLoading = activeLeaf === leaf.id && t.id === leaf.active && t.id === focusLoadingTab;
          return (
            <div key={t.id} style={{ display: t.id === leaf.active ? 'flex' : 'none', flex: 1, minHeight: 0, flexDirection: 'column' }} role="tabpanel">
              <LazySuspense lockEditor={focusLoading} fallback={t.id === leaf.active ? <LoadingView focusOnMount={focusLoading} /> : null}>
                <PaneContext.Provider value={{ leafId: leaf.id, tab: t }}>
                  <ViewBoundary key={t.id}><TabContent tab={t} focusLoading={focusLoading} /></ViewBoundary>
                </PaneContext.Provider>
              </LazySuspense>
            </div>
          );
        })}
      </div>
      <div className={`drop-zones ${dragging ? 'on' : ''}`} onDragLeave={(e) => { if (!ref.current?.contains(e.relatedTarget as Node)) { setDragging(false); setHover(null); } }}>
        {(['left', 'right', 'top', 'bottom', 'center'] as const).map((z) => (
          <div
            key={z}
            className={`drop-zone ${z} ${hover === z ? 'hover' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setHover(z);
            }}
            onDrop={(e) => {
              e.preventDefault();
              setHover(null);
              setDragging(false);
              if (!dragTab) return;
              if (z === 'center') st().moveTab(dragTab, leaf.id);
              else st().splitTab(dragTab, leaf.id, z);
              dragTab = null;
            }}
          />
        ))}
      </div>
    </div>
  );
}

function NodeView({ node }: { node: LayoutNode }) {
  const ref = useRef<HTMLDivElement>(null);
  if (node.type === 'leaf') return <LeafView leaf={node} />;
  const startDrag = (i: number) => (e: React.PointerEvent) => {
    e.preventDefault();
    const el = ref.current!;
    const rect = el.getBoundingClientRect();
    const total = node.dir === 'row' ? rect.width : rect.height;
    const start = node.dir === 'row' ? e.clientX : e.clientY;
    const sizes = [...node.sizes];
    const move = (ev: PointerEvent) => {
      const d = ((node.dir === 'row' ? ev.clientX : ev.clientY) - start) / total;
      const a = Math.max(0.1, Math.min(sizes[i] + sizes[i + 1] - 0.1, sizes[i] + d));
      const next = [...sizes];
      next[i + 1] = sizes[i] + sizes[i + 1] - a;
      next[i] = a;
      useStore.getState().resize(node.id, next);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', () => window.removeEventListener('pointermove', move), { once: true });
  };
  return (
    <div className={`split dir-${node.dir}`} ref={ref}>
      {node.children.map((c, i) => (
        <SplitChild key={c.id} size={node.sizes[i]} showGutter={i < node.children.length - 1} onGutter={startDrag(i)} dir={node.dir} max={node.sizes[i] + node.sizes[i + 1] - 0.1} onKey={(e) => {
          const decrease = node.dir === 'row' ? 'ArrowLeft' : 'ArrowUp';
          const increase = node.dir === 'row' ? 'ArrowRight' : 'ArrowDown';
          if (e.key !== decrease && e.key !== increase) return;
          e.preventDefault();
          const next = [...node.sizes];
          const total = next[i] + next[i + 1];
          next[i] = Math.max(0.1, Math.min(total - 0.1, next[i] + (e.key === increase ? 0.02 : -0.02)));
          next[i + 1] = total - next[i];
          useStore.getState().resize(node.id, next);
        }}>
          <NodeView node={c} />
        </SplitChild>
      ))}
    </div>
  );
}

function SplitChild({ size, children, showGutter, onGutter, dir, max, onKey }: { dir: string; max: number; onKey: (e: React.KeyboardEvent) => void; size: number; children: React.ReactNode; showGutter: boolean; onGutter: (e: React.PointerEvent) => void }) {
  return (
    <>
      <div className="split-child" style={{ flex: `${size} 1 0` }}>
        {children}
      </div>
      {showGutter && <div className="split-gutter" onPointerDown={onGutter} role="separator" tabIndex={0} onKeyDown={onKey} aria-orientation={dir === 'row' ? 'vertical' : 'horizontal'} aria-valuemin={10} aria-valuemax={Math.round(max * 100)} aria-valuenow={Math.round(size * 100)} aria-label="Resize panes" />}
    </>
  );
}

export function Workspace() {
  useEffect(() => {
    let timer: number | undefined;
    const frame = requestAnimationFrame(() => {
      timer = window.setTimeout(() => {
        for (const hint of document.querySelectorAll<HTMLMetaElement>('meta[name="workspace-prefetch"]')) {
          const link = document.createElement('link');
          link.rel = 'prefetch';
          link.href = hint.content;
          document.head.append(link);
          hint.remove();
        }
      }, 0);
    });
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, []);
  const layout = useStore((s) => s.layout);
  const project = useStore((s) => s.projects.find((p) => p.id === s.projectId)?.name);
  return (
    <>
      {/* the page's top heading for screen readers; each pane has its own visible title */}
      <h1 className="sr-only">{project ? `${project} – Inkwell` : 'Inkwell'}</h1>
      <NodeView node={layout} />
    </>
  );
}
