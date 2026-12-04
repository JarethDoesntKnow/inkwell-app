import { useEffect, useState } from 'react';
import { modules } from './bootstrap/modules.js';
import { LazyChunkBoundary } from './core/modules/lazyBoundary.js';
import { PublicPageHost } from './core/modules/publicHosts.js';
import { matchPublicPage } from './core/modules/publicPaths.js';
import { chunkLoader } from './kernel/ui/retryChunk.js';

const mainAppSpec = {
  load: chunkLoader(() => import('./MainApp.js'), m => m),
};

function usePath() {
  const [path, setPath] = useState(location.pathname + location.search);
  useEffect(() => {
    const on = () => setPath(location.pathname + location.search);
    window.addEventListener('popstate', on);
    return () => window.removeEventListener('popstate', on);
  }, []);
  return path;
}

export function App() {
  const path = usePath();
  const page = matchPublicPage(modules.publicPages.list(), path.split('?')[0]);
  if (page) return <PublicPageHost key={path} {...page} />;
  return (
    <LazyChunkBoundary
      spec={mainAppSpec}
      loading={<div className="auth"><div className="muted">Loading Inkwell…</div></div>}
      errorFallback={onRetry => (
        <main className="auth">
          <div className="auth-card module-recovery" role="alert">
            <span>Inkwell could not load. Check your connection and try again.</span>
            <div className="module-recovery-actions">
              <button className="btn" onClick={onRetry}>Retry</button>
            </div>
          </div>
        </main>
      )}
      props={{ path }}
    />
  );
}
