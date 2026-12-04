import * as Y from 'yjs';
import { callSheetMaps } from '@inkwell/shared/modules/call-sheets';
import { peek } from '../../kernel/sync/index.js';
import type { ViewContext } from '../../core/modules/api.js';
import { mayEdit } from './model.js';
import type { SheetPayload } from './navigation.js';

const documents = new WeakMap<Y.Doc, Map<string, Y.UndoManager>>();
export function history(doc: Y.Doc, id: string) {
  let managers = documents.get(doc);
  if (!managers) {
    const scoped = new Map<string, Y.UndoManager>();
    documents.set(doc, scoped);
    doc.once('destroy', () => { for (const manager of scoped.values()) manager.destroy(); });
    managers = scoped;
  }
  let manager = managers.get(id);
  if (!manager) {
    manager = new Y.UndoManager(callSheetMaps.map(name => doc.getMap(name)), { trackedOrigins: new Set(), captureTimeout: 0 });
    managers.set(id, manager);
  }
  return manager;
}

export function sheetGesture(doc: Y.Doc, id: string, run: (origin: symbol) => void) {
  const manager = history(doc, id), origin = Symbol('Call Sheets gesture');
  manager.addTrackedOrigin(origin);
  try { doc.transact(() => run(origin), origin); }
  finally { manager.removeTrackedOrigin(origin); manager.stopCapturing(); }
}

export function target(ctx: ViewContext<SheetPayload>) {
  const conn = ctx.projectId ? peek('project:' + ctx.projectId) ?? null : null;
  if (!ctx.canEdit || !ctx.payload.sheetId || !conn || !mayEdit(conn)) return null;
  const manager = history(conn.ydoc, ctx.payload.sheetId);
  return {
    canUndo: () => manager.canUndo(), canRedo: () => manager.canRedo(),
    undo: () => { if (mayEdit(conn)) manager.undo(); },
    redo: () => { if (mayEdit(conn)) manager.redo(); },
  };
}
