import { elementResolver } from '@inkwell/shared/modules/breakdown';
import { historyTarget } from './historyTarget.js';
import type { EntitySpec } from '../../core/modules/api.js';

export const elementEntity: EntitySpec = {
  id: 'breakdown.element', nodeKind: 'element',
  title(ref, project) {
    const id = ref.slice('element:'.length);
    const resolver = project && elementResolver(project);
    return resolver?.byId(id)?.name || resolver?.removed(id)?.name || id.slice(id.indexOf(':') + 1).replace(/~[^~]*$/, '') || 'Element';
  },
  open(node, _from, navigation) { navigation.openPage(node.id); return true; },
  load: () => import('./ElementEntity.js'),
  history: historyTarget,
};
