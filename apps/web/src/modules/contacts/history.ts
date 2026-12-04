import * as Y from 'yjs';
import { decodeTuple, tupleKey } from '@inkwell/shared/kernel';
import { contactsMaps, personGroups, readContactsRegisters } from '@inkwell/shared/modules/contacts';
import { stepHistory } from '../../kernel/editor/textHistory.js';
import { peek } from '../../kernel/sync/index.js';
import type { ViewContext } from '../../core/modules/api.js';
import { mayEditContacts } from './model.js';
import type { ContactsPayload } from './navigation.js';

const fieldKey = Symbol('Contact field');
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
    manager = new Y.UndoManager(contactsMaps.map(name => doc.getMap(name)), { trackedOrigins: new Set(), captureTimeout: 0 });
    manager.on('stack-item-popped', event => {
      const field = event.stackItem.meta.get(fieldKey);
      const opposite = event.type === 'undo' ? manager!.redoStack : manager!.undoStack;
      if (field && opposite.length) opposite.at(-1)!.meta.set(fieldKey, field);
    });
    managers.set(id, manager);
  }
  return manager;
}

export function contactGesture(doc: Y.Doc, id: string, run: (origin: symbol) => void, field?: string) {
  const manager = history(doc, id), origin = Symbol('Contacts gesture');
  manager.addTrackedOrigin(origin);
  const previous = manager.undoStack.at(-1);
  try {
    doc.transact(() => run(origin), origin);
    const step = manager.undoStack.at(-1);
    if (field && step && step !== previous) step.meta.set(fieldKey, field);
  }
  finally { manager.removeTrackedOrigin(origin); manager.stopCapturing(); }
}

export function stepContactField(manager: Y.UndoManager, field: string, redo: boolean) {
  const parts = decodeTuple(field, 3);
  if (parts?.[0] === 'ctPeople' && manager.doc) {
    const { maps } = readContactsRegisters(manager.doc);
    const aliases = personGroups(maps.get('ctPeople')!, maps.get('ctPersonForwards')!)
      .find(group => group.includes(parts[1])) ?? [parts[1]];
    const keys = new Set(aliases.map(alias => tupleKey(['ctPeople', alias, parts[2]])));
    stepHistory(manager, redo, fieldKey, (meta: unknown) => typeof meta === 'string' && keys.has(meta));
    return;
  }
  stepHistory(manager, redo, fieldKey, field);
}

export function target(ctx: ViewContext<ContactsPayload>) {
  const conn = ctx.projectId ? peek('project:' + ctx.projectId) ?? null : null;
  if (!ctx.canEdit || !conn || !mayEditContacts(conn)) return null;
  const manager = history(conn.ydoc, ctx.payload.historyDocId ?? 'directory');
  return {
    canUndo: () => mayEditContacts(conn) && manager.canUndo(),
    canRedo: () => mayEditContacts(conn) && manager.canRedo(),
    undo: () => { if (mayEditContacts(conn)) manager.undo(); },
    redo: () => { if (mayEditContacts(conn)) manager.redo(); },
  };
}
