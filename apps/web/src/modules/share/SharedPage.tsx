import { useEffect, useState } from 'react';
import { Printer } from 'lucide-react';
import { PublicPageLoading, ShareRenderer } from '../../core/modules/publicHosts.js';

interface Shared {
  kind: string;
  kindLabel: string;
  label: string;
  project: { name: string };
  document: { name: string } | null;
  data: unknown;
}

function parseShared(raw: unknown): Shared | undefined {
  if (!raw || typeof raw !== 'object') return;
  const value = raw as Partial<Shared>;
  if (typeof value.kind !== 'string' || typeof value.kindLabel !== 'string' || typeof value.label !== 'string' ||
      typeof value.project?.name !== 'string' || (value.document !== null && typeof value.document?.name !== 'string')) return;
  return value as Shared;
}

/** The page behind a view-only share link. Needs no account and loads nothing but the shared resource. */
export default function SharedPage({ token }: { token: string }) {
  const [state, setState] = useState<{ shared?: Shared; error?: string }>({});
  useEffect(() => {
    document.documentElement.dataset.theme = matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    let robots = document.querySelector('meta[name="robots"]');
    if (!robots) {
      robots = document.createElement('meta');
      robots.setAttribute('name', 'robots');
      document.head.appendChild(robots);
    }
    robots.setAttribute('content', 'noindex, nofollow');
    let live = true;
    let request: AbortController | undefined;
    function refresh() {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      fetch(`/api/public/share/${encodeURIComponent(token)}`, { credentials: 'omit', cache: 'no-store', signal: controller.signal })
        .then(async r => {
          const j = await r.json().catch(() => ({}));
          if (!live || controller.signal.aborted) return;
          const shared = r.ok ? parseShared(j) : undefined;
          if (shared) setState({ shared });
          else setState({ error: typeof j?.error === 'string' && j.error ? j.error : 'This link could not be opened.' });
        })
        .catch(() => {
          if (live && !controller.signal.aborted) setState({ error: 'Could not reach the server. Check your connection and reload.' });
        });
    }
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      live = false;
      request?.abort();
      window.removeEventListener('focus', refresh);
    };
  }, [token]);
  const { shared, error } = state;
  useEffect(() => {
    if (shared) document.title = `${shared.kindLabel} · ${shared.project.name}`;
  }, [shared]);
  if (error)
    return (
      <main className="auth">
        <div className="auth-card" role="alert">
          <h1>Link not available</h1>
          <p className="muted" style={{ margin: 0 }}>{error}</p>
          <p className="faint" style={{ margin: 0 }}>Ask the person who sent it for a new link.</p>
        </div>
      </main>
    );
  if (!shared) return <PublicPageLoading />;
  return (
    <div className="shared-page">
      <header className="shared-head">
        <div className="grow">
          <h1>{shared.project.name}</h1>
          <div className="muted">{shared.kindLabel}{shared.document ? ` · ${shared.document.name}` : ''}{shared.label ? ` · for ${shared.label}` : ''} · view only</div>
        </div>
        <button className="btn small no-print" onClick={() => window.print()}><Printer size={12} /> Print</button>
      </header>
      <main className="shared-body"><ShareRenderer kind={shared.kind} data={shared.data} /></main>
      <footer className="shared-foot faint">Shared with Inkwell · view only</footer>
    </div>
  );
}
