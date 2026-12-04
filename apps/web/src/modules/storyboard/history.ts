import * as Y from 'yjs';
import { storyboardMaps } from '@inkwell/shared/modules/storyboard';
import { peek } from '../../kernel/sync/index.js';
import type { ViewContext } from '../../core/modules/api.js';

const histories = new WeakMap<Y.Doc, Map<string, Y.UndoManager>>();
export function history(doc: Y.Doc, docId: string) {
  let byDoc = histories.get(doc);
  if (!byDoc) {
    byDoc = new Map();
    histories.set(doc, byDoc);
    doc.once('destroy', () => {
      for (const manager of byDoc!.values()) manager.destroy();
      byDoc!.clear();
    });
  }
  let manager = byDoc.get(docId);
  if (!manager) {
    manager = new Y.UndoManager(storyboardMaps.map(name => doc.getMap(name)), { trackedOrigins: new Set(), captureTimeout: 0 });
    byDoc.set(docId, manager);
  }
  return manager;
}

export { textHistory } from '../../kernel/editor/textHistory.js';

export function edit(doc: Y.Doc, docId: string, run: (origin: symbol) => void, texts: Y.Text[] = []) {
  const manager = history(doc, docId), origin = Symbol('storyboard edit');
  if (texts.length) manager.addToScope(texts);
  manager.addTrackedOrigin(origin);
  manager.stopCapturing();
  try { doc.transact(() => run(origin), origin); }
  finally { manager.removeTrackedOrigin(origin); manager.stopCapturing(); }
}

export function target(ctx: ViewContext<unknown>) {
  const conn = ctx.projectId && peek('project:' + ctx.projectId);
  const docId = (ctx.payload as { docId?: string } | undefined)?.docId;
  if (!ctx.canEdit || !conn || conn.readOnly || !docId) return null;
  const manager = history(conn.ydoc, docId);
  return {
    canUndo: () => manager.canUndo(),
    canRedo: () => manager.canRedo(),
    undo: () => { if (!conn.readOnly) manager.undo(); },
    redo: () => { if (!conn.readOnly) manager.redo(); },
  };
}
