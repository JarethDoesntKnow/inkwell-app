import { expect, test } from 'vitest';
import { mkLine, type ScriptDoc } from '@inkwell/shared/kernel';
import { sceneList } from '@inkwell/shared/modules/pagination';

test('scene projection preserves heading IDs through omission, revision cuts and reorder', () => {
  const kept = mkLine('scene', 'INT. ROOM - DAY', 'stable-kept', { sceneNumber: '1' });
  const omitted = mkLine('scene', 'EXT. GARDEN - DAY', 'stable-omitted', { sceneNumber: '2', omitted: true });
  const cut = mkLine('scene', 'INT. CELLAR - NIGHT', 'stable-cut', {
    sceneNumber: '3', runs: [{ text: 'INT. CELLAR - NIGHT', del: true }],
  });
  const doc: ScriptDoc = {
    meta: { template: 'feature', sceneNumbers: { show: true, locked: true } },
    blocks: [kept, omitted, cut],
  };
  expect(sceneList(doc)).toMatchObject([
    { id: kept.id, number: '1', location: 'ROOM', cut: false, omitted: false },
    { id: omitted.id, number: '2', heading: 'OMITTED', cut: false, omitted: true },
    { id: cut.id, number: '3', location: 'CELLAR', cut: true, omitted: false },
  ]);
  expect(sceneList({ ...doc, blocks: [cut, kept, omitted] }).map(scene => scene.id))
    .toEqual([cut.id, kept.id, omitted.id]);
});
