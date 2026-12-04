import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { allLines } from '@inkwell/shared/kernel';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { anchorShot, collectShots, projectShots, restoreShots, reviewShot, shotSources } from '@inkwell/shared/modules/shot-list';

test('review displays the acknowledged line beside later edits, including after portable restore', () => {
  const project = new Y.Doc();
  const restored = new Y.Doc();
  try {
    const script = parseFountain('INT. STUDIO - DAY\n\nA blue lamp flickers.');
    const line = [...allLines(script)][1];
    const original = shotSources(script);
    anchorShot(project, 'script', original, [line.id], () => false, { title: 'Lamp' });
    line.runs = [{ text: 'A red lamp flickers.' }];
    const displayed = shotSources(script);
    const [shot] = projectShots(project, 'script', displayed).active;
    expect(shot.changedLines).toMatchObject([{ before: 'A blue lamp flickers.', after: 'A red lamp flickers.' }]);

    line.runs = [{ text: 'A red lamp goes out.' }];
    reviewShot(project, 'script', shot, displayed);
    const present = shotSources(script);
    restoreShots({ project: restored, docId: 'copy', script }, collectShots({ project, docId: 'script', script }, true)!, 'replace');
    const [copy] = projectShots(restored, 'copy', present).active;
    expect(copy.changedLines).toMatchObject([{ before: 'A red lamp flickers.', after: 'A red lamp goes out.' }]);
    expect(copy.flags).toContain('line-edited');
  } finally {
    project.destroy();
    restored.destroy();
  }
});
