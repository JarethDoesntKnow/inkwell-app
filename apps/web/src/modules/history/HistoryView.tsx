import { useEffect, useRef, useState } from 'react';
import { RotateCcw, GitCompare, Save } from 'lucide-react';
import { lineText, type ScriptDoc } from '@inkwell/shared/kernel';
import type { LineDiff } from '@inkwell/shared/kernel/document/diff';
import { ScriptPages } from '#modules/pdf';
import { useFitZoom } from '../../lib/hooks.js';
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
  createdAt: number;
}

function Diff({ diff }: { diff: LineDiff[] }) {
  return (
    <div className="page-sheet paper-white" style={{ padding: '0.6in 0', minHeight: 0, width: 'min(8.5in, 100%)' }}>
      {diff.map((d, i) => {
        if (d.op === 'same') return <div key={i} className="diff-line" style={{ paddingLeft: '1in', opacity: 0.55 }}>{lineText(d.a!) || ' '}</div>;
        if (d.op === 'add') return <div key={i} className="diff-line add" style={{ paddingLeft: '1in' }}>+ {lineText(d.b!)}</div>;
        if (d.op === 'del') return <div key={i} className="diff-line del" style={{ paddingLeft: '1in' }}>− {lineText(d.a!)}</div>;
        return (
          <div key={i} className="diff-line" style={{ paddingLeft: '1in', background: 'color-mix(in srgb, var(--warning) 10%, transparent)' }}>
            ~ {d.a!.type !== d.b!.type && <span className="pill">{d.a!.type} → {d.b!.type}</span>} {d.words!.map((w, k) => (w.op === 'add' ? <ins key={k}>{w.text}</ins> : w.op === 'del' ? <del key={k}>{w.text}</del> : <span key={k}>{w.text}</span>))}
          </div>
        );
      })}
    </div>
  );
}

type Step = { id: number; ts: number; userId: string | null };

/** Slider over every single edit of the session containing `value` (a "u<id>" ref). */
function SessionScrubber({ docId, sessions, value, onChange, label, name }: { docId: string; sessions: Session[]; value: string; onChange: (ref: string) => void; label: string; name: string }) {
  const id = value.startsWith('u') ? Number(value.slice(1)) : null;
  const session = id != null ? sessions.find((s) => id >= s.from && id <= s.to) : undefined;
  const [steps, setSteps] = useState<{ from: number; list: Step[] } | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!session || session.count < 2) return setSteps(null);
    let live = true;
    api<{ steps: Step[] }>(`docs/${docId}/history/steps?from=${session.from}&to=${session.to}`).then((r) => live && setSteps({ from: session.from, list: r.steps }));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.from, session?.to, docId]);
  if (!session || !steps || steps.list.length < 2 || steps.from !== session.from) return null;
  const idx = drag ?? Math.max(0, steps.list.findIndex((x) => x.id >= id!));
  const at = steps.list[idx];
  const scrubTo = (i: number) => {
    setDrag(i);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      onChange('u' + steps.list[i].id);
      setDrag(null);
    }, 180);
  };
  return (
    <label className="history-scrub-row">
      <span className="history-scrub-label">{label}</span>
      <input type="range" className="grow" min={0} max={steps.list.length - 1} value={idx} onChange={(e) => scrubTo(Number(e.target.value))} aria-label={name} aria-valuetext={`Edit ${idx + 1} of ${steps.list.length}, ${new Date(at.ts).toLocaleTimeString()}`} />
      <span className="muted history-scrub-pos">
        Edit {idx + 1} / {steps.list.length} · {new Date(at.ts).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' })}
      </span>
    </label>
  );
}

