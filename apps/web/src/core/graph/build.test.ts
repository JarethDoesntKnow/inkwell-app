import { expect, it } from 'vitest';
import { Doc } from 'yjs';
import { graphEdge, type GraphNode } from '@inkwell/shared/extensions';
import { buildGraphSnapshot } from '../../../test/graph-fixture.js';
import { buildScreenplayGraph } from '#modules/graph';
import { graphKinds } from './registry.js';
import { createWebModules } from '../modules/registry.js';

it('composes forward references and resolves wikilinks against contributed nodes', () => {
  const project = new Doc();
  try {
    const registries = createWebModules([{ id: 'fixture', register(api) {
      api.graphKinds.add({ id: 'fixture.resource', label: 'Resources', singular: 'Resource', color: '#111111',
        show: true, linkOrder: 10 });
      api.edgeKinds.add({ id: 'fixture.reference' });
    } }]);
    const resource: GraphNode = {
      id: 'fixture.resource:1', label: 'Camera', kind: 'fixture.resource', exists: true, tags: [], order: 0,
    };
    const graph = buildGraphSnapshot({
      project, characters: [], locations: [],
      documents: [{ id: 'notes', kind: 'notes', name: 'Inventory', markdown: 'Check [[Camera]]' }],
    }, [
      { build: ctx => buildScreenplayGraph(ctx.documents, ctx.characters, ctx.locations) },
      { build: () => ({ nodes: [], edges: [graphEdge('note:notes', resource.id, 'fixture.reference')] }) },
      { build: () => ({ nodes: [resource], edges: [] }) },
    ], graphKinds(registries));
    expect(graph.edges.map(edge => [edge.kind, edge.target])).toEqual([
      ['fixture.reference', resource.id], ['wikilink', resource.id],
    ]);
  } finally {
    project.destroy();
  }
});
