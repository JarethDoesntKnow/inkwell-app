import { useEffect, useMemo, useState } from 'react';
import { api } from '../../lib/api.js';
import { useStore } from '../../lib/store.js';
import { focusLine } from '../../kernel/editor/registry.js';

export function SearchPane() {
  const projectId = useStore((s) => s.projectId);
  const [q, setQ] = useState('');
  const [results, setResults] = useState<{ docId: string; docName: string; kind: string; lineId?: string; type?: string; text: string }[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!projectId || q.trim().length < 2) {
      setResults([]);
      return;
    }
    setBusy(true);
    const t = setTimeout(() => {
      api<{ results: typeof results }>(`projects/${projectId}/search?q=${encodeURIComponent(q)}`)
        .then((r) => setResults(r.results))
        .catch(() => setResults([]))
        .finally(() => setBusy(false));
    }, 250);
    return () => clearTimeout(t);
  }, [q, projectId]);
  const grouped = useMemo(() => {
    const m = new Map<string, typeof results>();
    for (const r of results) m.set(r.docId, [...(m.get(r.docId) || []), r]);
    return [...m.values()];
  }, [results]);
  const hl = (t: string) => {
    const i = t.toLowerCase().indexOf(q.toLowerCase());
    if (i < 0) return t;
    return (
      <>
        {t.slice(Math.max(0, i - 40), i)}
        <mark>{t.slice(i, i + q.length)}</mark>
        {t.slice(i + q.length, i + q.length + 80)}
      </>
    );
  };
  if (!projectId) return <div className="empty">Open a project to search it.</div>;
  return (
    <div>
      <div style={{ padding: 8 }}>
        <input type="search" placeholder="Search all documents…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search project" style={{ width: '100%' }} autoFocus />
      </div>
      {busy && <div className="faint" style={{ padding: '0 12px', fontSize: 12 }}>Searching…</div>}
      {!busy && q.length >= 2 && !results.length && <div className="empty">No matches.</div>}
      {grouped.map((g) => (
        <div key={g[0].docId}>
          <div className="section-title">
            {g[0].docName} ({g.length})
          </div>
          {g.slice(0, 50).map((r, i) => (
            <div
              key={i}
              className="list-item"
              role="button"
              tabIndex={0}
              onClick={() => {
                const kind = r.kind === 'notes' ? 'notes' : r.kind === 'mindmap' ? 'mindmap' : 'script';
                useStore.getState().openTab({ kind, docId: r.docId });
                if (r.lineId) setTimeout(() => focusLine(r.docId, r.lineId!), 400);
              }}
              style={{ fontSize: 13 }}
            >
              <span className="pill">{r.type || r.kind}</span>
              <span style={{ overflow: 'hidden' }}>{hl(r.text)}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
