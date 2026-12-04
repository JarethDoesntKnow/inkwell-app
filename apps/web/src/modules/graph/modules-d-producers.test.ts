import { expect, test } from 'vitest';
import { Doc } from 'yjs';
import { buildScreenplayGraph } from './public.js';
import { buildGraphSnapshot } from '../../core/graph/snapshot.js';
import { graphKinds } from '../../core/graph/registry.js';
import { createWebModules } from '../../core/modules/registry.js';

test('graph tolerates absent producers and deduplicates equivalent nodes and rejects conflicting ones', () => {
  const project = new Doc();
  try {
    const kinds = graphKinds(createWebModules([]));
    const input = {
      project, characters: [], locations: [],
      documents: [{ id: 'script', name: 'Script', kind: 'script' as const }],
    };
    expect(buildGraphSnapshot(input, [], kinds)).toEqual({ nodes: [], edges: [] });
    const core = { build: () => buildScreenplayGraph(input.documents, [], []) };
    expect(buildGraphSnapshot(input, [core, core], kinds).nodes.map(node => node.id)).toEqual(['document:script']);
    const conflicting = { build: () => ({ nodes: [{ ...core.build().nodes[0], label: 'Duplicate' }], edges: [] }) };
    expect(() => buildGraphSnapshot(input, [core, conflicting], kinds)).toThrow('Conflicting graph node: document:script');
  } finally {
    project.destroy();
  }
});
