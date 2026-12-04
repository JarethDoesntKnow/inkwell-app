import { pmDocToScript, readMeta } from '@inkwell/shared/kernel';
import { shotSelection, shotSources } from '@inkwell/shared/modules/shot-list';
import type { EditorView } from 'prosemirror-view';
import { currentLine, lineAt } from '../../kernel/editor/lines.js';
import { peek } from '../../kernel/sync/index.js';
import { openModal, openView } from '../../core/modules/navigation.js';
import { findLeaf, saveLayout, useStore } from '../../lib/store.js';

export function selectedLines(view: EditorView) {
  const { doc, selection } = view.state;
  if (selection.empty) {
    const id: unknown = currentLine(view.state)?.node.attrs.id;
    return typeof id === 'string' ? [id] : [];
  }
  const ids: string[] = [];
  doc.nodesBetween(selection.from, selection.to, (node, pos) => {
    if (node.type.name !== 'line') return true;
    if (selection.from < pos + node.nodeSize - 1 && selection.to > pos + 1 && typeof node.attrs.id === 'string') ids.push(node.attrs.id);
    return false;
  });
  return ids;
}

export function openShots(docId = useStore.getState().activeDocId, shotId?: string) {
  if (!docId) return;
  const state = useStore.getState();
  const layout = structuredClone(state.layout);
  const tab = findLeaf(layout, state.activeLeaf)?.tabs.find(tab => tab.kind === 'shot-list.view' && tab.docId === docId);
  if (!tab) return openView({ kind: 'shot-list.view', payload: { docId, shotId } });
  if (shotId) {
    tab.payload = { ...tab.payload as object, docId, shotId };
    useStore.setState({ layout });
    saveLayout(state.projectId, layout);
  }
  state.activateTab(state.activeLeaf, tab.id);
}

function currentLineAt(view: EditorView, position: number): string | null {
  const id: unknown = lineAt(view.state.doc, position)?.node.attrs.id;
  return typeof id === 'string' ? id : null;
}

export function requestShot(docId: string | null, view: EditorView | null, shotId?: string) {
  if (!docId || !view) return useStore.getState().toast('Open a script and select the lines for this shot.', 'info');
  const conn = peek('doc:' + docId);
  if (!conn || conn.readOnly) return;
  const user = useStore.getState().me?.id;
  try {
    const source = shotSources(pmDocToScript(view.state.doc, readMeta(conn.ydoc)));
    const { sceneId, lineIds } = shotSelection(source, selectedLines(view), id => !!source.lines.get(id)?.lockedBy && source.lines.get(id)?.lockedBy !== user);
    const { from, to, empty } = view.state.selection;
    const preview: string[] = [];
    if (!empty) view.state.doc.nodesBetween(from, to, (node, pos) => {
      if (!node.isText || node.marks.some(mark => mark.type.name === 'del')) return true;
      const owner = currentLineAt(view, pos);
      if (!owner || !lineIds.includes(owner)) return false;
      const text = node.text?.slice(Math.max(0, from - pos), Math.min(node.nodeSize, to - pos));
      if (text) preview.push(text);
      return false;
    });
    if (!empty && !preview.some(text => text.trim())) throw new Error('Select printable text in an active scene.');
    openModal({ kind: 'shot-list.anchor', payload: { docId, sceneId, lineIds, shotId, preview: preview.join(' ').slice(0, 20_000) } });
  } catch (error) {
    useStore.getState().toast((error as Error).message, 'error');
  }
}

export function createFromSelection() {
  const state = useStore.getState();
  return requestShot(state.activeDocId, state.activeView);
}

export function openCurrentList() { openShots(); }
