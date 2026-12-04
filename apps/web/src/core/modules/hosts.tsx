import { LazySuspense } from '../../kernel/ui/lazyLoading.js';
import { savedViewPayload } from './persistence.js';
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ModalFrame, restoreFocus } from '../../kernel/ui/ModalFrame.js';
import { useDoc } from '../../kernel/sync/useDoc.js';
import { useModules } from './context.js';
import type { AppPageSpec, DatabaseSectionContext, DatabaseTabSpec, EditorOverlayContext, EditorOverlaySpec, EntityContext, EntitySpec, PreferenceValues, ShellSlotSpec, StatusContext, WebRegistries } from './api.js';
import { webModules } from './current.js';
import { useStore, type Tab } from '../../lib/store.js';
import { evictLazyCache, LazyChunkBoundary, type LoadSpec } from './lazyBoundary.js';

export { evictLazyCache, type LoadSpec };

export const viewSpec = (registry: WebRegistries, kind: string) => registry.views.list().find(v => v.id === kind || v.aliases?.includes(kind));

export function LoadingModal({ onClose }: { onClose: () => void }) {
  return createPortal(<ModalFrame title="Loading module" className="loading-modal" onClose={onClose}><p role="status" className="modal-body">Loading module…</p></ModalFrame>, document.body);
}

export function LoadingView({ focusOnMount = true }: { focusOnMount?: boolean }) {
  return <div className="empty" role="status" data-view-loading tabIndex={-1} ref={element => {
    // A lazy view in a background pane must not take focus from the active pane.
    if (!focusOnMount) return;
    const pane = element?.closest('.leaf');
    if (pane && !pane.classList.contains('active-leaf')) return;
    if (element?.getClientRects().length && !document.querySelector('[aria-modal="true"]')) element.focus({ preventScroll: true });
  }}>Loading…</div>;
}

export function LoadingPanel({ focusOnMount = true }: { focusOnMount?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const modal = useStore(s => s.modal);
  const prev = useRef<HTMLElement | null>(typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null);
  useLayoutEffect(() => {
    if (!focusOnMount) return;
    const el = ref.current;
    if (el?.getClientRects().length && !modal && !document.querySelector('[aria-modal="true"]')) {
      el.focus({ preventScroll: true });
    }
  }, [focusOnMount, modal]);
  useEffect(() => () => {
    if (!focusOnMount) return;
    if (typeof document !== 'undefined' && document.activeElement === document.body) {
      const target = prev.current;
      if (target && target.isConnected && target !== document.body && !target.closest('.pm-script')) {
        target.focus({ preventScroll: true });
      }
    }
  }, [focusOnMount]);
  if (!focusOnMount) return <div className="empty" role="status">Loading…</div>;
  return <div ref={ref} className="empty" role="status" data-panel-loading tabIndex={-1}>Loading…</div>;
}

export function LoadingOverlay() {
  const ref = useRef<HTMLDivElement>(null);
  const modal = useStore(s => s.modal);
  const prev = useRef<HTMLElement | null>(typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && !modal && !document.querySelector('[aria-modal="true"]')) {
      el.focus({ preventScroll: true });
    }
  }, [modal]);
  useEffect(() => () => {
    if (typeof document !== 'undefined' && document.activeElement === document.body) {
      restoreFocus(prev.current);
    }
  }, []);
  return <div ref={ref} className="sr-only" role="status" data-overlay-loading tabIndex={-1}>Loading…</div>;
}

export function Recovery({ kind, onRetry, onClose, message = 'This module could not load. Check your connection and try again.' }: { kind?: 'modal' | 'status' | 'page'; onRetry?: () => void; onClose?: () => void; message?: string }) {
  const content = <div className="module-recovery" role="alert"><span>{message}</span><div className="module-recovery-actions">{onRetry && <button className="btn" onClick={onRetry}>Retry</button>}{onClose && <button className="btn" onClick={onClose}>Close</button>}</div></div>;
  if (kind === 'modal' && onClose) return createPortal(<ModalFrame title="Module unavailable" closeLabel="Dismiss" onClose={onClose}>{content}</ModalFrame>, document.body);
  if (kind === 'status') return createPortal(<div className="module-status-recovery">{content}</div>, document.body);
  if (kind === 'page') return <main className="auth"><div className="auth-card">{content}</div></main>;
  return content;
}

