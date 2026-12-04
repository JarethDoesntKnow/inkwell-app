import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { productionText, shotSources } from '@inkwell/shared/modules/shot-list';
import { collectStoryboard, projectStoryboard, restoreStoryboard } from '@inkwell/shared/modules/storyboard';
import { parseFountain } from '@inkwell/shared/modules/transfer';

test.each(['frameCaption', 'frameAlt'] as const)('restore preserves a recovery frame with only %s', kind => {
  const project = new Y.Doc();
  try {
    const docId = crypto.randomUUID();
    const frameId = crypto.randomUUID();
    const script = parseFountain('INT. OFFICE - DAY\n\nThe crew prepares.');
    const content = 'Text written by a peer before the creator undid frame creation';
    productionText(project, kind, docId, frameId)!.insert(0, content);
    const source = shotSources(script);
    const before = projectStoryboard(project, docId, source).recovery;
    expect(before).toMatchObject([{ id: frameId, incomplete: true }]);
    expect(before[0][kind === 'frameAlt' ? 'alt' : 'caption']).toBe(content);

    const ctx = { project, docId, script, inPlace: true };
    const snapshot = collectStoryboard(ctx, true)!;
    restoreStoryboard(ctx, snapshot, 'replace');
    expect(projectStoryboard(project, docId, source).recovery).toEqual(before);
  } finally {
    project.destroy();
  }
});
