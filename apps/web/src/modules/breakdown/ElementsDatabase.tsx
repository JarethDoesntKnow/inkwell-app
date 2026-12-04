import { useProjectDocuments } from '../../lib/projectDocuments.js';
import { layoutFor } from '#modules/pagination';
import { useMemo, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { createElement, elementUsage, scriptWithElementNames, type ElementResolver, computeBreakdown, categoryLabel, entityNodeId, manualItemsOf, readSceneRecords, BREAKDOWN_CATEGORIES, BREAKDOWN_MAP, type ElementSummary, patchElement, removeElement } from '@inkwell/shared/modules/breakdown';
import { openEntity } from '../../core/graph/navigation.js';
import { type DatabaseSectionContext } from '../../core/modules/api.js';
import { useYJson } from '../../lib/hooks.js';
import { RecordInput } from '../../lib/RecordInput.js';
import { useElementIndex } from './data.js';
import { ELEMENT_STATUSES } from './statuses.js';

export default function ElementsDatabase({ conn, canEdit, active }: DatabaseSectionContext) {
  const [newEl, setNewEl] = useState({ name: '', category: 'props' });
  return active ? <ElementRecords conn={conn} canEdit={canEdit} newEl={newEl} setNewEl={setNewEl} /> : null;
}

function ElementRecords({ conn, canEdit, newEl, setNewEl }: Pick<DatabaseSectionContext, 'conn' | 'canEdit'> & {
  newEl: { name: string; category: string };
  setNewEl: (value: { name: string; category: string }) => void;
}) {
  const documents = useProjectDocuments();
  const elements = useElementIndex(conn.ydoc);
  const manualData = useYJson(conn.ydoc.getMap(BREAKDOWN_MAP), {});
  const detected = useMemo(() => documents.flatMap(item => {
    if (!item.ready || !item.script) return [];
    const manual = manualItemsOf(readSceneRecords(conn.ydoc, item.doc.id));
    return computeBreakdown(scriptWithElementNames(conn.ydoc, item.script), layoutFor(item.conn.script), { manual }).elements
      .filter(e => e.category !== 'cast' && e.category !== 'locations')
      .map(e => ({ ...e, doc: item.doc.name }));
  }), [documents, conn, manualData, elements]);
  return <ElementsTable detected={detected} elements={elements} canEdit={canEdit}
    onSet={(id, v) => patchElement(conn.ydoc, id || createElement(conn.ydoc, v.category, v.name), { name: v.name, category: v.category }, v)}
    onDelete={id => removeElement(conn.ydoc, id)} newEl={newEl} setNewEl={setNewEl} />;
}

type Detail = { id?: string; name: string; category: string; notes?: string; status?: string; source?: string; department?: string };

function ElementsTable({ detected, elements, canEdit, onSet, onDelete, newEl, setNewEl }: { detected: (ElementSummary & { doc: string })[]; elements: ElementResolver | null; canEdit: boolean; onSet: (id: string, v: Detail) => void; onDelete: (id: string) => void; newEl: { name: string; category: string }; setNewEl: (v: { name: string; category: string }) => void }) {
  // grouped by identity: a deleted element's tags are listed apart, never credited to one that took its name
  const usage = elements ? elementUsage(elements, detected) : [];
  const order = new Map(BREAKDOWN_CATEGORIES.map((c, i) => [c.id, i]));
  const sorted = usage.sort((a, b) => (order.get(a.category) ?? 99) - (order.get(b.category) ?? 99) || a.name.localeCompare(b.name));
  const list = sorted.filter((r) => !r.deleted);
  const detached = sorted.filter((r) => r.deleted);
  const usesOf = (r: (typeof usage)[number]) => r.uses.map((e) => `${e.doc}: ${e.scenes.join(', ')}`);
  // no record yet: '' asks for a new element (a fresh identity, never a deleted one)
  const set = (r: (typeof usage)[number], patch: Partial<Detail>) => onSet(r.record?.id || '', { ...(r.record || { name: r.name, category: r.category }), ...patch });
  return (
    <>
      <p className="muted" style={{ marginTop: 0 }}>Every prop, wardrobe item, vehicle, effect and other element tagged in this project's scripts. Track status and sourcing here; it shows up on breakdown sheets and the elements CSV.</p>
      {canEdit && (
        <div className="row" style={{ marginBottom: 10 }}>
          <input placeholder="Add an element (e.g. Antique pocket watch)" value={newEl.name} onChange={(e) => setNewEl({ ...newEl, name: e.target.value })} className="grow" aria-label="New element name" />
          <select value={newEl.category} onChange={(e) => setNewEl({ ...newEl, category: e.target.value })} aria-label="New element category">
            {BREAKDOWN_CATEGORIES.filter((c) => c.id !== 'cast' && c.id !== 'locations').map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
          <button className="btn" disabled={!newEl.name.trim()} onClick={() => { onSet('', { name: newEl.name.trim(), category: newEl.category }); setNewEl({ ...newEl, name: '' }); }}><Plus size={12} /> Add</button>
        </div>
      )}
      <table className="grid">
        <thead><tr><th>Category</th><th>Element</th><th>Used in</th><th>Status</th><th>Source</th><th>Department</th><th>Notes</th><th><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>
          {list.map((r) => {
            const d: Partial<Detail> = r.record || {};
            const c = BREAKDOWN_CATEGORIES.find((x) => x.id === r.category);
            const uses = usesOf(r);
            return (
              <tr key={r.row}>
                <td><span className="dot" style={{ background: c?.color, marginRight: 6 }} />{categoryLabel(r.category)}</td>
                <td><button className="link" style={{ fontWeight: 600 }} onClick={() => openEntity(r.id ? `element:${r.id}` : entityNodeId(r.category, r.name))}>{r.name}</button></td>
                <td style={{ fontSize: 12 }}>{uses.length ? uses.map((u) => <div key={u}>{u}</div>) : <span className="faint">Not tagged in any script yet</span>}</td>
                <td>
                  <select value={d.status || ''} disabled={!canEdit} onChange={(e) => set(r, { status: e.target.value })} aria-label={`Status of ${r.name}`}>
                    {ELEMENT_STATUSES.map((s) => <option key={s} value={s}>{s || '–'}</option>)}
                  </select>
                </td>
                <td><RecordInput value={d.source} disabled={!canEdit} onSave={(v) => set(r, { source: v })} label={`Source of ${r.name}`} width={130} /></td>
                <td><RecordInput value={d.department} disabled={!canEdit} onSave={(v) => set(r, { department: v })} label={`Department for ${r.name}`} width={110} /></td>
                <td><RecordInput value={d.notes} disabled={!canEdit} onSave={(v) => set(r, { notes: v })} label={`Notes for ${r.name}`} width={220} /></td>
                <td>{canEdit && r.record && <button className="icon-btn" aria-label={`Clear details for ${r.name}`} onClick={() => onDelete(r.record!.id!)}><Trash2 size={13} /></button>}</td>
              </tr>
            );
          })}
          {!list.length && <tr><td colSpan={8} className="faint">No elements yet. Tag props, wardrobe and other items in a script with the tagger (Ctrl/⌘+Alt+G).</td></tr>}
        </tbody>
      </table>
      {detached.length > 0 && (
        <section className="card" style={{ marginTop: 16 }} aria-label="Tags of removed elements">
          <strong>Tags of removed elements</strong>
          <p className="muted" style={{ margin: '4px 0 8px' }}>These words were tagged as elements that have since been removed. Tag them again to link them to an element.</p>
          <ul style={{ margin: 0, paddingLeft: 0, listStyle: 'none', display: 'grid', gap: 4 }}>
            {detached.map((r) => (
              <li key={r.row}>
                <span className="dot" style={{ background: BREAKDOWN_CATEGORIES.find((x) => x.id === r.category)?.color, marginRight: 6 }} />
                {r.name} <span className="faint">({categoryLabel(r.category)}, removed)</span> · <span style={{ fontSize: 12 }}>{usesOf(r).join('; ')}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
