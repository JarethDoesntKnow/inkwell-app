import type { ScriptDoc } from '@inkwell/shared/kernel';
import { paginate, type Layout } from '@inkwell/shared/modules/pagination';
import { useModel } from '../../kernel/document/useModel.js';
import type { DocConnection } from '../../kernel/sync/index.js';

const layouts = new WeakMap<ScriptDoc, Layout>();

export function layoutFor(script: ScriptDoc): Layout {
  let layout = layouts.get(script);
  if (!layout) {
    layout = paginate(script);
    layouts.set(script, layout);
  }
  return layout;
}

export function useLayout(conn: DocConnection | null): Layout | null {
  const script = useModel(conn)?.script;
  return script ? layoutFor(script) : null;
}
