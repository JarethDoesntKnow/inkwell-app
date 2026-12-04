import { describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import { allLines } from '@inkwell/shared/kernel';
import { installSharedModules } from '@inkwell/shared/modules';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { anchorShot, key, projectShots, shotSources, writeFields } from '@inkwell/shared/modules/shot-list';
import { buildScreenplayGraph } from '../src/modules/graph/screenplay.js';
import { build as buildShotGraph } from '../src/modules/shot-list/graph.js';

installSharedModules();

describe('qa-s2a real screenplay graph + shot graph agreement (S11)', () => {
  test('active, omitted, cut, deleted, missing-line, and incomplete shots agree with real buildScreenplayGraph', () => {
    const project = new Y.Doc();
    try {
      const script = parseFountain([
        'INT. ACTIVE - DAY\n\nActive action.',
        'INT. OMITTED - DAY\n\nOmitted action.',
        'INT. CUT HEADING - DAY\n\nCut heading action.',
        'INT. CUT LINE - DAY\n\nCut line action.',
        'INT. DELETED SHOT - DAY\n\nDeleted shot action.',
        'INT. MISSING LINE - DAY\n\nMissing line action.',
      ].join('\n\n'));
      const original = shotSources(script);
      const ids = original.scenes.map((scene, i) =>
        anchorShot(project, 'd1', original, [scene.lineIds[1]], () => false, { title: 'Shot ' + i }),
      );
      for (const line of allLines(script)) {
        if (line.id === original.scenes[1].id) line.omitted = true;
        if (line.id === original.scenes[2].id) line.runs.forEach(r => { r.del = true; });
        if (line.id === original.scenes[3].lineIds[1]) line.runs.forEach(r => { r.del = true; });
      }
      writeFields(project, 'd1', [['shotFields', ids[4], 'deleted', true]]);
      script.blocks = script.blocks.filter(b => b.id !== original.scenes[5].lineIds[1]);

      const projection = projectShots(project, 'd1', shotSources(script));
      expect(projection.active.map(s => s.id)).toEqual([ids[0]]);
      expect(projection.recovery.map(s => s.id).sort()).toEqual(ids.slice(1).sort());

      const docs = [{ id: 'd1', name: 'Script', kind: 'script' as const, script }];
      const base = buildScreenplayGraph(docs, [], []);
      const shotFragment = buildShotGraph({ project, characters: [], locations: [], documents: docs, base });

      expect(shotFragment.nodes.map(n => n.id)).toEqual(['shot:' + key(['d1', ids[0]])]);
      expect(shotFragment.edges).toHaveLength(2);
      expect(shotFragment.edges.map(e => e.target).sort()).toEqual([
        'document:d1',
        'scene:d1:' + original.scenes[0].id,
      ]);
    } finally { project.destroy(); }
  });

  test('revision-deleted empty scene heading (revLine: rev1:deleted) agrees between shot projection and screenplay graph', () => {
    const project = new Y.Doc();
    try {
      const script = parseFountain('INT. REV DELETED - DAY\n\nStill has an action line.');
      const original = shotSources(script);
      const shotId = anchorShot(project, 'd1', original, [original.scenes[0].lineIds[1]], () => false, { title: 'Rev scene shot' });

      // Simulate revision deletion of an empty scene heading (as done by locking/commands.ts & revisions/sceneMutations.ts).
      for (const line of allLines(script)) {
        if (line.id === original.scenes[0].id) {
          line.runs = [];
          line.revLine = 'rev1:deleted';
        }
      }
      const projection = projectShots(project, 'd1', shotSources(script));
      const docs = [{ id: 'd1', name: 'Script', kind: 'script' as const, script }];
      const base = buildScreenplayGraph(docs, [], []);
      const shotFragment = buildShotGraph({ project, characters: [], locations: [], documents: docs, base });

      // Printed script and screenplay graph both consider a revLine:deleted scene gone.
      // Every consumer (shot projection + graph scene edges) must agree.
      expect(base.nodes.some(n => n.id === 'scene:d1:' + original.scenes[0].id)).toBe(false);
      expect(projection.active.map(s => s.id), 'shot under revLine:deleted scene must not stay active').toEqual([]);
      expect(projection.recovery.map(s => s.id)).toEqual([shotId]);
      expect(shotFragment.nodes).toEqual([]);
    } finally { project.destroy(); }
  });
});
