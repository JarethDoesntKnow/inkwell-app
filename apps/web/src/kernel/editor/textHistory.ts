import * as Y from 'yjs';

const textHistories = new WeakMap<Y.Text, Y.UndoManager>();
export function textHistory(text: Y.Text) {
  let manager = textHistories.get(text);
  if (!manager) {
    manager = new Y.UndoManager(text, { trackedOrigins: new Set(), captureTimeout: 0 });
    const current = manager;
    textHistories.set(text, current);
    text.doc?.once('destroy', () => current.destroy());
  }
  return manager;
}

// Keep the textarea's keyboard undo local while the pane can undo every gesture.
const textKey = Symbol('shared text');
const textScopes = new WeakSet<Y.UndoManager>();
export function scopeTextHistory(manager: Y.UndoManager, text: Y.Text) {
  manager.addToScope(text);
  if (textScopes.has(manager)) return;
  textScopes.add(manager);
  manager.on('stack-item-added', ({ stackItem, origin, changedParentTypes }) => {
    if (!manager.trackedOrigins.has(origin) || manager.undoing || manager.redoing) return;
    const [target] = changedParentTypes.keys();
    if (changedParentTypes.size === 1 && target instanceof Y.Text) stackItem.meta.set(textKey, target);
  });
  manager.on('stack-item-popped', ({ stackItem, type }) => {
    const text = stackItem.meta.get(textKey);
    const opposite = type === 'undo' ? manager.redoStack : manager.undoStack;
    if (text) opposite.at(-1)?.meta.set(textKey, text);
  });
}

export function stepHistory(
  manager: Y.UndoManager,
  redo: boolean,
  key: symbol,
  value: unknown | ((meta: unknown) => boolean),
) {
  const stack = redo ? manager.redoStack : manager.undoStack;
  const match = typeof value === 'function' ? value as (meta: unknown) => boolean : (meta: unknown) => meta === value;
  const index = stack.findLastIndex(step => match(step.meta.get(key)));
  if (index < 0) return;
  const prior = stack.splice(0, stack.length);
  stack.push(prior.splice(index, 1)[0]);
  try { if (redo) manager.redo(); else manager.undo(); }
  finally { for (const step of prior) stack.push(step); }
}

export function stepTextHistory(manager: Y.UndoManager, text: Y.Text, redo: boolean) {
  stepHistory(manager, redo, textKey, text);
}
