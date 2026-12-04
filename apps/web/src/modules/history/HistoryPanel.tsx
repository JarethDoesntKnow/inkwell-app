import { useEffect, useState } from 'react';
import { History as HistoryIcon, Save } from 'lucide-react';
import { api } from '../../lib/api.js';
import { useStore } from '../../lib/store.js';

interface Session {
  from: number;
  to: number;
  start: number;
  end: number;
  count: number;
  users: { id: string; name: string; color: string }[];
}
interface Snapshot {
  id: string;
  name: string;
  kind: string;
  createdAt: number;
}

export function HistoryPanel({ docId }: { docId: string }) {
  const [data, setData] = useState<{ sessions: Session[]; snapshots: Snapshot[] } | null>(null);
  const [err, setErr] = useState('');
  const load = () =>
    api<{ sessions: Session[]; snapshots: Snapshot[] }>(`docs/${docId}/history`)
      .then(setData)
      .catch((e) => setErr(e.message));
  useEffect(() => {
    void load();
    const t = setInterval(load, 30000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId]);
  const open = (ref: string) => useStore.getState().openTab({ kind: 'history', docId, ref });
  return (
    <div className="panel">
      <div className="panel-tools">
        <button className="btn small" onClick={() => useStore.setState({ modal: { kind: 'prompt', title: 'Save draft', label: 'Draft name', value: `Draft ${new Date().toLocaleDateString()}`, onSubmit: async (n) => { await api(`docs/${docId}/snapshots`, { body: { name: n } }); void load(); useStore.getState().toast('Draft saved', 'success'); } } })}>
          <Save size={12} /> Save draft
        </button>
        <button className="btn small" onClick={() => open('')}>
          <HistoryIcon size={12} /> Browse & compare
        </button>
      </div>
      {err && <div className="empty">{err}</div>}
      {data && (
        <>
          <div className="section-title">Named drafts</div>
          {!data.snapshots.length && <div className="faint" style={{ padding: '0 12px', fontSize: 12 }}>None yet.</div>}
          {data.snapshots.map((s) => (
            <div key={s.id} className="timeline-item" role="button" tabIndex={0} onClick={() => open('s' + s.id)}>
              <Save size={13} />
              <span className="grow">{s.name}</span>
              <span className="faint" style={{ fontSize: 11 }}>{new Date(s.createdAt).toLocaleDateString()}</span>
            </div>
          ))}
          <div className="section-title">Timeline</div>
          {data.sessions.map((s) => (
            <div key={s.from} className="timeline-item" role="button" tabIndex={0} onClick={() => open('u' + s.to)} data-tooltip={`${s.count} changes`}>
              <span style={{ display: 'flex' }}>
                {s.users.slice(0, 3).map((u) => (
                  <span key={u.id} className="avatar" style={{ background: u.color, width: 18, height: 18, fontSize: 9, marginRight: -4 }}>{u.name[0]}</span>
                ))}
              </span>
              <span className="grow" style={{ marginLeft: 6 }}>
                {new Date(s.end).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                <div className="faint" style={{ fontSize: 11 }}>{s.users.map((u) => u.name).join(', ') || 'System'} · {s.count} edit{s.count === 1 ? '' : 's'}</div>
              </span>
            </div>
          ))}
        </>
      )}
    </div>
  );
}
