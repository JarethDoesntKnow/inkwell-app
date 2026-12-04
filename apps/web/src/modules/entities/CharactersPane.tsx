import { useEffect, useState } from 'react';
import { MapPin, Plus, Users } from 'lucide-react';
import { characterNames, locationNames, newId } from '@inkwell/shared/kernel';
import { useNamedRecords } from '../../kernel/document/namedRecords.js';
import { scriptConn } from '../../kernel/editor/activeScript.js';
import { useStore } from '../../lib/store.js';
import { projectDb, type CharacterEntry } from '../../kernel/document/projectRecords.js';

export function CharactersPane() {
  const projectId = useStore((s) => s.projectId);
  const activeDocId = useStore((s) => s.activeDocId);
  const db = projectDb(projectId);
  const chars = useNamedRecords<CharacterEntry>(db.ydoc, 'characters');
  const locs = useNamedRecords<{ id: string; name: string }>(db.ydoc, 'locations');
  const [, force] = useState(0);
  useEffect(() => {
    const c = scriptConn();
    if (!c) return;
    return c.onModel(() => force((x) => x + 1));
  }, [activeDocId]);
  const conn = scriptConn();
  const inScript = conn ? characterNames(conn.script) : [];
  const locInScript = conn ? locationNames(conn.script) : [];
  const known = new Set(Object.values(chars).map((c) => c.name.toUpperCase()));
  const knownL = new Set(Object.values(locs).map((c) => c.name.toUpperCase()));
  if (!projectId) return <div className="empty">Open a project to see its characters.</div>;
  const add = (name: string) => db.upsertCharacter({ id: newId('ch'), name });
  return (
    <div>
      <div className="sidebar-head">
        <span className="grow">Characters</span>
        <button className="icon-btn" aria-label="Open database" data-tooltip="Open characters & locations database" onClick={() => useStore.getState().openTab({ kind: 'characters' })}>
          <Users size={14} />
        </button>
      </div>
      <div className="tree">
        {Object.values(chars)
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((c) => (
            <div key={c.id} className="tree-item" onClick={() => useStore.getState().openTab({ kind: 'characters' })}>
              <span className="dot" style={{ background: c.color || 'var(--accent)' }} />
              <span className="name">{c.name}</span>
              <span className="faint" style={{ fontSize: 11 }}>{[c.gender, c.age].filter(Boolean).join(', ')}</span>
            </div>
          ))}
        {inScript.filter((n) => !known.has(n)).length > 0 && <div className="section-title">In script, not in database</div>}
        {inScript
          .filter((n) => !known.has(n))
          .map((n) => (
            <div key={n} className="tree-item">
              <span className="name">{n}</span>
              <button className="icon-btn" aria-label={`Add ${n} to database`} data-tooltip="Add to database" onClick={() => add(n)}>
                <Plus size={13} />
              </button>
            </div>
          ))}
      </div>
      <div className="sidebar-head">
        <span className="grow">Locations</span>
      </div>
      <div className="tree">
        {Object.values(locs).map((l) => (
          <div key={l.id} className="tree-item" onClick={() => useStore.getState().openTab({ kind: 'characters' })}>
            <MapPin size={13} />
            <span className="name">{l.name}</span>
          </div>
        ))}
        {locInScript
          .filter((n) => !knownL.has(n))
          .map((n) => (
            <div key={n} className="tree-item">
              <span className="name faint">{n}</span>
              <button className="icon-btn" aria-label={`Add ${n} to database`} data-tooltip="Add to database" onClick={() => db.upsertLocation({ id: newId('lo'), name: n })}>
                <Plus size={13} />
              </button>
            </div>
          ))}
      </div>
    </div>
  );
}