type LoadingMode = 'view' | 'panel' | 'panel-passive' | 'overlay';

/** Central lazy chunk host: wraps any lazy registration in an error boundary with cache-evicting Retry. */
export function LazyBoundary({ spec, onClose, kind, quiet, loadingMode, fallback, errorMessage, focusLoading = true, ...props }: {
  spec: LoadSpec;
  onClose?: () => void;
  kind?: 'modal' | 'status' | 'page';
  quiet?: boolean;
  loadingMode?: LoadingMode;
  fallback?: ReactNode;
  errorMessage?: string;
  [key: string]: any;
}) {
  const loading = fallback !== undefined
    ? fallback
    : kind === 'modal' && onClose
      ? <LoadingModal onClose={onClose} />
      : loadingMode === 'view'
        ? <LoadingView focusOnMount={focusLoading} />
        : loadingMode === 'panel'
          ? <LoadingPanel focusOnMount />
          : loadingMode === 'panel-passive'
            ? <LoadingPanel focusOnMount={false} />
          : loadingMode === 'overlay'
            ? <LoadingOverlay />
            : quiet
              ? null
              : <span role="status">Loading module…</span>;
  return (
    <LazyChunkBoundary
      spec={spec}
      lockEditor={kind === 'modal' || loadingMode === 'overlay' || (focusLoading && (loadingMode === 'view' || loadingMode === 'panel'))}
      lockOnRetry={loadingMode === 'panel-passive' || loadingMode === 'view'}
      loading={loading}
      errorFallback={onRetry => <Recovery kind={kind} onClose={onClose} onRetry={onRetry} message={errorMessage} />}
      props={onClose ? { ...props, onClose } : props}
    />
  );
}

export function RegisteredView({ tab, focusLoading }: { tab: Tab; focusLoading: boolean }) {
  const state = useStore();
  const spec = viewSpec(webModules(), tab.kind);
  if (!spec) return <div role="alert">This module is unavailable. <button onClick={() => state.closeTab(tab.id)}>Close</button></div>;
  const payload = savedViewPayload(spec, tab);
  const props = { spec, payload, projectId: state.projectId, docId: tab.docId || null, activeTab: { ...tab, payload, version: spec.version }, canEdit: ['owner', 'editor'].includes(state.projects.find(p => p.id === state.projectId)?.role || '') };
  return <LazyBoundary key={spec.id} {...props} loadingMode="view" focusLoading={focusLoading} errorMessage="This view could not load. Close it and reopen it to try again. Check your connection if the problem continues." />;
}

export function StatusHost({ placement, ...context }: StatusContext & { placement: 'left' | 'main' }) {
  return <LazySuspense fallback={null}>{webModules().status.list().filter(s => (s.placement ?? 'left') === placement)
    .map(spec => <LazyBoundary key={spec.id} spec={spec} kind="status" quiet={spec.quiet} {...context} />)}</LazySuspense>;
}

export function PanelHost({ id, side, docId, projectId, focusLoading = true }: { id: string; side?: 'left'; docId?: string; projectId?: string; focusLoading?: boolean }) {
  const saved = useStore(s => s.rightPayload);
  const spec = webModules().panels.list().find(s => s.side === side && (s.id === id || s.alias === id));
  if (!spec) return null;
  let payload: unknown;
  try { payload = spec.parse(side ? {} : saved.payload, side ? 0 : saved.version); } catch { return <div role="alert">This panel has an invalid payload.</div>; }
  const props = { spec, payload, docId, projectId };
  return <LazyBoundary key={`${spec.id}:${docId ?? ''}:${projectId ?? ''}`} {...props} loadingMode={focusLoading ? 'panel' : 'panel-passive'} errorMessage="This panel could not open. Try reopening it. Check your connection and try again." />;
}

