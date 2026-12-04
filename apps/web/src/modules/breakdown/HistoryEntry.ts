import type { ViewContext } from '../../core/modules/api.js';
import { historyTarget } from './historyTarget.js';

export function target(ctx: ViewContext<unknown>) {
  return historyTarget(ctx);
}
