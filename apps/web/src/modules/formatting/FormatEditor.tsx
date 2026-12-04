import { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { LANGS, TEMPLATE_LIST, resolveFormat, type ElementFormat } from '@inkwell/shared/modules/formatting';
import { readMeta, writeMeta } from '@inkwell/shared/kernel';
import { type ScriptMeta } from '@inkwell/shared/kernel';
import { useStore } from '../../lib/store.js';
import { acquire, release } from '../../kernel/sync/connections.js';
import { focusAfterRowRemoval } from '../../kernel/ui/focusAfterRowRemoval.js';
import { ModalFrame } from '../../kernel/ui/ModalFrame.js';

export function FormatModal({ docId, onClose }: { docId: string; onClose: () => void }) {
  const conn = useMemo(() => acquire(`doc:${docId}`), [docId]);
  useEffect(() => () => release(`doc:${docId}`), [docId]);
  const [meta, setMeta] = useState<ScriptMeta>(() => readMeta(conn.ydoc));
  useEffect(() => {
    const m = conn.ydoc.getMap('meta');
    const f = () => setMeta(readMeta(conn.ydoc));
    m.observe(f);
    return () => m.unobserve(f);
  }, [conn]);
  const project = useStore((s) => s.projects.find((p) => p.id === s.projectId));
  const canEdit = project?.role === 'owner' || project?.role === 'editor';
  const fmt = resolveFormat(meta);
  const put = (p: Partial<ScriptMeta>) => canEdit && writeMeta(conn.ydoc, p);
  const setEl = (id: string, patch: Partial<ElementFormat>) => {
    const custom = meta.customTypes?.find((c) => c.id === id);
    if (custom) put({ customTypes: meta.customTypes!.map((c) => (c.id === id ? { ...c, ...patch } : c)) });
    else put({ formatOverrides: { ...(meta.formatOverrides || {}), [id]: { ...(meta.formatOverrides?.[id] || {}), ...patch } } });
  };
  const addButton = useRef<HTMLButtonElement>(null);
  const [newName, setNewName] = useState('');
  const addType = () => {
    if (!newName.trim()) return;
    const id = newName.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-');
    if (fmt.elements[id]) return useStore.getState().toast('That element type already exists.', 'error');
    put({ customTypes: [...(meta.customTypes || []), { id, label: newName.trim(), marginLeft: 1.5, width: 6, spaceBefore: 1, next: 'action', tab: 'action', shiftTab: 'action', custom: true }] });
    setNewName('');
  };
  const num = (v: number, on: (n: number) => void, step = 0.1, label = '') => <input type="number" step={step} value={Math.round(v * 100) / 100} onChange={(e) => on(Number(e.target.value))} disabled={!canEdit} style={{ width: 66 }} aria-label={label} />;
  return (
    <ModalFrame title="Document format" onClose={onClose} className="xwide">
      <div className="modal-body">
        <div className="row wrap">
          <label className="field">
            <span>Template</span>
            <select value={meta.template} disabled={!canEdit} onChange={(e) => put({ template: e.target.value })}>
              {TEMPLATE_LIST.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Document language</span>
            <select value={(meta.lang || 'en').slice(0, 2)} disabled={!canEdit} onChange={(e) => put({ lang: e.target.value })}>
              {Object.entries(LANGS).map(([k, v]) => <option key={k} value={k}>{v.name}</option>)}
            </select>
          </label>
          {meta.template === 'multicolumn' && (
            <label className="field">
              <span>Columns</span>
              <select value={meta.columnCount || 2} disabled={!canEdit} onChange={(e) => put({ columnCount: Number(e.target.value) })}>
                {[2, 3, 4].map((n) => <option key={n}>{n}</option>)}
              </select>
            </label>
          )}
          <label className="check" style={{ marginTop: 18 }}>
            <input type="checkbox" className="toggle" checked={meta.sceneNumbers?.show !== false} disabled={!canEdit} onChange={(e) => put({ sceneNumbers: { locked: false, ...(meta.sceneNumbers || {}), show: e.target.checked } })} /> Scene numbers
          </label>
          <span className="grow" />
          {canEdit && (meta.formatOverrides && Object.keys(meta.formatOverrides).length > 0) && (
            <button className="btn small" onClick={() => put({ formatOverrides: {} })}>Reset to template</button>
          )}
        </div>
        <p className="faint" style={{ margin: 0, fontSize: 12 }}>The language sets spellcheck, autocomplete (INT./EXT., times of day) and printed words like (CONT'D) and (MORE). Margins are in inches from the left edge of the page; text is 12pt Courier Prime (10 characters per inch).</p>
        <div style={{ overflow: 'auto' }}>
          <table className="grid">
            <thead>
              <tr>
                <th>Element</th><th>Left</th><th>Width</th><th>Space before</th><th>Spacing</th><th>Align</th><th>CAPS</th><th>B</th><th>I</th><th>U</th><th>Prints</th><th>New page</th><th>Enter →</th><th />
              </tr>
            </thead>
            <tbody>
              {fmt.order.filter((t) => t !== 'pagebreak').map((t) => {
                const e = fmt.elements[t];
                return (
                  <tr key={t}>
                    <td>
                      {e.custom ? <input value={e.label} disabled={!canEdit} onChange={(ev) => setEl(t, { label: ev.target.value })} style={{ width: 120 }} aria-label="Element name" /> : e.label}
                    </td>
                    <td>{num(e.marginLeft, (n) => setEl(t, { marginLeft: n }), 0.1, `${e.label} left margin`)}</td>
                    <td>{num(e.width, (n) => setEl(t, { width: n }), 0.1, `${e.label} width`)}</td>
                    <td>{num(e.spaceBefore, (n) => setEl(t, { spaceBefore: Math.max(0, Math.round(n)) }), 1, `${e.label} space before`)}</td>
                    <td>
                      <select value={e.lineSpacing || 1} disabled={!canEdit} onChange={(ev) => setEl(t, { lineSpacing: Number(ev.target.value) })} aria-label={`${e.label} line spacing`}>
                        <option value={1}>Single</option>
                        <option value={2}>Double</option>
                      </select>
                    </td>
                    <td>
                      <select value={e.align || 'left'} disabled={!canEdit} onChange={(ev) => setEl(t, { align: ev.target.value as 'left' })} aria-label={`${e.label} alignment`}>
                        <option value="left">Left</option>
                        <option value="center">Center</option>
                        <option value="right">Right</option>
                      </select>
                    </td>
                    {(['uppercase', 'bold', 'italic', 'underline'] as const).map((k) => (
                      <td key={k}><input type="checkbox" checked={!!e[k]} disabled={!canEdit} onChange={(ev) => setEl(t, { [k]: ev.target.checked })} aria-label={`${e.label} ${k}`} /></td>
                    ))}
                    <td><input type="checkbox" checked={e.print !== false} disabled={!canEdit} onChange={(ev) => setEl(t, { print: ev.target.checked })} aria-label={`${e.label} prints`} /></td>
                    <td><input type="checkbox" checked={!!e.pageBreakBefore} disabled={!canEdit} onChange={(ev) => setEl(t, { pageBreakBefore: ev.target.checked })} aria-label={`${e.label} starts new page`} /></td>
                    <td>
                      <select value={e.next || 'action'} disabled={!canEdit} onChange={(ev) => setEl(t, { next: ev.target.value })} aria-label={`${e.label} next element`}>
                        {fmt.order.filter((x) => x !== 'pagebreak').map((x) => <option key={x} value={x}>{fmt.elements[x].label}</option>)}
                      </select>
                    </td>
                    <td>
                      {e.custom && canEdit && (
                        <button className="icon-btn" aria-label={`Delete ${e.label}`} data-delete-type onClick={event => {
                          focusAfterRowRemoval(event.currentTarget, 'tr', '[data-delete-type]', addButton.current);
                          put({ customTypes: meta.customTypes!.filter((c) => c.id !== t) });
                        }}>
                          <Trash2 size={13} />
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {canEdit && (
          <div className="row">
            <input placeholder="New line type (e.g. SFX, Supertitle, Text message)" value={newName} onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addType()} className="grow" aria-label="New custom line type" />
            <button ref={addButton} className="btn" onClick={addType}><Plus size={13} /> Add custom line type</button>
          </div>
        )}
      </div>
    </ModalFrame>
  );
}
