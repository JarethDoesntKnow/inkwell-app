import type { EditorView } from 'prosemirror-view';
import { type ScriptMeta, pmDocToScript, screenplaySchema as schema } from '@inkwell/shared/kernel';
import { writeMeta } from '@inkwell/shared/kernel';
import { lockPagesAnchors, paginate } from '@inkwell/shared/modules/pagination';
import { activeMeta, scriptConn } from '../../kernel/editor/activeScript.js';
import { useStore } from '../../lib/store.js';

const s = () => useStore.getState();
const view = (): EditorView | null => s().activeView;
const project = () => s().projects.find((p) => p.id === s().projectId);
const revAdmin = () => !!project()?.revisionAdmin || project()?.role === 'owner';
function setMeta(p: Partial<ScriptMeta>) {
  const c = scriptConn();
  if (c) writeMeta(c.ydoc, p);
}

export function lockScenes(lock: boolean) {
  const v = view();
  if (!v) return;
  if (!revAdmin()) return s().toast('Only revision admins can lock scene numbers.', 'error');
  const meta = activeMeta()!;
  const layout = paginate(pmDocToScript(v.state.doc, meta));
  const tr = v.state.tr;
  v.state.doc.forEach((n, pos) => {
    if (n.type === schema.nodes.line && n.attrs.type === 'scene') tr.setNodeMarkup(pos, undefined, { ...n.attrs, sceneNumber: lock ? layout.sceneNumbers.get(n.attrs.id) || null : null });
  });
  tr.setMeta('allowLocked', true);
  v.dispatch(tr);
  setMeta({ sceneNumbers: { show: true, ...(meta.sceneNumbers || {}), locked: lock } });
  s().toast(lock ? 'Scene numbers locked. New scenes get A-numbers (e.g. 12A).' : 'Scene numbers unlocked and renumbered.', 'success');
}
export function lockPages(lock: boolean) {
  const v = view();
  if (!v) return;
  if (!revAdmin()) return s().toast('Only revision admins can lock pages.', 'error');
  const meta = activeMeta()!;
  const layout = paginate(pmDocToScript(v.state.doc, meta), { ignoreLockedPages: true });
  setMeta({ lockedPages: lock ? { locked: true, anchors: lockPagesAnchors(layout) } : { locked: false, anchors: [] } });
  s().toast(lock ? `Locked ${layout.pages.length} pages. Overflow now creates A-pages.` : 'Pages unlocked.', 'success');
}
