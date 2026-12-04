import type { ViewContext } from '../../core/modules/api.js';
import { peek } from '../../kernel/sync/connections.js';
import { breakdownHistory } from './history.js';
export function historyTarget(ctx: ViewContext<unknown>) {
  const c = ctx.projectId ? peek(`project:${ctx.projectId}`) : undefined;
  if (!c || !ctx.canEdit || c.readOnly) return null;
  const history = breakdownHistory(c.ydoc);
  return { canUndo: () => history.undoStack.length > 0, canRedo: () => history.redoStack.length > 0, undo: () => history.undo(), redo: () => history.redo() };
}