export function ModalHost({ kind, value, version = 0, onClose }: { kind: string; value: unknown; version?: number; onClose(): void }) {
  const s = webModules().modals.list().find(s => s.id === kind || s.alias === kind);
  if (!s) return <Recovery kind="modal" onClose={onClose} message="This module is unavailable." />;
  let payload: unknown;
  try { payload = s.parse(value, version); } catch { return <Recovery kind="modal" onClose={onClose} message="This dialog has an invalid payload." />; }
  return <LazyBoundary key={s.id} spec={s} kind="modal" value={payload} onClose={onClose} />;
}

export function AppPageHost({ spec, payload, loggedIn }: { spec: AppPageSpec<unknown>; payload: unknown; loggedIn: boolean }) {
  return <LazyBoundary key={spec.id} spec={spec} kind="page" payload={payload} loggedIn={loggedIn} quiet />;
}

export function ShellSlot({ slot }: { slot: ShellSlotSpec['slot'] }) {
  return <>{webModules().shellSlots.list().filter(spec => spec.slot === slot)
    .map(spec => <LazyBoundary key={spec.id} spec={spec} kind={slot === 'modal' ? 'status' : undefined} quiet />)}</>;
}

export function ActionHost({ slot, docId, context, quiet }: { slot: string; docId: string; context?: unknown; quiet?: boolean }) {
  return <LazySuspense fallback={null}>{webModules().actions.list().filter(a => a.slot === slot).map(a => <LazyBoundary key={a.id} spec={a} docId={docId} context={context} quiet={quiet} />)}</LazySuspense>;
}

const noOverlayRequests = () => () => {};

function RegisteredEditorOverlay({ spec, context }: { spec: EditorOverlaySpec; context: EditorOverlayContext }) {
  const request = typeof spec.focusLoading === 'object' ? spec.focusLoading : undefined;
  const focusLoading = useSyncExternalStore(request?.subscribe ?? noOverlayRequests,
    () => request?.requested(context) ?? spec.focusLoading === true);
  return <LazyBoundary spec={spec} kind="status" loadingMode={focusLoading ? 'overlay' : undefined}
    quiet={!focusLoading} {...context} />;
}

export function EditorOverlayHost(ctx: EditorOverlayContext) {
  const registry = useModules();
  const prefs = useStore(s => s.prefs.extensions);
  const preference = <K extends keyof PreferenceValues>(id: K) =>
    prefs[id]?.value as PreferenceValues[K] ?? registry.prefs.get(id)?.defaultValue;
  return <>{registry.editorOverlays.list().filter(spec => !spec.visible || spec.visible(ctx, preference))
    .map(spec => <RegisteredEditorOverlay key={spec.id} spec={spec} context={ctx} />)}</>;
}

export function ProjectEffectHost({ projectId }: { projectId: string }) {
  const registry = useModules();
  const conn = useDoc(`project:${projectId}`);
  const role = useStore(s => s.projects.find(project => project.id === projectId)?.role);
  if (!conn || conn.name !== `project:${projectId}` || !(conn.localLoaded || conn.state === 'synced' || conn.state === 'readonly')) return null;
  const canEdit = !conn.readOnly && (role === 'owner' || role === 'editor');
  return <>{registry.projectEffects.list().map(spec =>
    <LazyBoundary key={`${conn.ydoc.guid}:${spec.id}`} spec={spec} kind="status" quiet projectId={projectId} conn={conn} canEdit={canEdit} />,
  )}</>;
}

export function DatabaseSectionHost({ spec, ...context }: DatabaseSectionContext & { spec: DatabaseTabSpec }) {
  return <LazyBoundary spec={spec} {...context} />;
}

export function EntityBodyHost({ spec, ...context }: EntityContext & { spec: EntitySpec }) {
  return spec.load ? <LazyBoundary spec={spec as EntitySpec & LoadSpec} {...context} /> : null;
}

export function TaggerHost({ fallback }: { fallback: ReactNode }) {
  const { taggerSections } = useModules();
  const sections = taggerSections.list();
  return sections.length ? <>{sections.map(spec => <LazyBoundary key={spec.id} spec={spec} />)}</> : fallback;
}
