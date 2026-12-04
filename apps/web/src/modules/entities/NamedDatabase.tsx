import { useProjectDocuments } from '../../lib/projectDocuments.js';
import { useMemo } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { characterNames, locationNames, newId } from '@inkwell/shared/kernel';
import { type DatabaseSectionContext } from '../../core/modules/api.js';
import { useNamedRecords } from '../../kernel/document/namedRecords.js';
import { canonicalName } from './catalog.js';
import { RecordInput } from '../../lib/RecordInput.js';
import type { CharacterEntry, LocationEntry } from '../../kernel/document/projectRecords.js';

function useNamedTable<T extends { id: string; name: string }>(conn: DatabaseSectionContext['conn'], kind: 'character' | 'location', canEdit: boolean) {
  const mapName = kind === 'character' ? 'characters' : 'locations';
  const map = conn.ydoc.getMap<T>(mapName);
  const records = useNamedRecords<T>(conn.ydoc, mapName);
  const documents = useProjectDocuments();
  const detected = useMemo(() => {
    const names = kind === 'character' ? characterNames : locationNames;
    const known = new Set(Object.values(records).map(r => r.name.toUpperCase()));
    return [...new Set(documents.flatMap(d => d.ready && d.script ? names(d.script) : []))].filter(n => !known.has(n));
  }, [documents, kind, records]);
  const update = (record: T, patch: Partial<T>) => map.set(record.id, { ...map.get(record.id)!, ...patch });
  const remove = (id: string, name: string) => conn.ydoc.transact(() => {
    conn.ydoc.getMap('detectionIgnored').set(`${kind}:${canonicalName(name)}`, true);
    map.delete(id);
  });
  const input = (value: string | undefined, onSave: (v: string) => void, label: string, width = 140) =>
    <RecordInput value={value} onSave={onSave} disabled={!canEdit} label={label} width={width} />;
  return { map, records, detected, update, remove, input };
}

export function CharacterDatabase({ conn, canEdit, query }: DatabaseSectionContext) {
  const { map, records, detected, update, remove, input } = useNamedTable<CharacterEntry>(conn, 'character', canEdit);
  return (
    <>
      <table className="grid">
        <thead><tr><th>Color</th><th>Name</th><th>Actor</th><th>Gender</th><th>Age</th><th>Description</th><th>Notes</th><th><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>
          {Object.values(records).filter(c => !query || [c.name, c.actor, c.description].some(v => v?.toLowerCase().includes(query.toLowerCase()))).sort((a, b) => a.name.localeCompare(b.name)).map((c) => (
            <tr key={c.id}>
              <td><input type="color" value={c.color || '#8b7cf6'} disabled={!canEdit} onChange={(e) => update(c, { color: e.target.value })} aria-label={`${c.name} color`} /></td>
              <td>{input(c.name, (v) => update(c, { name: v.toUpperCase() }), 'Name')}</td>
              <td>{input(c.actor, (v) => update(c, { actor: v }), `${c.name} actor`, 180)}</td>
              <td>
                <select value={c.gender || ''} disabled={!canEdit} onChange={(e) => update(c, { gender: e.target.value })} aria-label={`${c.name} gender`}>
                  <option value="">–</option>
                  <option value="female">Female</option>
                  <option value="male">Male</option>
                  <option value="non-binary">Non-binary</option>
                  <option value="other">Other</option>
                </select>
              </td>
              <td>{input(c.age, (v) => update(c, { age: v }), 'Age', 70)}</td>
              <td>{input(c.description, (v) => update(c, { description: v }), 'Description', 220)}</td>
              <td>{input(c.notes, (v) => update(c, { notes: v }), 'Notes', 220)}</td>
              <td>{canEdit && <button className="icon-btn" aria-label={`Delete ${c.name}`} onClick={() => remove(c.id, c.name)}><Trash2 size={13} /></button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {detected.length > 0 && (
        <div className="card" style={{ marginTop: 16 }}>
          <strong>Found in scripts</strong>
          <div className="row wrap" style={{ marginTop: 8 }}>
            {detected.map((n) => (
              <button key={n} className="chip" disabled={!canEdit} onClick={() => { const id = newId('ch'); map.set(id, { id, name: n }); }}><Plus size={10} /> {n}</button>
            ))}
            {canEdit && <button className="btn small" onClick={() => conn.ydoc.transact(() => detected.forEach((n) => { const id = newId('ch'); map.set(id, { id, name: n }); }))}>Add all</button>}
          </div>
        </div>
      )}
    </>
  );
}

export function LocationDatabase({ conn, canEdit, query }: DatabaseSectionContext) {
  const { map, records, detected, update, remove, input } = useNamedTable<LocationEntry>(conn, 'location', canEdit);
  return (
    <>
      <table className="grid">
        <thead><tr><th>Name</th><th>Address</th><th>Description</th><th>Notes</th><th><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>
          {Object.values(records).filter(l => !query || [l.name, l.description].some(v => v?.toLowerCase().includes(query.toLowerCase()))).sort((a, b) => a.name.localeCompare(b.name)).map((l) => (
            <tr key={l.id}>
              <td>{input(l.name, (v) => update(l, { name: v.toUpperCase() }), 'Name', 200)}</td>
              <td>{input(l.address, (v) => update(l, { address: v }), 'Address', 180)}</td>
              <td>{input(l.description, (v) => update(l, { description: v }), 'Description', 220)}</td>
              <td>{input(l.notes, (v) => update(l, { notes: v }), 'Notes', 220)}</td>
              <td>{canEdit && <button className="icon-btn" aria-label={`Delete ${l.name}`} onClick={() => remove(l.id, l.name)}><Trash2 size={13} /></button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {detected.length > 0 && (
        <div className="card" style={{ marginTop: 16 }}>
          <strong>Found in scripts</strong>
          <div className="row wrap" style={{ marginTop: 8 }}>
            {detected.map((n) => (
              <button key={n} className="chip" disabled={!canEdit} onClick={() => { const id = newId('lo'); map.set(id, { id, name: n }); }}><Plus size={10} /> {n}</button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
