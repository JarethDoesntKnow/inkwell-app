import { shareDisclosure } from '@inkwell/shared/kernel';
import { breakdownShareFields } from '@inkwell/shared/modules/breakdown';
import { breakdownRecord } from '@inkwell/shared/modules/breakdown';
import { setPreference, usePreference } from '../../core/modules/preferences.js';
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, Download, FileText, Link2, Plus, Printer, Tags, Trash2, X } from 'lucide-react';
import { BREAKDOWN_CATEGORIES, MAX_ELEMENT_NAME, MAX_NOTE, addManualItem, categoryLabel, describeSceneChanges, ensureEntity, entityNodeId, moveSceneRecord, removeManualItem, removeSceneRecord, setSceneNotes, patchElement, createElement, safeNoteText, writeBreakdownCsv, writeBreakdownHtml, writeElementsCsv, type BreakdownItem, type ElementRecord } from '@inkwell/shared/modules/breakdown';
import { eighthsLabel } from '@inkwell/shared/modules/pagination';
import { openModal } from '../../core/modules/navigation.js';
import { useStore } from '../../lib/store.js';
import { download } from '../../lib/api.js';
import { revealLine } from '../../editor/navigation.js';
import { openEntity } from '../../core/graph/navigation.js';
import { NotesField } from './NotesField.js';
import { usePaneLabel } from '../../lib/pane.js';
import { breakdownEdit } from './history.js';
import { markReviewed, sceneLabel, useBreakdown, type BreakdownData, type OrphanSheet, type SceneSheet } from './data.js';

import { ELEMENT_STATUSES } from './statuses.js';
import { Field } from './Field.js';

const safe = (s: string) => s.replace(/[^\p{L}\p{N} ._-]+/gu, '_');

