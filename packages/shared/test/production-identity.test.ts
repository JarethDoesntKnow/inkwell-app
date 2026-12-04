import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { collectProduction, readSceneRecords, restoreProduction, replaceProduction } from '@inkwell/shared/modules/breakdown';
import { parseFountain } from '@inkwell/shared/modules/transfer';

test('removed snapshots sharing a scene id keep separate identities and restore in place', () => {
  const project = new Y.Doc(), script = parseFountain('INT. LIVE - DAY\n\nQuiet.');
  const production = { version: 1 as const, scenes: [], removed: [
    { sceneId: 'same', snapshot: { heading: 'INT. FIRST - DAY', number: '1', hash: 'same' }, notes: 'saved first' },
    { sceneId: 'same', snapshot: { heading: 'INT. SECOND - DAY', number: '2', hash: 'same' }, notes: 'saved second' },
  ] };
  restoreProduction(project, 'doc', script, production);
  restoreProduction(project, 'doc', script, production);
  expect(Object.values(readSceneRecords(project, 'doc'))).toHaveLength(2);
  const saved = collectProduction(project, 'doc', script)!;
  expect(saved.removed?.map(r => r.sceneId)).toEqual(['same', 'same']);
  replaceProduction(project, 'doc', script, saved);
  expect(Object.values(readSceneRecords(project, 'doc'))).toHaveLength(2);
});
