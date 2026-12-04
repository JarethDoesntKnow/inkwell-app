import { expect, test } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { allLines } from '@inkwell/shared/kernel';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { anchorShot, key, projectShots, shotSources, writeFields } from '@inkwell/shared/modules/shot-list';
import { build } from '../src/modules/shot-list/graph.js';

test('shot graph and backlinks include exactly the active coverage in projection order', () => {
  const state = fc.constantFrom('active', 'cut', 'omitted', 'missing-line', 'missing-scene', 'deleted', 'incomplete');
  fc.assert(fc.property(fc.array(state, { minLength: 1, maxLength: 12 }), states => {
    const project = new Y.Doc();
    try {
      const script = parseFountain(states.map((_, i) => `INT. ROOM ${i} - DAY\n\nA lamp waits.`).join('\n\n'));
      const original = shotSources(script);
      const omit = new Set<string>(), cut = new Set<string>(), remove = new Set<string>();
      for (const [index, scene] of original.scenes.entries()) {
        const [, line] = scene.lineIds;
        const id = anchorShot(project, 'd', original, [line], () => false, { title: 'Coverage' });
        if (states[index] === 'omitted') omit.add(scene.id);
        if (states[index] === 'cut') cut.add(scene.id);
        if (states[index] === 'missing-line') remove.add(line);
        if (states[index] === 'missing-scene') scene.lineIds.forEach(lineId => remove.add(lineId));
        if (states[index] === 'deleted') writeFields(project, 'd', [['shotFields', id, 'deleted', true]]);
        if (states[index] === 'incomplete') writeFields(project, 'd', [['shotFields', id, 'anchorGeneration', crypto.randomUUID()]]);
      }
      for (const line of allLines(script)) {
        if (omit.has(line.id)) line.omitted = true;
        if (cut.has(line.id)) line.runs.forEach(run => { run.del = true; });
      }
      script.blocks = script.blocks.filter(line => !remove.has(line.id));
      const active = projectShots(project, 'd', shotSources(script)).active;
      const nodes = ['document:d', ...original.scenes.map(scene => 'scene:d:' + scene.id)]
        .map(id => ({ id, kind: 'scene', docId: 'd', label: id, exists: true, tags: [], order: 0 }));
      const graph = build({ project, characters: [], locations: [], documents: [{ id: 'd', name: 'Script', kind: 'script', script }], base: { nodes, edges: [] } });
      expect(graph.nodes.map(node => node.id)).toEqual(active.map(shot => 'shot:' + key(['d', shot.id])));
      expect(graph.edges).toHaveLength(active.length * 2);
    } finally { project.destroy(); }
  }), { numRuns: Number(process.env.FUZZ_RUNS) || 150, seed: Number(process.env.FUZZ_SEED) || 91731 });
});