export function BreakdownView({ docId }: { docId: string }) {
  const label = usePaneLabel();
  const data = useBreakdown(docId);
  const docName = useStore((s) => s.projects.find((p) => p.id === s.projectId)?.documents.find((d) => d.id === docId)?.name || 'script');
  const breakdownMode = usePreference('breakdown.mode');
  const [mode, setMode] = useState<'sheets' | 'elements'>('sheets');
  const [cat, setCat] = useState('all');
  const [selected, setSelected] = useState<string | null>(null);
  const detailPane = useRef<HTMLElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const [focusRequest, requestFocus] = useState(0);
  useLayoutEffect(() => {
    if (focusRequest) detailPane.current?.focus();
  }, [focusRequest]);

  function selectSheet(id: string, button: HTMLButtonElement) {
    opener.current = button;
    setSelected(id);
    requestFocus(count => count + 1);
  }

  const [onlyFlagged, setOnlyFlagged] = useState(false);
  if (!data) return <div className="empty">Loading breakdown…</div>;
  const { breakdown, conn, details, sheets, orphans, flagged, canEdit } = data;
  const script = conn.script;
  const name = safe(docName);
  const visible = sheets.filter((s) => !s.scene.omitted && !s.scene.cut);
  const listed = visible.filter((s) => (!onlyFlagged || s.changes.length) && (cat === 'all' || (s.items[cat] || []).length));
  // omitted scenes keep their sheet, so a selection may point at one of them
  const current = selected?.startsWith('orphan:') ? null : (selected ? sheets.find((s) => s.scene.id === selected) : null) || listed[0] || null;
  const orphan = selected?.startsWith('orphan:') ? orphans.find((o) => `orphan:${o.sceneId}` === selected) || null : null;
  const hidden = sheets.filter((s) => (s.scene.omitted || s.scene.cut) && (s.changes.length || s.record?.items.length || s.record?.notes.trim() || Object.values(s.items).some((l) => l.length)));
  const printSheets = () => {
    const html = writeBreakdownHtml(script, details, breakdown);
    const w = window.open('', '_blank');
    if (!w) return download(`${name} - breakdown.html`, html, 'text/html');
    w.document.write(html);
    w.document.close();
    setTimeout(() => w.print(), 400);
  };
  const tagInScript = () => {
    setPreference('breakdown.mode', true);
    useStore.getState().openTab({ kind: 'script', docId });
    useStore.getState().toast('Breakdown mode is on: select words in the script to tag them.', 'info');
  };
  return (
    <div className="panel breakdown">
      <div className="view-header">
        <button className={`chip ${mode === 'sheets' ? 'on' : ''}`} aria-pressed={mode === 'sheets'} onClick={() => setMode('sheets')}>Breakdown sheets</button>
        <button className={`chip ${mode === 'elements' ? 'on' : ''}`} aria-pressed={mode === 'elements'} onClick={() => setMode('elements')}>Elements ({breakdown.elements.length})</button>
        <select value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Category">
          <option value="all">All categories</option>
          {BREAKDOWN_CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>
        <span className="grow" />
        {canEdit && <button className={`btn small ${breakdownMode ? 'on' : ''}`} onClick={tagInScript}><Tags size={12} /> Tag in script</button>}
        <button className="btn small" onClick={() => download(`${name} - breakdown.csv`, writeBreakdownCsv(script, breakdown), 'text/csv')}><Download size={12} /> Breakdown CSV</button>
        <button className="btn small" onClick={() => download(`${name} - elements.csv`, writeElementsCsv(script, details, breakdown), 'text/csv')}><Download size={12} /> Elements CSV</button>
        <button className="btn small" onClick={printSheets}><Printer size={12} /> Print sheets</button>
        {canEdit && <button className="btn small primary" onClick={() => openModal({ kind: 'share.links', payload: { resource: { kind: 'breakdown', docId, title: `Breakdown sheets of ${docName}`, disclosure: shareDisclosure(breakdownShareFields, true) } } })}><Link2 size={12} /> Share</button>}
      </div>
      {flagged > 0 && (
        <div className="stale-banner" role="status">
          <AlertTriangle size={14} />
          <span className="grow">
            The script changed under {flagged === 1 ? '1 breakdown sheet' : `${flagged} breakdown sheets`}. Check {flagged === 1 ? 'it' : 'them'} against the script, then mark {flagged === 1 ? 'it' : 'them'} reviewed.
          </span>
          <label className="check"><input type="checkbox" checked={onlyFlagged} onChange={(e) => setOnlyFlagged(e.target.checked)} /> Only changed</label>
          {canEdit && sheets.some((s) => s.changes.length) && <button className="btn small" onClick={() => markReviewed(data, docId)}><Check size={12} /> Mark all reviewed</button>}
        </div>
      )}
      {mode === 'elements' ? (
        <div className="view-body" style={{ padding: 16 }}>
          <ElementsTable data={data} docId={docId} cat={cat} />
        </div>
      ) : (
        <div className="breakdown-body">
          <nav className="breakdown-scenes" aria-label={label('Scenes')}>
            {listed.map((s) => {
              const count = Object.values(s.items).reduce((n, l) => n + l.length, 0);
              return (
                <button key={s.scene.id} className={`breakdown-scene ${current?.scene.id === s.scene.id ? 'active' : ''}`} aria-current={current?.scene.id === s.scene.id} onClick={event => selectSheet(s.scene.id, event.currentTarget)}>
                  <strong>{s.scene.number}</strong>
                  <span className="grow mono">{s.scene.heading || 'Untitled scene'}</span>
                  {s.changes.length > 0 && <span className="flag" aria-label="Script changed" data-tooltip="Script changed since the last review"><AlertTriangle size={12} /></span>}
                  <span className="faint">{count}</span>
                </button>
              );
            })}
            {!listed.length && <div className="empty">{visible.length ? 'No scene matches this filter.' : sheets.length ? 'Every scene in this script is omitted.' : 'This script has no scenes yet. Add a scene heading (INT. or EXT.) to start a breakdown.'}</div>}
            {(orphans.length > 0 || hidden.length > 0) && <div className="sidebar-head">Removed from the script</div>}
            {hidden.map((s) => (
              <button key={s.scene.id} className={`breakdown-scene removed ${current?.scene.id === s.scene.id ? 'active' : ''}`} aria-current={current?.scene.id === s.scene.id} onClick={event => selectSheet(s.scene.id, event.currentTarget)}>
                <strong>{s.scene.number}</strong>
                <span className="grow mono">{s.record?.snapshot?.heading || s.scene.heading || 'Omitted scene'}</span>
                <span className="flag" aria-label="Scene omitted" data-tooltip={s.changes.length ? 'Omitted since the last review' : 'Omitted'}><AlertTriangle size={12} /></span>
              </button>
            ))}
            {orphans.map((o) => (
              <button key={o.sceneId} className={`breakdown-scene removed ${selected === `orphan:${o.sceneId}` ? 'active' : ''}`} onClick={event => selectSheet(`orphan:${o.sceneId}`, event.currentTarget)}>
                <strong>{o.record.snapshot?.number || '–'}</strong>
                <span className="grow mono">{o.record.snapshot?.heading || 'Deleted scene'}</span>
                <span className="flag" aria-label="Scene deleted"><Trash2 size={12} /></span>
              </button>
            ))}
          </nav>
          <section ref={detailPane} className="view-body breakdown-sheet-wrap" tabIndex={-1} aria-label={label('Scene breakdown')}
            onKeyDown={event => {
              if (event.key !== 'Escape' || event.defaultPrevented || !opener.current?.isConnected ||
                  !(event.target instanceof HTMLElement) || !event.currentTarget.contains(event.target) ||
                  event.target.closest('input, select, textarea, [contenteditable="true"]')) return;
              event.stopPropagation();
              opener.current.focus();
            }}>
            {orphan ? <OrphanView data={data} docId={docId} orphan={orphan} onDone={() => setSelected(null)} /> : current ? <Sheet key={current.scene.id} data={data} docId={docId} sheet={current} filter={cat} /> : <div className="empty">Select a scene to see its breakdown sheet.</div>}
          </section>
        </div>
      )}
    </div>
  );
}

function ItemPill({ item, color, details, onRemove }: { item: BreakdownItem; color: string; details: Record<string, ElementRecord>; onRemove?: () => void }) {
  const d = breakdownRecord(details, item);
  return (
    <span className="element-pill" style={{ '--c': color } as React.CSSProperties}>
      <button className="element-open" onClick={() => openEntity(item.elementId ? `element:${item.elementId}` : d?.id ? `element:${d.id}` : entityNodeId(item.category, item.name))} data-tooltip={d?.notes || (item.count > 1 ? `${item.count} mentions in this scene` : item.count ? 'Tagged in the script' : 'Added by hand')}>
        {item.name}
        {item.count > 1 && <small> ×{item.count}</small>}
        {d?.status && <small> · {d.status}</small>}
      </button>
      {onRemove && (
        <button className="element-remove" aria-label={`Remove ${item.name} from this scene`} onClick={onRemove}>
          <X size={11} />
        </button>
      )}
    </span>
  );
}

function Sheet({ data, docId, sheet, filter }: { data: BreakdownData; docId: string; sheet: SceneSheet; filter: string }) {
  const paneId = useId();
  const label = usePaneLabel();
  const { canEdit, project, details, breakdown } = data;
  const sc = sheet.scene;
  const [cat, setCat] = useState(filter !== 'all' && filter !== 'cast' ? filter : 'props');
  const [name, setName] = useState('');
  const noteText = useMemo(() => (project ? safeNoteText(project, docId, sc.id) : null), [project, docId, sc.id]);
  const known = useMemo(() => [...new Set([...breakdown.elements.filter((e) => e.category === cat).map((e) => e.name), ...Object.values(details).filter((d) => d?.category === cat).map((d) => d.name)])].sort((a, b) => a.localeCompare(b)), [breakdown, details, cat]);
  const add = () => {
    if (!project || !name.trim()) return;
    const key = breakdownEdit(project, () => addManualItem(project, docId, sc.id, { category: cat, name }));
    if (!key) return;
    ensureEntity(project, cat, name);
    setName('');
  };
  const cats = BREAKDOWN_CATEGORIES.filter((c) => (sheet.items[c.id] || []).length);
  const gone = !!(sc.omitted || sc.cut) || sheet.changes.includes('omitted');
  return (
    <article className="breakdown-sheet card" aria-label={`Breakdown sheet for scene ${sc.number}`}>
      <header>
        <div className="num">{sc.number}</div>
        <div className="grow">
          <h2 className="mono">{sc.heading || (gone && sheet.record?.snapshot?.heading) || 'Untitled scene'}</h2>
          <div className="faint">
            Page {sc.page} · {sc.lengthLabel} pg{sc.synopsis ? ` · ${sc.synopsis}` : ''}
          </div>
        </div>
        <button className="btn small" onClick={() => void revealLine(docId, sc.id)}><FileText size={12} /> Go to scene</button>
      </header>
      {(sheet.changes.length > 0 || gone) && (
        <div className="stale-box" role="alert">
          <AlertTriangle size={14} />
          <div className="grow">
            <strong>{gone ? 'This scene was omitted' : 'The script changed under this sheet'}</strong>
            <div>{sheet.changes.length > 0 && describeSceneChanges(sheet.changes, sheet.record?.snapshot, sheet.current)} {gone ? 'Its breakdown is kept in case the scene comes back.' : 'Check the elements below against the scene.'}</div>
          </div>
          {canEdit && sheet.changes.length > 0 && <button className="btn small" onClick={() => markReviewed(data, docId, [sc.id])}><Check size={12} /> Mark reviewed</button>}
        </div>
      )}
      <div className="breakdown-boxes">
        {cats.map((c) => (
          <section key={c.id} className="breakdown-box" style={{ '--c': c.color } as React.CSSProperties} aria-label={label(c.label)}>
            <h3>{c.label}</h3>
            <div className="row wrap" style={{ gap: 4 }}>
              {sheet.items[c.id].map((i) => (
                <ItemPill key={i.elementId || i.key} item={i} color={c.color} details={details} onRemove={canEdit && i.manual && project ? () => breakdownEdit(project, () => removeManualItem(project, docId, sc.id, i.elementId || details[i.key]?.id || i.key)) : undefined} />
              ))}
            </div>
          </section>
        ))}
        {!cats.length && <div className="faint">Nothing in this scene yet. Tag words in the script, or add an element below.</div>}
      </div>
      {canEdit && (
        <form className="row breakdown-add" onSubmit={(e) => { e.preventDefault(); add(); }}>
          <select value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Category of the element to add">
            {BREAKDOWN_CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
          <input className="grow" list={`known-${paneId}`} maxLength={MAX_ELEMENT_NAME} placeholder="Add an element not written in the scene…" value={name} onChange={(e) => setName(e.target.value)} aria-label="Element to add to this scene" />
          <datalist id={`known-${paneId}`}>{known.map((n) => <option key={n} value={n} />)}</datalist>
          <button className="btn" type="submit" disabled={!name.trim()}><Plus size={12} /> Add</button>
        </form>
      )}
      <div className="col breakdown-notes">
        <span className="faint" id={`notes-${paneId}`}>Notes for this scene</span>
        {noteText ? (
          <NotesField
            text={noteText}
            fallback={sheet.record?.notes || ''}
            write={(next) => project && setSceneNotes(project, docId, sc.id, next)}
            readOnly={!canEdit}
            label="Notes for this scene"
            placeholder={canEdit ? 'Anything the departments should know: continuity, safety, timing…' : 'No notes.'}
          />
        ) : (
          <textarea rows={3} readOnly value={sheet.record?.notes || ''} aria-label="Notes for this scene" placeholder="No notes." />
        )}
      </div>
    </article>
  );
}

function OrphanView({ data, docId, orphan, onDone }: { data: BreakdownData; docId: string; orphan: OrphanSheet; onDone: () => void }) {
  const { canEdit, project, sheets } = data;
  const [to, setTo] = useState('');
  const r = orphan.record;
  const targets = sheets.filter((s) => !s.scene.omitted && !s.scene.cut);
  const empty = !r.items.length && !r.notes.trim();
  return (
    <article className="breakdown-sheet card" aria-label="Breakdown of a deleted scene">
      <header>
        <div className="num">{r.snapshot?.number || '–'}</div>
        <div className="grow">
          <h2 className="mono">{r.snapshot?.heading || 'Deleted scene'}</h2>
          <div className="faint">No longer in the script</div>
        </div>
      </header>
      <div className="stale-box" role="alert">
        <Trash2 size={14} />
        <div className="grow">
          <strong>This scene was deleted from the script</strong>
          <div>{empty ? 'Everything tagged in it went with its text. Nothing else was kept for it.' : 'What was added to its sheet by hand is kept below. Move it to another scene, or discard it.'}</div>
        </div>
      </div>
      {r.items.length > 0 && (
        <div className="row wrap" style={{ gap: 4 }}>
          {r.items.map((i) => <span key={`${i.category}:${i.name}`} className="pill">{categoryLabel(i.category)}: {i.name}</span>)}
        </div>
      )}
      {r.notes.trim() && <p className="breakdown-orphan-notes">{r.notes}</p>}
      {canEdit && project && (
        <div className="row wrap">
          {!empty && (
            <>
              <select value={to} onChange={(e) => setTo(e.target.value)} aria-label="Move to scene">
                <option value="">Move to scene…</option>
                {targets.map((s) => <option key={s.scene.id} value={s.scene.id}>{sceneLabel(s.scene)}</option>)}
              </select>
              <button className="btn" disabled={!to} onClick={() => { if (breakdownEdit(project, () => moveSceneRecord(project, docId, orphan.sceneId, to))) onDone(); else useStore.getState().toast('Nothing was moved: the notes of both scenes together are too long. Shorten the notes of the scene you are moving to, then move again.', 'error'); }}>Move</button>
            </>
          )}
          <button className="btn danger" onClick={() => { breakdownEdit(project, () => removeSceneRecord(project, docId, orphan.sceneId)); onDone(); }}>{empty ? 'Dismiss' : 'Discard'}</button>
        </div>
      )}
    </article>
  );
}

function ElementsTable({ data, docId, cat }: { data: BreakdownData; docId: string; cat: string }) {
  const { breakdown, details, canEdit, project } = data;
  const map = project?.getMap<ElementRecord>('elements');
  const elements = breakdown.elements.filter((e) => cat === 'all' || e.category === cat);
  // an element without a record yet gets one (a new identity: never one that was deleted)
  const set = (key: string, e: { name: string; category: string; elementId?: string }, patch: Partial<ElementRecord>) => project && breakdownEdit(project, () => patchElement(project, e.elementId || details[key]?.id || createElement(project, e.category, e.name), { name: e.name, category: e.category }, patch));
  return (
    <table className="grid">
      <thead>
        <tr><th>Category</th><th>Element</th><th>Scenes</th><th>Pages</th><th>Status</th><th>Source</th><th>Department</th><th>Notes</th></tr>
      </thead>
      <tbody>
        {elements.map((e) => {
          const c = BREAKDOWN_CATEGORIES.find((x) => x.id === e.category);
          const d = breakdownRecord(details, e) || ({} as ElementRecord);
          const record = !['cast', 'locations'].includes(e.category);
          const edit = canEdit && record;
          return (
            <tr key={e.elementId || e.key}>
              <td><span className="dot" style={{ background: c?.color, marginRight: 6 }} />{categoryLabel(e.category)}</td>
              <td><button className="link" style={{ fontWeight: 600 }} onClick={() => openEntity(e.elementId ? `element:${e.elementId}` : d?.id ? `element:${d.id}` : entityNodeId(e.category, e.name))}>{e.name}</button></td>
              <td>{e.scenes.map((n, i) => <button key={i} className="link" onClick={() => void revealLine(docId, e.sceneIds[i])}>{n}</button>)}</td>
              <td>{eighthsLabel(e.eighths)}</td>
              <td>
                {record && (
                  <select value={d.status || ''} disabled={!edit} onChange={(ev) => set(e.elementId || e.key, e, { status: ev.target.value })} aria-label={`Status of ${e.name}`}>
                    {ELEMENT_STATUSES.map((s) => <option key={s} value={s}>{s || '–'}</option>)}
                  </select>
                )}
              </td>
              <td>{record && <Field value={d.source} disabled={!edit} label={`Source of ${e.name}`} width={120} onSave={(v) => set(e.elementId || e.key, e, { source: v })} />}</td>
              <td>{record && <Field value={d.department} disabled={!edit} label={`Department for ${e.name}`} width={110} onSave={(v) => set(e.elementId || e.key, e, { department: v })} />}</td>
              <td>{record ? <Field value={d.notes} disabled={!edit} label={`Notes for ${e.name}`} width={200} onSave={(v) => set(e.elementId || e.key, e, { notes: v })} /> : <span className="faint">Kept in the {e.category === 'cast' ? 'characters' : 'locations'} database</span>}</td>
            </tr>
          );
        })}
        {!elements.length && <tr><td colSpan={8} className="faint">No elements in this category yet.</td></tr>}
      </tbody>
    </table>
  );
}
