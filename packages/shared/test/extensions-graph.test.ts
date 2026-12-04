import { describe, it, expect } from 'vitest';
import { composeGraph, graphBacklinks, graphEdge, type GraphNode } from '../src/extensions/graph.js';

const node = (id: string): GraphNode => ({ id, label: id, kind: 'fixture.node', tags: [], exists: true, order: 0 });
const kinds = {
  node: (kind: string) => kind === 'fixture.node',
  edge: (kind: string) => ['fixture.direct', 'fixture.related'].includes(kind),
};

describe('graph composition', () => {
  it('deduplicates edges and resolves endpoints across contributions', () => {
    const direct = graphEdge('a', 'b', 'fixture.direct');
    const graph = composeGraph([
      { nodes: [node('a')], edges: [direct, graphEdge('a', 'missing', 'fixture.direct')] },
      { nodes: [node('b'), node('c')], edges: [
        { ...direct, id: 'duplicate' }, graphEdge('a', 'c', 'fixture.related'),
      ] },
    ], kinds);
    expect(graph.nodes.map(n => [n.id, n.order])).toEqual([['a', 0], ['b', 1], ['c', 2]]);
    expect(graph.edges).toHaveLength(2);
    expect(graphBacklinks(graph).get('a')).toEqual(new Set(['b', 'c']));
    expect(graphBacklinks(graph, new Set(['fixture.direct'])).get('b')).toEqual(new Set(['a']));
    expect(graphBacklinks(graph, new Set(['fixture.direct'])).get('c')).toEqual(new Set());
  });

  it('rejects conflicting nodes and unregistered kinds', () => {
    expect(() => composeGraph([{ nodes: [node('a'), { ...node('a'), label: 'different' }], edges: [] }], kinds))
      .toThrow('Conflicting graph node: a');
    expect(() => composeGraph([{ nodes: [{ ...node('a'), kind: 'unknown' }], edges: [] }], kinds))
      .toThrow('Unknown graph node kind: unknown');
    expect(() => composeGraph([{ nodes: [], edges: [graphEdge('a', 'b', 'unknown')] }], kinds))
      .toThrow('Unknown graph edge kind: unknown');
  });
});
