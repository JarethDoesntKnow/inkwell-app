// Compatibility for existing synchronous graph callers.
import { composeGraph, graphBacklinks, type GraphNode } from '@inkwell/shared/extensions';
import { buildScreenplayGraph, filterProjectGraph as filter, matchesGraphQuery as matches } from '#modules/graph';
import { withNoteLinks } from '#modules/notes';
import type { GraphDocument } from '../src/core/graph/contracts.js';
import { coreGraphKinds, coreEdgeKinds } from '../src/core/graph/registrations.js';
import { buildLegacyBreakdownGraph, type LegacyGraphProduction } from '../src/modules/breakdown/graph.js';
import { elementGraphKind, breakdownEdgeKind } from '../src/modules/breakdown/graphKinds.js';
import type { CharacterEntry, LocationEntry } from '@inkwell/shared/kernel/document/namedRecords';

const nodes = [...coreGraphKinds, elementGraphKind];
const edges = [...coreEdgeKinds, breakdownEdgeKind];
const kinds = {
  node: (id: string) => nodes.find(spec => spec.id === id || spec.alias === id),
  edge: (id: string) => edges.find(spec => spec.id === id || spec.alias === id),
};
export { graphBacklinks as graphNeighbors };
export function buildProjectGraph(documents: GraphDocument[], characters: CharacterEntry[] = [], locations: LocationEntry[] = [], ...legacy: [LegacyGraphProduction?]) {
  const base = buildScreenplayGraph(documents, characters, locations);
  const added = buildLegacyBreakdownGraph({ base, documents, characters, locations }, legacy[0] ?? {});
  return withNoteLinks(documents, composeGraph([base, added], kinds), kinds);
}
export function matchesGraphQuery(node: GraphNode, query: string) {
  return matches(node, query, kinds.node(node.kind));
}
export const filterProjectGraph: typeof filter = (graph, options) => filter(graph, { ...options, kind: options.kind ?? kinds.node });
