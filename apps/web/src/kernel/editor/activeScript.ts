import type { EditorView } from 'prosemirror-view';
import { readMeta } from '@inkwell/shared/kernel';
import { type ScriptMeta } from '@inkwell/shared/kernel';
import { useStore } from '../../lib/store.js';
import { peek } from '../sync/index.js';

export function scriptConn() {
  const id = useStore.getState().activeDocId;
  return id ? peek(`doc:${id}`) : undefined;
}

export function activeMeta(): ScriptMeta | null {
  const c = scriptConn();
  return c ? readMeta(c.ydoc) : null;
}

export const runEditorCommand = (cmd: (st: EditorView['state'], d?: EditorView['dispatch']) => boolean) => {
  const v = useStore.getState().activeView;
  if (!v) return useStore.getState().toast('Open a script first.');
  cmd(v.state, v.dispatch);
  v.focus();
};

export function canEdit() {
  const state = useStore.getState();
  return ['owner', 'editor'].includes(state.projects.find(project => project.id === state.projectId)?.role || '');
}
