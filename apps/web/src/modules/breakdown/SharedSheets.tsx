import type { SharedBreakdown } from './sharedData.js';

export default function BreakdownSheets({ data }: { data: SharedBreakdown }) {
  if (!data.scenes.length) return <div className="empty">This script has no scenes yet.</div>;
  return (
    <>
      {data.scenes.map((s) => {
        const cats = data.categories.filter((c) => (s.items[c.id] || []).length);
        return (
          <article key={s.id} className="breakdown-sheet card shared" style={{ overflowWrap: 'anywhere' }} aria-label={`Scene ${s.number}`}>
            <header>
              <div className="num">{s.number}</div>
              <div className="grow">
                <h2 className="mono">{s.heading || 'Untitled scene'}</h2>
                <div className="faint">Page {s.page} · {s.length} pg{s.synopsis ? ` · ${s.synopsis}` : ''}</div>
              </div>
            </header>
            <div className="breakdown-boxes">
              {cats.map((c) => (
                <section key={c.id} className="breakdown-box" style={{ '--c': c.color } as React.CSSProperties} aria-label={`${c.label}, scene ${s.number}`}>
                  <h3>{c.label}</h3>
                  <ul>
                    {s.items[c.id].map((i) => (
                      <li key={i.name}>
                        {i.name}
                        {i.count > 1 && <small> ×{i.count}</small>}
                        {i.status && <small> · {i.status}</small>}
                        {i.notes && <div className="faint">{i.notes}</div>}
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
              {!cats.length && <div className="faint">Nothing broken down in this scene yet.</div>}
            </div>
            {s.notes && <p className="breakdown-orphan-notes">{s.notes}</p>}
          </article>
        );
      })}
    </>
  );
}
