import { canonicalName } from '@inkwell/shared/kernel/document/namedRecords';
import { composeGraph, graphEdge, type GraphEdge, type GraphNode, type ProjectGraph } from '@inkwell/shared/extensions';
import type { GraphBuildSnapshot, GraphDocument } from '../../core/graph/contracts.js';
import { parseWikiLinks } from './wikiLinks.js';

export function withNoteLinks(documents: readonly GraphDocument[], graph: ProjectGraph, kinds: Parameters<typeof composeGraph>[1]): ProjectGraph {
  const nodes = new Map<string, GraphNode>();
  const edges: GraphEdge[] = [];
  const tags = new Map<string, string[]>();
  const add = (id: string, label: string, kind: string, extra: Partial<GraphNode> = {}) => {
    const node = nodes.get(id) ?? { id, label, kind, tags: [], exists: true, order: 0, ...extra };
    nodes.set(id, node);
    return node;
  };
  const edge = (source: string, target: string, kind: string) => edges.push(graphEdge(source, target, kind));
  const names = new Map<string, GraphNode>();
  // File names take precedence over equally named entities, as in note links.
  for (const node of [...graph.nodes].sort((a, b) => Number(!['note', 'document'].includes(a.kind)) - Number(!['note', 'document'].includes(b.kind)))) {
    const label = node.kind === 'scene' ? node.label.replace(/^\S+\. /, '') : node.label;
    if (!names.has(canonicalName(label))) names.set(canonicalName(label), node);
  }
  for (const doc of documents)
    if (doc.kind === 'notes') {
      const id = `note:${doc.id}`;
      const noteTags: string[] = [];
      tags.set(id, noteTags);
      const md = (doc.markdown || '').replace(/```[\s\S]*?```/g, '').replace(/`[^`]*`/g, '');
      for (const link of parseWikiLinks(md)) {
        const name = link.name.split('#')[0].trim();
        if (!name) continue;
        const target =
          names.get(canonicalName(name)) ||
          add(`unresolved:${canonicalName(name)}`, name, 'note', {
            exists: false,
          });
        edge(id, target.id, 'wikilink');
      }
      for (const match of md.matchAll(/(?:^|\s)#([\p{L}\p{N}_/-]+)/gu)) {
        const tag = add(`tag:${canonicalName(match[1])}`, match[1], 'tag');
        edge(id, tag.id, 'tag');
        noteTags.push(match[1]);
      }
    }
  const base = { ...graph, nodes: graph.nodes.map(node => tags.has(node.id) ? { ...node, tags: tags.get(node.id)! } : node) };
  return composeGraph([base, { nodes: [...nodes.values()], edges }], kinds);
};

export function finalize({ documents, base }: GraphBuildSnapshot, kinds: Parameters<typeof composeGraph>[1]) {
  return withNoteLinks(documents, base, kinds);
}
