import type { EditorView } from 'prosemirror-view';
import { writeMeta } from '@inkwell/shared/kernel';
import { type ScriptMeta } from '@inkwell/shared/kernel';
import type { Command } from '../../core/modules/api.js';
import { api } from '../../lib/api.js';
import { useStore } from '../../lib/store.js';
import { activeMeta, scriptConn } from '../../kernel/editor/activeScript.js';
import { currentLine } from '../../kernel/editor/lines.js';
import { toggleLock, omitScene, omitSceneTracked, unomitScene, unomitSceneTracked } from './public.js';
import { lockPages, lockScenes } from './actions.js';

const s = useStore.getState;
const view = (): EditorView | null => s().activeView;
const docId = () => s().activeDocId;
const project = () => s().projects.find(p => p.id === s().projectId);
const canEdit = () => ['owner', 'editor'].includes(project()?.role || '');
const run = (cmd: (st: EditorView['state'], dispatch?: EditorView['dispatch']) => boolean) => {
  const v = view();
  if (!v) return s().toast('Open a script first.');
  cmd(v.state, v.dispatch);
  v.focus();
};

function setMeta(p: Partial<ScriptMeta>) {
  const c = scriptConn();
  if (c) writeMeta(c.ydoc, p);
}

function mayReleaseLock(holder: string) {
  return (project()?.role === 'owner' || !!s().me?.isAdmin) && !s().members.some(m => m.id === holder);
}

function toggleLineLock() {
  if (canEdit()) return run(toggleLock(s().me?.id || '', false, mayReleaseLock));
  const line = view() && currentLine(view()!.state);
  if (!line || !docId()) return;
  void api(`docs/${docId()}/release-orphan-lock`, { body: { lineId: line.node.attrs.id } }).catch(e => s().toast((e as Error).message, 'error'));
}

export const commands: Command[] = [
    { id: 'edit:lock-line', name: 'Lock / unlock line', category: 'Edit', hotkey: 'Mod-Alt-l', when: () => canEdit() || !!s().me?.isAdmin, run: toggleLineLock },
    { id: 'edit:lock-scene', name: 'Lock / unlock scene', category: 'Edit', when: canEdit, run: () => run(toggleLock(s().me?.id || '', true, mayReleaseLock)) },
    { id: 'edit:omit-scene', name: 'Omit scene (leave OMITTED placeholder)', category: 'Production', run: () => {
      // in a revision the omission is tracked (Reject brings the scene back)
      const draft = activeMeta()?.revisions?.current;
      return run(draft ? omitSceneTracked(draft) : omitScene);
    } },
    { id: 'edit:unomit-scene', name: 'Restore omitted scene heading', category: 'Production', run: () => {
      const draft = activeMeta()?.revisions?.current;
      return run(draft ? unomitSceneTracked(draft) : unomitScene);
    } },
    { id: 'rev:lock-scenes', name: 'Lock scene numbers', category: 'Production', run: () => lockScenes(true) },
    { id: 'rev:unlock-scenes', name: 'Unlock scene numbers (renumber)', category: 'Production', run: () => lockScenes(false) },
    { id: 'rev:lock-pages', name: 'Lock pages', category: 'Production', run: () => lockPages(true) },
    { id: 'rev:unlock-pages', name: 'Unlock pages', category: 'Production', run: () => lockPages(false) },
    { id: 'rev:scene-numbers', name: 'Show / hide scene numbers', category: 'Production', run: () => { const m = activeMeta(); if (m) setMeta({ sceneNumbers: { locked: false, ...(m.sceneNumbers || {}), show: !(m.sceneNumbers?.show !== false) } }); } },
 ];