export function HistoryView({ docId }: { docId: string }) {
  const tab = useStore((s) => {
    for (const l of [s.layout].flatMap(function f(n): never[] { return (n.type === 'leaf' ? [n] : n.children.flatMap(f)) as never[]; }) as { tabs: { kind: string; docId?: string; ref?: string }[] }[]) {
      const t = l.tabs.find((x) => x.kind === 'history' && x.docId === docId);
      if (t) return t;
    }
    return null;
  });
  const doc = useStore((s) => s.projects.find((p) => p.id === s.projectId)?.documents.find((d) => d.id === docId));
  const [data, setData] = useState<{ sessions: Session[]; snapshots: Snapshot[]; hasMore?: boolean; totalEdits?: number } | null>(null);
  const [sel, setSel] = useState<string>(tab?.ref || '');
  const bodyRef = useRef<HTMLDivElement>(null);
  const fit = useFitZoom(bodyRef, 8.5 * 96 + 32);
  const [compareTo, setCompareTo] = useState<string>('live');
  const [mode, setMode] = useState<'preview' | 'compare'>('preview');
  const [content, setContent] = useState<{ script?: ScriptDoc; markdown?: string } | null>(null);
  const [diff, setDiff] = useState<{ diff?: LineDiff[]; summary?: { added: number; removed: number; changed: number }; a?: string; b?: string } | null>(null);
  const project = useStore((s) => s.projects.find((p) => p.id === s.projectId));
  const canEdit = project?.role === 'owner' || project?.role === 'editor';
  const load = () => api<NonNullable<typeof data>>(`docs/${docId}/history`).then((d) => { setData(d); if (!sel && d.sessions[0]) setSel('u' + d.sessions[0].to); });
  const loadOlder = () => {
    const oldest = data?.sessions[data.sessions.length - 1];
    if (!oldest) return;
    api<NonNullable<typeof data>>(`docs/${docId}/history?before=${oldest.from}`).then((d) => setData((cur) => (cur ? { ...cur, sessions: [...cur.sessions, ...d.sessions], hasMore: d.hasMore } : d)));
  };
  // the session the selected update belongs to, and its individual updates for the scrubber
  const selId = sel.startsWith('u') ? Number(sel.slice(1)) : null;
  const session = selId != null ? data?.sessions.find((s) => selId >= s.from && selId <= s.to) : undefined;
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId]);
  useEffect(() => {
    if (!sel) return;
    if (mode === 'preview') api<typeof content>(`docs/${docId}/version/${sel}`).then(setContent);
    else api<typeof diff>(`docs/${docId}/compare?a=${sel}&b=${compareTo}`).then(setDiff);
  }, [sel, compareTo, mode, docId]);
  const restore = () =>
    useStore.setState({
      modal: {
        kind: 'confirm',
        title: 'Restore this version?',
        body: 'The whole document is replaced with this version. Nothing is lost: the current state stays in the history timeline.',
        okLabel: 'Restore',
        onOk: async () => {
          await api(`docs/${docId}/restore`, { body: { ref: sel } });
          useStore.getState().toast('Version restored.', 'success');
          void load();
        },
      },
    });
  // an intermediate edit belongs to the session ending at or after it
  const sessionRef = (ref: string) => {
    const n = Number(ref.slice(1));
    const s = data?.sessions.find((x) => n >= x.from && n <= x.to);
    return s ? 'u' + s.to : ref;
  };
  const refs: [string, string][] = data ? [['live', 'Current version'], ...data.snapshots.map((s) => ['s' + s.id, `Draft: ${s.name}`] as [string, string]), ...data.sessions.map((s) => ['u' + s.to, new Date(s.end).toLocaleString()] as [string, string])] : [];
  return (
    <div className="panel">
      <div className="view-header">
        <span className="title">History · {doc?.name}</span>
        <button className={`chip ${mode === 'preview' ? 'on' : ''}`} onClick={() => setMode('preview')}>Preview</button>
        <button className={`chip ${mode === 'compare' ? 'on' : ''}`} onClick={() => setMode('compare')}><GitCompare size={11} /> Compare</button>
        {mode === 'compare' && (
          <>
            <span className="muted" style={{ fontSize: 12 }}>with</span>
            <select value={refs.some(([k]) => k === compareTo) ? compareTo : sessionRef(compareTo)} onChange={(e) => setCompareTo(e.target.value)} aria-label="Compare with">
              {refs.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </>
        )}
        <span className="grow" />
        {canEdit && sel && sel !== 'live' && <button className="btn small primary" onClick={restore}><RotateCcw size={12} /> Restore this version</button>}
      </div>
      <div className="history-layout">
        <div className="history-list" aria-label="Versions">
          <div className="section-title">Named drafts</div>
          {data?.snapshots.map((s) => (
            <button type="button" key={s.id} className={`timeline-item ${sel === 's' + s.id ? 'selected' : ''}`} onClick={() => setSel('s' + s.id)} aria-pressed={sel === 's' + s.id}>
              <Save size={13} /> <span className="grow">{s.name}</span>
            </button>
          ))}
          {!data?.snapshots.length && <div className="faint" style={{ padding: '0 12px', fontSize: 12 }}>None yet.</div>}
          <div className="section-title">Every change ({data?.totalEdits ?? data?.sessions.reduce((a, s) => a + s.count, 0) ?? 0} edits)</div>
          {data?.sessions.map((s) => (
            <button type="button" key={s.to} className={`timeline-item ${session === s ? 'selected' : ''}`} onClick={() => setSel('u' + s.to)} aria-pressed={session === s}>
              <span className="grow">
                {new Date(s.end).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                <span className="faint timeline-sub">{s.users.map((u) => u.name).join(', ') || 'System'} · {s.count} edits</span>
              </span>
            </button>
          ))}
          {data?.hasMore && (
            <div style={{ padding: 8 }}>
              <button className="btn small" style={{ width: '100%' }} onClick={loadOlder}>Load older sessions</button>
            </div>
          )}
        </div>
        <div className="view-body" style={{ background: 'var(--bg-alt)', padding: 16 }} ref={bodyRef}>
          {data && (
            <div className="history-scrub card">
              <SessionScrubber docId={docId} sessions={data.sessions} value={sel} onChange={setSel} label={mode === 'compare' ? 'Version A' : 'Scrub this session'} name="Scrub through every edit in this session" />
              {mode === 'compare' && <SessionScrubber docId={docId} sessions={data.sessions} value={compareTo} onChange={setCompareTo} label="Version B" name="Scrub version B through every edit in its session" />}
            </div>
          )}
          {mode === 'preview' && content?.script && <ScriptPages script={content.script} zoom={fit} titlePage={false} />}
          {mode === 'preview' && content?.markdown != null && <pre className="card" style={{ whiteSpace: 'pre-wrap' }}>{content.markdown}</pre>}
          {mode === 'compare' && diff?.summary && (
            <>
              <div className="row" style={{ marginBottom: 10 }}>
                <span className="pill" style={{ color: 'var(--success)' }}>+{diff.summary.added} added</span>
                <span className="pill" style={{ color: 'var(--danger)' }}>−{diff.summary.removed} removed</span>
                <span className="pill" style={{ color: 'var(--warning)' }}>~{diff.summary.changed} changed</span>
              </div>
              <Diff diff={diff.diff!.filter((d, i, arr) => d.op !== 'same' || arr.slice(Math.max(0, i - 2), i + 3).some((x) => x.op !== 'same'))} />
            </>
          )}
          {mode === 'compare' && diff?.a != null && (
            <div className="row" style={{ alignItems: 'flex-start' }}>
              <pre className="card grow" style={{ whiteSpace: 'pre-wrap' }}>{diff.a}</pre>
              <pre className="card grow" style={{ whiteSpace: 'pre-wrap' }}>{diff.b}</pre>
            </div>
          )}
          {!sel && <div className="empty">Pick a point in the timeline.</div>}
        </div>
      </div>
    </div>
  );
}
