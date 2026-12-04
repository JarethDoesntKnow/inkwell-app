import type { PublicPageSpec } from './api.js';
import { useModules } from './context.js';
import { LazyChunkBoundary } from './lazyBoundary.js';

const pageUnavailable = (onRetry?: () => void) => (
  <main className="auth">
    <div className="auth-card" role="alert">
      <h1>Link not available</h1>
      <p>This link could not be opened.</p>
      {onRetry && <button className="btn" onClick={onRetry}>Retry</button>}
    </div>
  </main>
);

export function PublicPageLoading() {
  return <main className="auth"><h1 className="sr-only">Shared link</h1><div className="muted">Loading…</div></main>;
}

export function PublicPageHost({ spec, params }: { spec: PublicPageSpec<any>; params: Record<string, string> }) {
  let props;
  try { props = spec.parseParams(params); } catch { return pageUnavailable(); }
  return (
    <LazyChunkBoundary
      spec={spec}
      loading={<PublicPageLoading />}
      errorFallback={pageUnavailable}
      props={props}
    />
  );
}

export function ShareRenderer({ kind, data }: { kind: string; data: unknown }) {
  const spec = useModules().shareRenderers.get(kind);
  const unavailable = <div className="empty">This kind of link is not supported by this version of Inkwell.</div>;
  if (!spec) return unavailable;
  let payload: unknown;
  try { payload = spec.parseData(data); } catch { return unavailable; }
  return (
    <LazyChunkBoundary
      key={kind}
      spec={spec}
      loading={<div className="muted">Loading…</div>}
      errorFallback={onRetry => (
        <div className="module-recovery" role="alert">
          <span>This module could not load. Check your connection and try again.</span>
          <div className="module-recovery-actions"><button className="btn" onClick={onRetry}>Retry</button></div>
        </div>
      )}
      props={{ data: payload }}
    />
  );
}
