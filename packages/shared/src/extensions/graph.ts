export interface GraphNode {
  id: string;
  label: string;
  kind: string;
  docId?: string;
  lineId?: string;
  sourceLineIds?: readonly string[];
  recordId?: string;
  category?: string;
  sourceName?: string;
  description?: string;
  actor?: string;
  tags: string[];
  exists: boolean;
  order: number;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  kind: string;
}

export interface ProjectGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface GraphFragment extends ProjectGraph {
  // First encounter of a node during screenplay traversal, after a core node.
  after?: ReadonlyMap<string, string>;
}

export function graphEdge(source: string, target: string, kind: string): GraphEdge {
  return { id: `${kind}:${source}\u0000${target}`, source, target, kind };
}

export function composeGraph(
  parts: readonly GraphFragment[],
  kinds: { node(id: string): unknown; edge(id: string): unknown },
): ProjectGraph {
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  const definition = ({ order: _order, ...node }: GraphNode) =>
    JSON.stringify(Object.entries(node).filter(([, value]) => value !== undefined).sort(([a], [b]) => a.localeCompare(b)));
  for (const part of parts) {
    for (const node of part.nodes) {
      if (!kinds.node(node.kind)) throw new Error(`Unknown graph node kind: ${node.kind}`);
      const previous = nodes.get(node.id);
      if (previous && definition(previous) !== definition(node)) throw new Error(`Conflicting graph node: ${node.id}`);
      if (!previous) nodes.set(node.id, { ...node, order: nodes.size });
    }
    for (const edge of part.edges) {
      if (!kinds.edge(edge.kind)) throw new Error(`Unknown graph edge kind: ${edge.kind}`);
      const { source, target, kind } = edge;
      const canonical = graphEdge(source, target, kind);
      if (source !== target && !edges.has(canonical.id)) edges.set(canonical.id, canonical);
    }
  }
  const positions = new Map([...nodes.values()].map((node, index) => [node.id, index]));
  const anchors = new Map(positions);
  let offset = 0;
  for (const part of parts) {
    for (const [id, after] of part.after ?? []) {
      const anchor = anchors.get(after);
      const position = positions.get(id);
      if (anchor === undefined || position === undefined) continue;
      const rank = anchor + 1 - 1 / (2 + offset++);
      if (rank < position) positions.set(id, rank);
    }
  }
  const ordered = [...nodes.values()].sort((a, b) => positions.get(a.id)! - positions.get(b.id)!);
  return {
    nodes: ordered.map((node, order) => ({ ...node, order })),
    edges: [...edges.values()].filter(e => nodes.has(e.source) && nodes.has(e.target)),
  };
}

export function graphBacklinks(graph: ProjectGraph, kinds?: ReadonlySet<string>) {
  const map = new Map(graph.nodes.map(n => [n.id, new Set<string>()]));
  for (const edge of graph.edges) {
    if (kinds && !kinds.has(edge.kind)) continue;
    map.get(edge.source)?.add(edge.target);
    map.get(edge.target)?.add(edge.source);
  }
  return map;
}

export function graphLineBacklinks(graph: ProjectGraph) {
  const documents = new Map<string, Map<string, Set<string>>>();
  for (const node of graph.nodes) {
    if (!node.docId || !node.sourceLineIds?.length) continue;
    let lines = documents.get(node.docId);
    if (!lines) documents.set(node.docId, lines = new Map());
    for (const lineId of node.sourceLineIds) {
      let links = lines.get(lineId);
      if (!links) lines.set(lineId, links = new Set());
      links.add(node.id);
    }
  }
  return documents;
}
