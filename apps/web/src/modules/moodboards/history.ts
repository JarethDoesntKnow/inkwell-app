import * as Y from 'yjs';
import { moodMaps } from '@inkwell/shared/modules/moodboards';
import { stepHistory } from '../../kernel/editor/textHistory.js';
import { peek } from '../../kernel/sync/index.js';
import type { ViewContext } from '../../core/modules/api.js';
import { mayEditMood } from './model.js';
import type { MoodPayload } from './navigation.js';

const fieldKey = Symbol('Mood field');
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
    manager = new Y.UndoManager(moodMaps.map(name => doc.getMap(name)), { trackedOrigins: new Set(), captureTimeout: 0 });
    manager.on('stack-item-popped', event => {
      const field = event.stackItem.meta.get(fieldKey);
      const opposite = event.type === 'undo' ? manager!.redoStack : manager!.undoStack;
      if (field && opposite.length) opposite.at(-1)!.meta.set(fieldKey, field);
    });
    managers.set(id, manager);
  }
  return manager;
}

export function moodGesture(doc: Y.Doc, id: string, run: (origin: symbol) => void, field?: string) {
  const manager = history(doc, id), origin = Symbol('Moods gesture');
  manager.addTrackedOrigin(origin);
  const previous = manager.undoStack.at(-1);
  try {
    doc.transact(() => run(origin), origin);
    const step = manager.undoStack.at(-1);
    if (field && step && step !== previous) step.meta.set(fieldKey, field);
  }
  finally { manager.removeTrackedOrigin(origin); manager.stopCapturing(); }
}

export function stepMoodField(manager: Y.UndoManager, field: string, redo: boolean) {
  stepHistory(manager, redo, fieldKey, field);
}

export function target(ctx: ViewContext<MoodPayload>) {
  const expected = ctx.projectId ? 'project:' + ctx.projectId : null;
  const conn = expected ? peek(expected) ?? null : null;
  if (!ctx.canEdit || !conn || conn.name !== expected || !mayEditMood(conn)) return null;
  const manager = history(conn.ydoc, ctx.payload.historyDocId ?? 'moodboards');
  return {
    canUndo: () => mayEditMood(conn) && manager.canUndo(),
    canRedo: () => mayEditMood(conn) && manager.canRedo(),
    undo: () => { if (mayEditMood(conn)) manager.undo(); },
    redo: () => { if (mayEditMood(conn)) manager.redo(); },
  };
}
