import { BREAKDOWN_CATEGORIES, categoryLabel } from '@inkwell/shared/modules/breakdown';
import type { EdgeKindSpec, GraphKindSpec } from '../../core/graph/contracts.js';

export const elementGraphKind: GraphKindSpec = {
  id: 'breakdown.element', alias: 'element', order: 40, linkOrder: 40,
  label: 'Breakdown elements', singular: 'Element', color: '#a371f7', show: true,
  linkColor: node => BREAKDOWN_CATEGORIES.find(c => c.id === node.category)?.color,
  categoryLabel,
};

export const breakdownEdgeKind: EdgeKindSpec = { id: 'breakdown.scene-element', alias: 'breakdown' };
