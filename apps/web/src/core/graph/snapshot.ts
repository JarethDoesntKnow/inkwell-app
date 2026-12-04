import { composeGraph, type GraphFragment, type ProjectGraph } from '@inkwell/shared/extensions';
import type { GraphContributor, ProjectReadSnapshot } from './contracts.js';
import type { graphKinds } from './registry.js';

export function buildGraphSnapshot(
  input: ProjectReadSnapshot, builders: readonly Awaited<ReturnType<GraphContributor['load']>>[], kinds: ReturnType<typeof graphKinds>,
): ProjectGraph {
  let snapshot = input;
  for (const builder of builders) {
    if (builder.projectRecords) snapshot = { ...snapshot, ...builder.projectRecords(snapshot.project) };
  }
  for (const builder of builders) {
    if (builder.projectDocuments) snapshot = { ...snapshot, documents: builder.projectDocuments(snapshot) };
  }
  const parts: GraphFragment[] = [];
  let base: ProjectGraph = { nodes: [], edges: [] };
  for (const builder of builders) {
    if (!builder.build) continue;
    parts.push(builder.build({ ...snapshot, base }));
    base = composeGraph(parts, kinds);
  }
  return builders.reduce((graph, builder) => builder.finalize?.({ ...snapshot, base: graph }, kinds) ?? graph, base);
}
