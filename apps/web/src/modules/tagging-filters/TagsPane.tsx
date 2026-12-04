import { watchTagPicker } from './tagPicker.js';
import { useEffect, useState, type ReactNode } from 'react';
import { Copy, Plus, Search, Trash2 } from 'lucide-react';
import { allLines, newId, type TagDef } from '@inkwell/shared/kernel';
import { removeTagDef, setTagDef } from '@inkwell/shared/modules/tagging-filters';
import { useStore } from '../../lib/store.js';
import { activeMeta, scriptConn } from '../../kernel/editor/activeScript.js';
import { applyTag, setFilter, tagEverywhere } from './actions.js';

const TAG_COLORS = ['#e5534b', '#f0883e', '#d29922', '#3fb950', '#39c5cf', '#58a6ff', '#a371f7', '#db61a2', '#8b949e'];

export function TagsPane({ categories = [], heading = 'Tagger', action, names, categoryLabel, initialCategory }: {
  categories?: readonly { label: string; color: string }[];
  heading?: string;
  initialCategory?: string;
  action?: ReactNode;
  names?: ReadonlyMap<string, string>;
  categoryLabel?: (category?: string) => string;
}) {
  const activeDocId = useStore((s) => s.activeDocId);
  const filter = useStore((s) => (activeDocId ? s.filters[activeDocId] : null));
  const [, force] = useState(0);
  const [name, setName] = useState('');
  const [cat, setCat] = useState(initialCategory || categories[0]?.label || '');
  useEffect(() => {
    const c = scriptConn();
    if (!c) return;
    const m = c.ydoc.getMap('meta');
    const f = () => force((x) => x + 1);
    m.observe(f);
    const off = c.onModel(f);
    return () => {
      m.unobserve(f);
      off();
    };
  }, [activeDocId]);
  useEffect(() => {
    let frame = 0;
    const cleanup = watchTagPicker(activeDocId, text => {
      if (text) setName(text.charAt(0).toUpperCase() + text.slice(1));
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => document.getElementById('tag-name-input')?.focus());
    });
    return () => { cleanup(); cancelAnimationFrame(frame); };
  }, [activeDocId]);
  const conn = scriptConn();
  if (!conn) return <div className="empty">Open a script to tag words, phrases or lines.</div>;
  const tags: TagDef[] = activeMeta()?.tags || [];
  const counts = new Map<string, number>();
  const samples = new Map<string, string[]>();
  for (const l of allLines(conn.script))
    for (const r of l.runs)
      for (const t of r.tags || []) {
        counts.set(t, (counts.get(t) || 0) + 1);
        const s = samples.get(t) || [];
        if (s.length < 3 && !s.includes(r.text)) s.push(r.text);
        samples.set(t, s);
      }
  const create = () => {
    if (!name.trim()) return;
    const bc = categories.find((c) => c.label === cat);
    const t: TagDef = { id: newId('tag'), name: name.trim(), color: bc?.color || TAG_COLORS[tags.length % TAG_COLORS.length], category: cat };
    setTagDef(conn.ydoc, t);
    setName('');
    const v = useStore.getState().activeView;
    const sel = v && !v.state.selection.empty ? v.state.doc.textBetween(v.state.selection.from, v.state.selection.to, ' ').trim() : '';
    applyTag(t.id);
    if (sel)
      useStore.getState().toast(`Tagged “${sel}” as ${t.category}.`, 'success', {
        label: 'Tag every occurrence',
        run: () => {
          const n = tagEverywhere(t.id, sel);
          useStore.getState().toast(`Tagged ${n} occurrence${n === 1 ? '' : 's'}.`, 'success');
        },
      });
  };
  const activeTags = filter?.kind === 'tags' ? filter.tags : [];
  return (
    <div>
      <div className="sidebar-head">
        <span className="grow">{heading}</span>
        {action}
        {filter && (
          <button className="link" onClick={() => setFilter(null)}>
            Clear filter
          </button>
        )}
      </div>
      <p className="faint" style={{ fontSize: 12, padding: '0 12px', margin: '0 0 6px' }}>
        Select a word, phrase or line in the script, then click a tag to apply it (click again to remove). Use the filter icon to show only tagged lines.
      </p>
      <div className="tree">
        {tags.map((t) => { const name = names?.get(t.id) || t.name; return (
          <div key={t.id} className="tree-item" data-tooltip={samples.get(t.id)?.join(' · ')}>
            <input type="color" value={t.color} aria-label={`Color for ${name}`} style={{ width: 18, height: 18, padding: 0, border: 0, background: 'none' }} onChange={(e) => setTagDef(conn.ydoc, { ...t, color: e.target.value })} />
            <button className="name link" style={{ textAlign: 'left', color: 'var(--text)' }} onClick={() => applyTag(t.id)} data-tooltip="Apply to selection">
              {name} <span className="faint">· {categoryLabel?.(t.category) || t.category}</span>
            </button>
            <span className="faint">{counts.get(t.id) || 0}</span>
            <button className={`icon-btn ${activeTags.includes(t.id) ? 'on' : ''}`} aria-pressed={activeTags.includes(t.id)} aria-label={`Filter script by ${name}`} data-tooltip="Filter by this tag" onClick={() => setFilter(activeTags.includes(t.id) ? (activeTags.length > 1 ? { kind: 'tags', tags: activeTags.filter((x) => x !== t.id) } : null) : { kind: 'tags', tags: [...activeTags, t.id] })}>
              <Search size={13} />
            </button>
            <button className="icon-btn" aria-label={`Tag every occurrence of ${name}`} data-tooltip={`Tag every occurrence of “${samples.get(t.id)?.[0]?.trim() || name}”`} onClick={() => { const n = tagEverywhere(t.id, samples.get(t.id)?.[0] || t.name); useStore.getState().toast(`Tagged ${n} occurrence${n === 1 ? '' : 's'}.`, 'success'); }}>
              <Copy size={13} />
            </button>
            <button className="icon-btn" aria-label={`Delete tag ${name}`} onClick={() => removeTagDef(conn.ydoc, t.id)}>
              <Trash2 size={13} />
            </button>
          </div>
        ); })}
        {!tags.length && <div className="empty">No tags yet.</div>}
      </div>
      <div className="col" style={{ padding: 10 }}>
        <input id="tag-name-input" placeholder="New tag (e.g. Red umbrella)" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); create(); } }} aria-label="New tag name" />
        <div className="row">
          {categories.length > 0 && <select value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Tag category" className="grow">
            {categories.map((c) => (
              <option key={c.label}>{c.label}</option>
            ))}
          </select>}
          <button className="btn small primary" onClick={create}>
            <Plus size={13} /> Add & apply
          </button>
        </div>
      </div>
    </div>
  );
}
