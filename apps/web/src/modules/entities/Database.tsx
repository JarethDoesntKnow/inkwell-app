import { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { newId } from '@inkwell/shared/kernel';
import { useModules } from '../../core/modules/context.js';
import { useNamedRecords } from '../../kernel/document/namedRecords.js';
import { DatabaseSectionHost } from '../../core/modules/hosts.js';
import { useStore } from '../../lib/store.js';
import { useDoc } from '../../kernel/sync/useDoc.js';
import { useYJson } from '../../lib/hooks.js';

export function DatabaseView() {
  const projectId = useStore(s => s.projectId);
  const role = useStore(s => s.projects.find(p => p.id === s.projectId)?.role);
  const conn = useDoc(projectId ? `project:${projectId}` : null);
  const { databaseTabs } = useModules();
  const tabs = databaseTabs.list();
  const [selection, setSelection] = useState(tabs[0]?.id);
  const [visited, setVisited] = useState<string[]>([]);
  const tab = databaseTabs.get(selection) ?? tabs[0];
  const characters = useNamedRecords(conn?.ydoc, 'characters');
  const locations = useNamedRecords(conn?.ydoc, 'locations');
  const counts = { characters: Object.keys(characters).length, locations: Object.keys(locations).length };
  const canEdit = (role === 'owner' || role === 'editor') && !conn?.readOnly;
  const settings = useYJson<{ autoAddScriptEntries?: boolean }>(conn?.ydoc.getMap('settings'), {});
  const target = useStore(s => s.databaseFocus);
  const [query, setQuery] = useState('');
  useEffect(() => {
    const focused = tabs.find(candidate => candidate.recordKind === target?.kind && candidate.recordKind);
    if (target && focused) { setSelection(focused.id); setQuery(target.name); }
  }, [target, databaseTabs]);
  if (!conn || !tab) return <div className="empty">Open a project.</div>;
  const kind = tab.recordKind;
  return (
    <div className="panel">
      <div className="view-header">
        {tabs.map(spec => (
          <button key={spec.id} className={`chip ${tab.id === spec.id ? 'on' : ''}`} onClick={() => {
            setSelection(spec.id);
            if (spec.keepMounted) setVisited(list => list.includes(spec.id) ? list : [...list, spec.id]);
          }}>
            {spec.icon} {spec.label}{spec.recordKind && ` (${counts[spec.recordKind === 'character' ? 'characters' : 'locations']})`}
          </button>
        ))}
        <span className="grow" />
        {canEdit && kind && <button className="btn small" onClick={() => {
          const id = newId(kind === 'character' ? 'ch' : 'lo');
          conn.ydoc.getMap(`${kind}s`).set(id, { id, name: `NEW ${kind.toUpperCase()}` });
        }}><Plus size={12} /> {kind === 'character' ? 'Character' : 'Location'}</button>}
      </div>
      <div className="database-tools">
        <label className="check"><input type="checkbox" checked={settings.autoAddScriptEntries !== false} disabled={!canEdit} onChange={e => conn.ydoc.getMap('settings').set('autoAddScriptEntries', e.target.checked)} /> Automatically add characters and locations from scripts</label>
        {tab.search && <input type="search" aria-label="Search records" placeholder="Search records…" value={query} onChange={e => setQuery(e.target.value)} />}
      </div>
      <div className="view-body" style={{ padding: 16 }}>
        {tabs.filter(spec => spec.id === tab.id || visited.includes(spec.id)).map(spec =>
          <DatabaseSectionHost key={spec.id} spec={spec} conn={conn} canEdit={canEdit} active={tab.id === spec.id} query={query} />
        )}
      </div>
    </div>
  );
}
