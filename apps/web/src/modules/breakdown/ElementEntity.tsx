import { useProjectGraph } from '../../core/graph/service.js';
import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { MAX_ELEMENT_NAME, categoryLabel, createElement, patchElement, removeElement, type ElementRecord } from '@inkwell/shared/modules/breakdown';
import { type EntityContext } from '../../core/modules/api.js';
import { useStore } from '../../lib/store.js';
import { useDoc } from '../../kernel/sync/useDoc.js';
import { peek } from '../../kernel/sync/connections.js';
import { usePaneLabel } from '../../lib/pane.js';
import { useElementIndex, renameElement, useCanEditProject } from './data.js';
import { elementGraphKind } from './graphKinds.js';
import { ELEMENT_STATUSES } from './statuses.js';
import { Field } from './Field.js';
import { breakdownEdit } from './history.js';

export default function ElementEntity({ node, links, showGraph }: EntityContext) {
  const label = usePaneLabel();
  const projectId = useStore((s) => s.projectId);
  const { neighbors } = useProjectGraph();
  const conn = useDoc(projectId ? `project:${projectId}` : null);
  const elements = useElementIndex(conn?.ydoc);
  const canEdit = useCanEditProject(conn);
  const documents = useStore((s) => s.projects.find((p) => p.id === s.projectId)?.documents);
  const [renameError, setRenameError] = useState<string | null>(null);
  const key = node.recordId!;
  // by identity only: a deleted identity is never matched by name (whatever element took its name since)
  const record = key && elements ? elements.byId(key) : undefined;
  const removed = !!key && !record && !!elements?.removed(key);
  const editable = canEdit && !removed;
  const used = (neighbors.get(node.id)?.size || 0) > 0;
  // an element without a record yet gets one (a new identity: never one that was deleted); a removed one is never written
  const set = (patch: Partial<ElementRecord>) => !removed && conn && breakdownEdit(conn.ydoc, () => patchElement(conn.ydoc, record?.id || createElement(conn.ydoc, node.category || 'other', node.label), { name: node.label, category: node.category || 'other' }, patch));
  const rename = (name: string) => {
    if (!conn) return;
    const scripts = (documents || []).filter((d) => d.kind === 'script').flatMap((d) => peek(`doc:${d.id}`)?.ydoc || []);
    const err = renameElement(conn.ydoc, scripts, key, name);
    setRenameError(err);
  };
  return (
    <div className="panel entity-page">
      <div className="view-body">
        <div className="entity-inner">
          {renameError && <p role="alert">{renameError}</p>}
          <header>
            <span className="dot big" style={{ background: elementGraphKind.linkColor?.(node) || elementGraphKind.color }} />
            <div className="grow">
              {editable ? <EntityName value={node.label} onSave={rename} /> : <h1>{node.label}</h1>}
              <div className="faint">
                {categoryLabel(node.category || 'other')}
              </div>
            </div>
            {showGraph}
          </header>
          {removed && (
            <p className="muted entity-removed" role="status">This element was removed. Its tags in scripts stay detached; tag the words again to link them to an element.</p>
          )}
            <section className="entity-fields" aria-label={label('Element record')}>
              <label>
                <span>Status</span>
                <select value={record?.status || ''} disabled={!editable} onChange={(e) => set({ status: e.target.value })} aria-label="Status">
                  {ELEMENT_STATUSES.map((s) => <option key={s} value={s}>{s || '–'}</option>)}
                </select>
              </label>
              <label><span>Source</span><Field value={record?.source} disabled={!editable} label="Source" onSave={(v) => set({ source: v })} /></label>
              <label><span>Department</span><Field value={record?.department} disabled={!editable} label="Department" onSave={(v) => set({ department: v })} /></label>
              <label className="wide"><span>Notes</span><Field value={record?.notes} disabled={!editable} label="Notes" onSave={(v) => set({ notes: v })} /></label>
              {canEdit && record && !used && (
                <button className="btn small danger" onClick={() => { if (conn) breakdownEdit(conn.ydoc, () => removeElement(conn.ydoc, key)); }}>
                  <Trash2 size={12} /> Delete this element (it is not used in any scene)
                </button>
              )}
            </section>
          {links}
        </div>
      </div>
    </div>
  );
}

function EntityName({ value, onSave }: { value: string; onSave: (v: string) => void }) {
  return (
    <div className="entity-name">
      <Field value={value} label="Element name" maxLength={MAX_ELEMENT_NAME} onSave={(v) => (v.trim() ? onSave(v) : undefined)} />
    </div>
  );
}
