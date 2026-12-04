import { useEffect, useRef, useState } from 'react';
import { Plus, Trash2, Link2, Maximize } from 'lucide-react';
import { newId } from '@inkwell/shared/kernel';
import { useDoc } from '../../kernel/sync/useDoc.js';
import { useYJson } from '../../lib/hooks.js';
import { useStore } from '../../lib/store.js';

interface MNode {
  id: string;
  text: string;
  x: number;
  y: number;
  color: string;
}
interface MEdge {
  id: string;
  from: string;
  to: string;
}

const COLORS = ['', '#e5534b', '#f0883e', '#d29922', '#3fb950', '#58a6ff', '#a371f7', '#db61a2'];

export function MindMapView({ docId }: { docId: string }) {
  const conn = useDoc(`doc:${docId}`);
  const map = conn?.ydoc.getMap<Record<string, unknown>>('mind');
  const data = useYJson<{ nodes?: Record<string, MNode>; edges?: Record<string, MEdge> }>(map, {});
  const nodes = Object.fromEntries(Object.entries(data.nodes || {}).filter(([, n]) => n && typeof n.id === 'string' && typeof n.text === 'string' && Number.isFinite(n.x) && Number.isFinite(n.y)));
  const edges = Object.fromEntries(Object.entries(data.edges || {}).filter(([, e]) => e && typeof e.from === 'string' && typeof e.to === 'string'));
  const [sel, setSel] = useState<string | null>(null);
  const [linking, setLinking] = useState<string | null>(null);
  const [view, setView] = useState({ x: 400, y: 260, z: 1 });
  const ref = useRef<HTMLDivElement>(null);
  const project = useStore((s) => s.projects.find((p) => p.id === s.projectId));
  const canEdit = (project?.role === 'owner' || project?.role === 'editor') && !conn?.readOnly;
  const setNodes = (n: Record<string, MNode>) => map?.set('nodes', n);
  const setEdges = (e: Record<string, MEdge>) => map?.set('edges', e);
  const addChild = (parent: string | null) => {
    const p = parent ? nodes[parent] : null;
    const siblings = Object.values(edges).filter((e) => e.from === parent).length;
    const id = newId('n');
    const angle = siblings * 0.9 + (p ? Math.atan2(p.y, p.x) : 0);
    const n: MNode = { id, text: 'New idea', x: Math.round((p?.x || 0) + Math.cos(angle) * 200), y: Math.round((p?.y || 0) + Math.sin(angle) * 130), color: p?.color || '' };
    conn?.ydoc.transact(() => {
      setNodes({ ...nodes, [id]: n });
      if (parent) setEdges({ ...edges, [newId('e')]: { id: '', from: parent, to: id } });
    });
    setSel(id);
    setTimeout(() => {
      const el = document.querySelector<HTMLElement>(`[data-node="${id}"] [contenteditable]`);
      el?.focus();
      document.getSelection()?.selectAllChildren(el!);
    }, 50);
  };
  const remove = (id: string) => {
    if (id === 'root') return;
    const nn = { ...nodes };
    delete nn[id];
    const ne = Object.fromEntries(Object.entries(edges).filter(([, e]) => e.from !== id && e.to !== id));
    conn?.ydoc.transact(() => {
      setNodes(nn);
      setEdges(ne);
    });
    setSel(null);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!sel || !canEdit || (e.target as HTMLElement).isContentEditable) return;
      if (!ref.current?.closest('.leaf-body')?.contains(document.activeElement) && document.activeElement !== document.body) return;
      if (e.key === 'Tab') {
        e.preventDefault();
        addChild(sel);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const parent = Object.values(edges).find((x) => x.to === sel)?.from || null;
        addChild(parent || sel);
      } else if (e.key === 'Delete' || e.key === 'Backspace') remove(sel);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  const drag = (id: string) => (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).isContentEditable || !canEdit) return;
    e.stopPropagation();
    if (linking && linking !== id) {
      setEdges({ ...edges, [newId('e')]: { id: '', from: linking, to: id } });
      setLinking(null);
      return;
    }
    setSel(id);
    const n = nodes[id];
    const sx = e.clientX;
    const sy = e.clientY;
    let moved = false;
    const move = (ev: PointerEvent) => {
      moved = true;
      setNodes({ ...map!.get('nodes') as Record<string, MNode>, [id]: { ...n, x: Math.round(n.x + (ev.clientX - sx) / view.z), y: Math.round(n.y + (ev.clientY - sy) / view.z) } });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', () => { window.removeEventListener('pointermove', move); void moved; }, { once: true });
  };
  const pan = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('.mm-node')) return;
    setSel(null);
    const sx = e.clientX;
    const sy = e.clientY;
    const v0 = view;
    const move = (ev: PointerEvent) => setView({ ...v0, x: v0.x + ev.clientX - sx, y: v0.y + ev.clientY - sy });
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', () => window.removeEventListener('pointermove', move), { once: true });
  };
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      setView((v) => (e.ctrlKey || e.metaKey ? { ...v, z: Math.max(0.3, Math.min(2.5, v.z * (e.deltaY < 0 ? 1.1 : 0.9))) } : { ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, []);
  return (
    <div className="panel">
      <div className="view-header">
        <span className="muted" style={{ fontSize: 12 }}>Select a node: <kbd>Tab</kbd> child · <kbd>Enter</kbd> sibling · <kbd>Del</kbd> remove · double-click to edit · drag to move</span>
        <span className="grow" />
        {canEdit && <button className="btn small" disabled={!sel} onClick={() => sel && addChild(sel)}><Plus size={13} /> Child</button>}
        {canEdit && <button className={`btn small ${linking ? 'primary' : ''}`} disabled={!sel} onClick={() => setLinking(linking ? null : sel)}><Link2 size={13} /> {linking ? 'Click a node…' : 'Connect'}</button>}
        {canEdit && sel && (
          <span className="row" style={{ gap: 3 }}>
            {COLORS.map((c) => (
              <button key={c || 'none'} aria-label={c ? `Color ${c}` : 'No color'} onClick={() => setNodes({ ...nodes, [sel]: { ...nodes[sel], color: c } })} style={{ width: 16, height: 16, borderRadius: '50%', background: c || 'transparent', border: '1px solid var(--border-strong)', cursor: 'pointer' }} />
            ))}
          </span>
        )}
        {canEdit && sel && sel !== 'root' && <button className="icon-btn" aria-label="Delete node" onClick={() => remove(sel)}><Trash2 size={14} /></button>}
        <button className="icon-btn" aria-label="Center" onClick={() => setView({ x: (ref.current?.clientWidth || 800) / 2, y: (ref.current?.clientHeight || 500) / 2, z: 1 })}><Maximize size={14} /></button>
      </div>
      <div className="canvas" ref={ref} onPointerDown={pan} role="application" aria-label="Mind map">
        <div className="canvas-inner" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})` }}>
          <svg style={{ position: 'absolute', overflow: 'visible', left: 0, top: 0 }} width="1" height="1" aria-hidden>
            {Object.entries(edges).map(([k, e]) => {
              const a = nodes[e.from];
              const b = nodes[e.to];
              if (!a || !b) return null;
              const mx = (a.x + b.x) / 2;
              return <path key={k} d={`M${a.x},${a.y} C${mx},${a.y} ${mx},${b.y} ${b.x},${b.y}`} fill="none" stroke={b.color || 'var(--border-strong)'} strokeWidth={2} />;
            })}
          </svg>
          {Object.values(nodes).map((n) => (
            <div key={n.id} data-node={n.id} className={`mm-node ${sel === n.id ? 'selected' : ''} ${n.id === 'root' ? 'root' : ''}`} style={{ left: n.x, top: n.y, transform: 'translate(-50%, -50%)', ['--node-color' as string]: n.color || undefined }} onPointerDown={drag(n.id)} onDoubleClick={(e) => { const el = (e.currentTarget.querySelector('[contenteditable]') as HTMLElement); el?.focus(); }} tabIndex={0} role="button" aria-label={n.text} onFocus={() => setSel(n.id)}>
              <div contentEditable={canEdit} suppressContentEditableWarning onBlur={(e) => { const t = e.currentTarget.innerText.trim(); if (t !== n.text) setNodes({ ...(map!.get('nodes') as Record<string, MNode>), [n.id]: { ...n, text: t || 'Idea' } }); }} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); (e.target as HTMLElement).blur(); } e.stopPropagation(); }}>
                {n.text}
              </div>
            </div>
          ))}
          {!Object.keys(nodes).length && canEdit && (
            <button className="btn" onClick={() => setNodes({ root: { id: 'root', text: 'Central idea', x: 0, y: 0, color: '' } })}>Start mind map</button>
          )}
        </div>
      </div>
    </div>
  );
}
