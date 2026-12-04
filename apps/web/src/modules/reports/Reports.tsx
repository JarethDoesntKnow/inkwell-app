import { layoutFor } from '#modules/pagination';
import { ActionHost } from '../../core/modules/hosts.js';
import { useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import { writeCsv } from '@inkwell/shared/modules/pagination';
import { computeStats, locationsBreakdown } from '@inkwell/shared/modules/reports';
import { eighthsLabel, sceneList } from '@inkwell/shared/modules/pagination';
import { useDoc } from '../../kernel/sync/useDoc.js';
import { useModel } from '../../kernel/document/useModel.js';
import { useStore } from '../../lib/store.js';
import { projectDb } from '../../kernel/document/projectRecords.js';
import { focusLine } from '../../kernel/editor/registry.js';
import { plural, screenTime } from '../../lib/format.js';
import { download } from '../../lib/api.js';

type Tab = 'overview' | 'characters' | 'scenes' | 'locations' | 'elements';

function Bar({ v, max, color }: { v: number; max: number; color?: string }) {
  return (
    <div className="bar" style={{ minWidth: 80 }}>
      <span style={{ width: `${max ? (v / max) * 100 : 0}%`, background: color }} />
    </div>
  );
}

export function ReportsView({ docId, initial = 'overview' }: { docId: string; initial?: Tab }) {
  const conn = useModel(useDoc(`doc:${docId}`));
  const projectId = useStore((s) => s.projectId);
  const [tab, setTab] = useState<Tab>(initial);
  const data = useMemo(() => {
    if (!conn) return null;
    const meta = projectDb(projectId).characters().map((c) => ({ name: c.name, gender: c.gender, age: c.age }));
    return { stats: computeStats(conn.script, meta, layoutFor(conn.script)), scenes: sceneList(conn.script, layoutFor(conn.script)), locations: locationsBreakdown(conn.script, layoutFor(conn.script)) };
  }, [conn, conn?.script, projectId]);
  if (!conn || !data) return <div className="empty">Loading…</div>;
  const { stats, scenes, locations } = data;
  const maxW = Math.max(1, ...stats.characterStats.map((c) => c.words));
  const maxE = Math.max(1, ...scenes.map((s) => s.eighths));
  const maxL = Math.max(1, ...locations.map((l) => l.eighths));
  const GCOL: Record<string, string> = { female: '#db61a2', male: '#58a6ff', 'non-binary': '#d29922', unspecified: '#8b949e' };
  return (
    <div className="panel">
      <div className="view-header">
        {(['overview', 'characters', 'scenes', 'locations', 'elements'] as Tab[]).map((t) => (
          <span key={t} style={{ display: 'contents' }}>{t === 'elements' && <ActionHost slot="reports.tabs" docId={docId} />}<button className={`chip ${tab === t ? 'on' : ''}`} onClick={() => setTab(t)} aria-pressed={tab === t}>
            {t === 'locations' ? 'Locations & scenes' : t === 'elements' ? 'Line types' : t[0].toUpperCase() + t.slice(1)}
          </button></span>
        ))}
        <span className="grow" />
        <button className="btn small" onClick={() => download('scene-list.csv', writeCsv(conn.script), 'text/csv')}><Download size={12} /> Scene list CSV</button>
      </div>
      <div className="view-body" style={{ padding: 16 }}>
        {tab === 'overview' && (
          <div className="col" style={{ gap: 16, maxWidth: 1000 }}>
            <div className="stat-grid" style={{ padding: 0 }}>
              {[
                ['Pages', stats.pages],
                ['Screen time', screenTime(stats.minutes)],
                ['Words', stats.words.toLocaleString()],
                ['Scenes', stats.scenes],
                ['Speaking roles', stats.characters],
                ['Dialogue share', `${Math.round(stats.dialogueShare * 100)}%`],
                ['Avg scene', `${eighthsLabel(Math.round(stats.averageSceneEighths))} pg`],
                ['Longest scene', stats.longestScene ? `#${stats.longestScene.number} (${eighthsLabel(stats.longestScene.eighths)})` : '–'],
              ].map(([k, v]) => (
                <div className="stat" key={k as string}><div className="v">{v}</div><div className="k">{k}</div></div>
              ))}
            </div>
            <div className="row wrap" style={{ alignItems: 'flex-start', gap: 24 }}>
              <div className="card grow">
                <strong>Interior / exterior</strong>
                {Object.entries(stats.intExt).map(([k, v]) => (
                  <div key={k} className="row" style={{ fontSize: 13 }}><span style={{ width: 90 }}>{k}</span><Bar v={v} max={stats.scenes} /><span>{v}</span></div>
                ))}
              </div>
              <div className="card grow">
                <strong>Time of day</strong>
                {Object.entries(stats.times).sort((a, b) => b[1] - a[1]).map(([k, v]) => (
                  <div key={k} className="row" style={{ fontSize: 13 }}><span style={{ width: 110 }}>{k}</span><Bar v={v} max={stats.scenes} /><span>{v}</span></div>
                ))}
              </div>
              <div className="card grow">
                <strong>Dialogue by gender</strong>
                <p className="faint" style={{ fontSize: 12, margin: '2px 0 6px' }}>From the gender set on each character in the characters database.</p>
                {stats.gender.map((g) => (
                  <div key={g.gender} className="row" style={{ fontSize: 13 }}><span style={{ width: 100 }}>{g.gender}</span><Bar v={g.words} max={stats.dialogueWords} color={GCOL[g.gender.toLowerCase()]} /><span>{Math.round(g.share * 100)}% · {g.characters} roles</span></div>
                ))}
              </div>
            </div>
          </div>
        )}
        {tab === 'characters' && (
          <table className="grid">
            <thead><tr><th>Character</th><th>Gender</th><th>Speeches</th><th>Words</th><th>Dialogue share</th><th>Scenes</th><th>First scene</th></tr></thead>
            <tbody>
              {stats.characterStats.map((c) => (
                <tr key={c.name}>
                  <td className="mono">{c.name}</td>
                  <td>{c.gender || <span className="faint">–</span>}</td>
                  <td>{c.speeches}</td>
                  <td>{c.words}</td>
                  <td><div className="row"><Bar v={c.words} max={maxW} />{Math.round(c.share * 100)}%</div></td>
                  <td>{c.scenes}</td>
                  <td>{c.firstScene}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {tab === 'scenes' && (
          <table className="grid">
            <thead><tr><th>#</th><th>Heading</th><th>Page</th><th>Length</th><th>Characters</th><th>Synopsis</th></tr></thead>
            <tbody>
              {scenes.map((s) => (
                <tr key={s.id} style={{ cursor: 'pointer' }} onClick={() => focusLine(docId, s.id)}>
                  <td>{s.number}</td>
                  <td className="mono"><span className="dot" style={{ background: s.color || 'transparent', marginRight: 6 }} />{s.heading}</td>
                  <td>{s.page}</td>
                  <td><div className="row"><Bar v={s.eighths} max={maxE} />{s.lengthLabel}</div></td>
                  <td>{s.characters.join(', ')}</td>
                  <td className="muted">{s.synopsis}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {tab === 'locations' && (
          <table className="grid">
            <thead><tr><th>Location</th><th>Int/Ext</th><th>Scenes</th><th>Pages</th><th>Time of day</th><th>Characters</th></tr></thead>
            <tbody>
              {locations.map((l) => (
                <tr key={l.location}>
                  <td className="mono">{l.location}</td>
                  <td>{l.intExt.join(', ')}</td>
                  <td>{l.scenes.join(', ')}</td>
                  <td><div className="row"><Bar v={l.eighths} max={maxL} />{eighthsLabel(l.eighths)}</div></td>
                  <td>{Object.entries(l.times).map(([t, n]) => `${t} ×${n}`).join(', ')}</td>
                  <td>{l.characters.join(', ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {tab === 'elements' && (
          <table className="grid" style={{ maxWidth: 600 }}>
            <thead><tr><th>Line type</th><th>Count</th><th>Words</th></tr></thead>
            <tbody>
              {Object.entries(stats.elementCounts).sort((a, b) => b[1] - a[1]).map(([t, n]) => (
                <tr key={t}><td>{layoutFor(conn.script).format.elements[t]?.label || t}</td><td>{n}</td><td>{stats.elementWords[t] || 0}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

export function LocationsView({ docId }: { docId: string }) {
  return <ReportsView docId={docId} initial="locations" />;
}
