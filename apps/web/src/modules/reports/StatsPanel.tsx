import { useLayout } from '#modules/pagination';
import { useMemo } from 'react';
import { computeStats } from '@inkwell/shared/modules/reports';
import { eighthsLabel } from '@inkwell/shared/modules/pagination';
import { useDoc } from '../../kernel/sync/useDoc.js';
import { useStore } from '../../lib/store.js';
import { projectDb } from '../../kernel/document/projectRecords.js';
import { screenTime } from '../../lib/format.js';
import { ShellSlot } from '../../core/modules/hosts.js';

export function StatsPanel({ docId }: { docId: string }) {
  const conn = useDoc(`doc:${docId}`);
  const layout = useLayout(conn);
  const projectId = useStore((s) => s.projectId);
  const stats = useMemo(() => (conn ? computeStats(conn.script, projectDb(projectId).characters().map((c) => ({ name: c.name, gender: c.gender, age: c.age })), layout ?? undefined) : null), [conn, conn?.script, projectId]);
  if (!stats) return null;
  const top = stats.characterStats.slice(0, 10);
  const max = Math.max(1, ...top.map((c) => c.words));
  return (
    <div className="panel">
      <div className="stat-grid">
        <div className="stat"><div className="v">{stats.pages}</div><div className="k">Pages</div></div>
        <div className="stat"><div className="v">{screenTime(stats.minutes)}</div><div className="k">Screen time</div></div>
        <div className="stat"><div className="v">{stats.words.toLocaleString()}</div><div className="k">Words</div></div>
        <div className="stat"><div className="v">{stats.scenes}</div><div className="k">Scenes</div></div>
        <div className="stat"><div className="v">{stats.characters}</div><div className="k">Speaking roles</div></div>
        <div className="stat"><div className="v">{Math.round(stats.dialogueShare * 100)}%</div><div className="k">Dialogue</div></div>
        <ShellSlot slot="reports.sessionWords" />
      </div>
      <div className="section-title">Dialogue by character</div>
      <div className="col" style={{ padding: '0 12px 8px', gap: 6 }}>
        {top.map((c) => (
          <div key={c.name} data-tooltip={`${c.speeches} speeches · ${c.scenes} scenes`}>
            <div className="row" style={{ fontSize: 12 }}>
              <span className="grow mono">{c.name}</span>
              <span className="muted">{Math.round(c.share * 100)}% · {c.words}w</span>
            </div>
            <div className="bar"><span style={{ width: `${(c.words / max) * 100}%` }} /></div>
          </div>
        ))}
        {!top.length && <div className="faint">No dialogue yet.</div>}
      </div>
      <div className="section-title">Scenes</div>
      <div className="col" style={{ padding: '0 12px', gap: 4, fontSize: 12 }}>
        <div className="row"><span className="grow">Average length</span><span>{eighthsLabel(Math.round(stats.averageSceneEighths))} pages</span></div>
        {stats.longestScene && <div className="row"><span className="grow">Longest</span><span>#{stats.longestScene.number} · {eighthsLabel(stats.longestScene.eighths)}</span></div>}
        {Object.entries(stats.intExt).map(([k, v]) => <div key={k} className="row"><span className="grow">{k}</span><span>{v}</span></div>)}
      </div>
      <div style={{ padding: 12 }}>
        <button className="btn small" onClick={() => useStore.getState().openTab({ kind: 'reports', docId })}>Open full reports</button>
      </div>
    </div>
  );
}

export default function StatsPanelEntry() {
  const docId = useStore(s => s.activeDocId);
  return docId ? <StatsPanel docId={docId} /> : null;
}
