import { graphBacklinks as graphNeighbors, type GraphNode, type GraphEdge, type ProjectGraph } from '@inkwell/shared/extensions';
import type { GraphKindSpec } from '../../core/graph/contracts.js';

/** Search supports quoted text, exclusions, OR, type:, path:, tag:, and actor:. */
export function matchesGraphQuery(node: GraphNode, query: string, kind?: GraphKindSpec): boolean {
  const alternatives = query.trim().split(/\s+OR\s+/i);
  return alternatives.some((part) =>
    (part.match(/-?(?:\w+:)?"[^"]*"|\S+/g) || []).every((raw) => {
      const negative = raw.startsWith('-');
      const token = negative ? raw.slice(1) : raw;
      const sep = token.indexOf(':');
      const key = sep >= 0 ? token.slice(0, sep).toLowerCase() : '';
      const value = (sep >= 0 ? token.slice(sep + 1) : token).replace(/^"|"$/g, '').toLowerCase();
      const field =
        key === 'type'
          ? `${node.kind} ${kind?.label || ''}`
          : key === 'category'
            ? `${node.category || ''} ${node.category ? kind?.categoryLabel?.(node.category) || '' : ''}`
            : key === 'path'
            ? node.sourceName || node.label
            : key === 'tag'
              ? node.tags.join(' ')
              : key === 'actor'
                ? node.actor || ''
                : `${node.label} ${node.description || ''} ${node.actor || ''}`;
      const match = field.toLowerCase().includes(value);
      return negative ? !match : match;
    }),
  );
}

export function filterProjectGraph(
  graph: ProjectGraph,
  options: {
    show: Record<string, boolean>;
    kind?: (id: string) => GraphKindSpec | undefined;
    query: string;
    orphans: boolean;
    existingOnly: boolean;
    root?: string | null;
    depth?: number;
  },
) {
  let candidates = graph.nodes.filter((n) => options.show[n.kind] && (!options.existingOnly || n.exists) && matchesGraphQuery(n, options.query, options.kind?.(n.kind)));
  const allowed = new Set(candidates.map((n) => n.id));
  // When scenes are hidden, keep the character/location relationship visible.
  const bridges: GraphEdge[] = [];
  if (!options.show.scene) {
    const neighbors = graphNeighbors(graph);
    for (const scene of graph.nodes.filter((n) => n.kind === 'scene')) {
      const ns = [...(neighbors.get(scene.id) || [])].filter((id) => allowed.has(id));
      for (let i = 0; i < ns.length; i++)
        for (let j = i + 1; j < ns.length; j++)
          bridges.push({
            id: `bridge:${scene.id}:${ns[i]}:${ns[j]}`,
            source: ns[i],
            target: ns[j],
            kind: 'scene',
          });
    }
  }
  let edges = [...graph.edges, ...bridges].filter((e) => allowed.has(e.source) && allowed.has(e.target));
  if (options.root) {
    const neighbors = graphNeighbors({ nodes: candidates, edges });
    const found = new Set([options.root]);
    let frontier = [options.root];
    for (let step = 0; step < (options.depth ?? 1); step++) {
      const next: string[] = [];
      for (const id of frontier)
        for (const neighbor of neighbors.get(id) || [])
          if (!found.has(neighbor)) {
            found.add(neighbor);
            next.push(neighbor);
          }
      frontier = next;
    }
    candidates = candidates.filter((n) => found.has(n.id));
    edges = edges.filter((e) => found.has(e.source) && found.has(e.target));
  }
  if (!options.orphans) {
    const linked = new Set(edges.flatMap((e) => [e.source, e.target]));
    candidates = candidates.filter((n) => linked.has(n.id));
  }
  return { nodes: candidates, edges };
}
