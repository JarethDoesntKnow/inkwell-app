import { Lock, Unlock } from 'lucide-react';
import { peek } from '../../kernel/sync/connections.js';
import { useMeta } from '../../lib/hooks.js';
import { useStore } from '../../lib/store.js';
import { lockPages, lockScenes } from './actions.js';

export default function ProductionLocks({ docId }: { docId: string }) {
  const [meta] = useMeta(peek(`doc:${docId}`)?.ydoc);
  const project = useStore(s => s.projects.find(p => p.id === s.projectId));
  const admin = !!project?.revisionAdmin || project?.role === 'owner';
  if (!meta) return null;
  return (
      <div>
        <div className="section-title" style={{ padding: '0 0 6px' }}>Production locks</div>
        <div className="row">
          <span className="grow">{meta.sceneNumbers?.locked ? 'Scene numbers locked' : 'Scene numbers unlocked'}</span>
          {admin && <button className="btn small" onClick={() => lockScenes(!meta.sceneNumbers?.locked)}>{meta.sceneNumbers?.locked ? <><Unlock size={12} /> Unlock</> : <><Lock size={12} /> Lock</>}</button>}
        </div>
        <div className="row" style={{ marginTop: 6 }}>
          <span className="grow">{meta.lockedPages?.locked ? `Pages locked (${meta.lockedPages.anchors.length + 1})` : 'Pages unlocked'}</span>
          {admin && <button className="btn small" onClick={() => lockPages(!meta.lockedPages?.locked)}>{meta.lockedPages?.locked ? <><Unlock size={12} /> Unlock</> : <><Lock size={12} /> Lock</>}</button>}
        </div>
      </div>
  );
}
