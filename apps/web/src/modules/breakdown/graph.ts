import { BREAKDOWN_MAP, ELEMENT_ALIASES_MAP, ELEMENT_ALLOCATIONS_MAP, ELEMENT_FIELDS_MAP, ELEMENT_FORMER_NAMES_MAP, breakdownRecord, categoryLabel, elementRefOf, elementResolver, manualItemsOf, readSceneRecords, sceneItems, scriptWithElementNames, type ElementRecord, type ManualItem } from '@inkwell/shared/modules/breakdown';
import { graphEdge, type GraphNode, type GraphFragment, type ProjectGraph } from '@inkwell/shared/extensions';
import type { GraphBuildSnapshot, ProjectReadSnapshot } from '../../core/modules/api.js';
import { namedNodeBuilders } from '../../core/graph/namedNodes.js';
import type { Doc } from 'yjs';

export function subscribe(project: Doc, invalidate: () => void) {
  const maps = ['elements', ELEMENT_FIELDS_MAP, ELEMENT_ALIASES_MAP, ELEMENT_ALLOCATIONS_MAP, ELEMENT_FORMER_NAMES_MAP, BREAKDOWN_MAP]
    .map(name => project.getMap(name));
  for (const map of maps) map.observeDeep(invalidate);
  return () => { for (const map of maps) map.unobserveDeep(invalidate); };
}

export function projectDocuments({ project, documents }: ProjectReadSnapshot) {
  return documents.map(doc => doc.script ? { ...doc, script: scriptWithElementNames(project, doc.script) } : doc);
}

export function build(snapshot: GraphBuildSnapshot) {
  const { project } = snapshot;
  const elements = elementResolver(project);
  return buildBreakdownGraph(
    snapshot,
    elements.all,
    id => manualItemsOf(readSceneRecords(project, id)),
    item => elementRefOf(elements, item).record,
  );
}

type ElementReference = { key: string; elementId?: string };
type GraphInput = Omit<GraphBuildSnapshot, 'project'>;

function buildBreakdownGraph(
  { base, documents, characters, locations }: GraphInput,
  elements: Record<string, ElementRecord>,
  manual: (docId: string) => Record<string, ManualItem[]> | undefined,
  resolve: (ref: ElementReference) => ElementRecord | undefined,
): GraphFragment {
  const nodes = new Map<string, GraphNode>();
  const edges: ProjectGraph['edges'] = [];
  const scenes = new Map(base.nodes.filter(node => node.kind === 'scene').map(node => [node.id, node.id]));
  const positions = new Map(base.nodes.map(node => [node.id, node.order]));
  const after = new Map<string, string>();
  for (const edge of base.edges) {
    if (!scenes.has(edge.source) || !edge.target.startsWith('location:') || edge.kind !== 'scene') continue;
    if (positions.get(edge.target) === positions.get(edge.source)! + 1) scenes.set(edge.source, edge.target);
  }
  const named = namedNodeBuilders(characters, locations);
  function element(key: string, name: string, category: string, elementId?: string): GraphNode {
    const record = resolve({ key, elementId });
    const recordId = elementId || record?.id || key;
    return {
      id: `element:${recordId}`, recordId, kind: 'element', label: record?.name || name, category,
      description: [categoryLabel(category), record?.status, record?.notes].filter(Boolean).join(' · '),
      exists: true, tags: [], order: 0,
    };
  }
  const add = (node: GraphNode) => {
    if (!nodes.has(node.id)) nodes.set(node.id, node);
  };
  for (const doc of documents) {
    if (!doc.script) continue;
    for (const [lineId, categories] of sceneItems(doc.script, { manual: manual(doc.id) })) {
      const scene = `scene:${doc.id}:${lineId}`;
      if (!scenes.has(scene)) continue;
      for (const [category, items] of Object.entries(categories)) {
        for (const item of items) {
          const node = category === 'cast' ? named.character(item.name)
            : category === 'locations' ? named.location(item.name)
              : element(item.key, item.name, category, item.elementId);
          if (!nodes.has(node.id)) after.set(node.id, scenes.get(scene)!);
          add(node);
          edges.push(graphEdge(scene, node.id, node.kind === 'element' ? 'breakdown' : 'scene'));
        }
      }
    }
  }
  for (const [key, record] of Object.entries(elements)) {
    if (record?.name && record.category && !['cast', 'locations'].includes(record.category))
      add(element(key, record.name, record.category, record.id));
  }
  return { nodes: [...nodes.values()], edges, after };
}

export interface LegacyGraphProduction {
  elements?: Record<string, ElementRecord>;
  manual?: Record<string, Record<string, ManualItem[]>>;
}

export function buildLegacyBreakdownGraph(snapshot: GraphInput, { elements = {}, manual }: LegacyGraphProduction) {
  return buildBreakdownGraph(snapshot, elements, id => manual?.[id], item => breakdownRecord(elements, item));
}
