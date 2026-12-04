import * as Y from 'yjs';
import { FRAGMENT } from '@inkwell/shared/kernel';
import { ySyncPluginKey, yUndoPlugin, yUndoPluginKey, defaultDeleteFilter, defaultProtectedNodes } from 'y-prosemirror';

const histories = new WeakMap<Y.Doc, Y.UndoManager>();
/** One local history per document, shared by script, cards, and outline views. */
export function scriptHistory(doc: Y.Doc) {
  let history = histories.get(doc);
  if (!history) {
    history = new Y.UndoManager(doc.getXmlFragment(FRAGMENT), {
      trackedOrigins: new Set([ySyncPluginKey, 'cards']),
      deleteFilter: (item) => defaultDeleteFilter(item, defaultProtectedNodes),
      captureTransaction: (tr) => tr.meta.get('addToHistory') !== false,
    });
    histories.set(doc, history);
    doc.on('destroy', () => {
      history!.destroy();
      histories.delete(doc);
    });
  }
  return history;
}

/** Keep selection restoration from y-prosemirror without destroying the document's history when a pane closes. */
export function scriptHistoryPlugin(doc: Y.Doc) {
  const history = scriptHistory(doc);
  const plugin = yUndoPlugin({ undoManager: history });
  plugin.spec.view = (view) => {
    const sync = ySyncPluginKey.getState(view.state);
    const added = ({ stackItem }: { stackItem: Y.UndoManager['undoStack'][number] }) => {
      if (sync?.binding) stackItem.meta.set(sync.binding, yUndoPluginKey.getState(view.state)?.prevSel);
    };
    const popped = ({ stackItem }: { stackItem: Y.UndoManager['undoStack'][number] }) => {
      if (sync?.binding) sync.binding.beforeTransactionSelection = stackItem.meta.get(sync.binding) || sync.binding.beforeTransactionSelection;
    };
    history.on('stack-item-added', added);
    history.on('stack-item-popped', popped);
    return {
      destroy: () => {
        history.off('stack-item-added', added);
        history.off('stack-item-popped', popped);
      },
    };
  };
  return plugin;
}

export function cardTransaction(doc: Y.Doc, change: () => void) {
  const history = scriptHistory(doc);
  history.stopCapturing();
  try {
    doc.transact(change, 'cards');
  } finally {
    history.stopCapturing();
  }
}
