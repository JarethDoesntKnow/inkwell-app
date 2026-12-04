import { namedNodeBuilders } from '../../core/graph/namedNodes.js';
import { allLines, characterName, isSceneGone, lineText, parseHeading } from '@inkwell/shared/kernel';
import { canonicalName, type CharacterEntry, type LocationEntry } from '@inkwell/shared/kernel/document/namedRecords';
import type { GraphEdge, GraphNode, ProjectGraph } from '@inkwell/shared/extensions';
import type { GraphDocument } from '../../core/graph/contracts.js';

export function buildScreenplayGraph(documents: readonly GraphDocument[], characters: CharacterEntry[], locations: LocationEntry[]): ProjectGraph {
  const nodes = new Map<string, GraphNode>(),
    edges = new Map<string, GraphEdge>();
  let order = 0;
  const add = (id: string, label: string, kind: string, extra: Partial<GraphNode> = {}) => {
    if (!nodes.has(id))
      nodes.set(id, {
        id,
        label,
        kind,
        tags: [],
        exists: true,
        order: order++,
        ...extra,
      });
    return nodes.get(id)!;
  };
  const edge = (source: string, target: string, kind: GraphEdge['kind']) => {
    if (source === target) return;
    const id = `${kind}:${source}\u0000${target}`;
    edges.set(id, { id, source, target, kind });
  };
  const named = namedNodeBuilders(characters, locations);
  const character = (name: string) => addNamed(named.character(name));
  const location = (name: string) => addNamed(named.location(name));
  const addNamed = (node: GraphNode) => add(node.id, node.label, node.kind, {
    recordId: node.recordId, description: node.description, actor: node.actor,
  });
  for (const doc of documents) {
    const id = `${doc.kind === 'notes' ? 'note' : 'document'}:${doc.id}`;
    add(id, doc.name, doc.kind === 'notes' ? 'note' : 'document', {
      docId: doc.id,
      sourceName: doc.name,
      description: doc.markdown?.replace(/[#*\[\]]/g, '').slice(0, 240),
    });
    if (!doc.script) continue;
    const tagNames = new Map((doc.script.meta.tags || []).map((t) => [t.id, t.name]));
    let scene: GraphNode | null = null,
      number = 0;
    for (const line of allLines(doc.script)) {
      const text = lineText(line).trim();
      if (line.type === 'scene') {
        number++;
        if (isSceneGone(line) || !text) {
          scene = null;
          continue;
        }
        scene = add(`scene:${doc.id}:${line.id}`, `${line.sceneNumber || number}. ${text}`, 'scene', {
          docId: doc.id,
          lineId: line.id,
          sourceName: doc.name,
          description: text,
        });
        edge(id, scene.id, 'contains');
        const heading = parseHeading(text);
        if (heading.location) edge(scene.id, location(heading.location).id, 'scene');
      }
      if (!scene || !text || line.revLine?.endsWith(':deleted')) continue;
      if (line.type === 'character') edge(scene.id, character(characterName(text)).id, 'scene');
      if (line.type === 'synopsis') scene.description = text;
      for (const run of line.runs)
        if (!run.del)
          for (const tag of run.tags || []) {
            const name = tagNames.get(tag);
            if (name && !scene.tags.includes(name)) scene.tags.push(name);
          }
    }
  }
  characters.forEach((c) => character(c.name));
  locations.forEach((l) => location(l.name));
  return { nodes: [...nodes.values()], edges: [...edges.values()] };
}
