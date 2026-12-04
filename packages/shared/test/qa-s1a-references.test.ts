import { expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { mkLine } from '@inkwell/shared/kernel';
import { anchorShot, collectShots, productionText, projectShots, reviewShot, shotSources } from '@inkwell/shared/modules/shot-list';
import { parseFountain } from '@inkwell/shared/modules/transfer';

test('S1–S4 concurrent review and relink retain the new anchor and flag later edits', () => {
  const script = parseFountain('INT. STUDIO - DAY\n\nSame words.\n\nSame words.');
  const original = shotSources(script);
  const [, first, second] = [...original.printable.keys()];
  const base = new Y.Doc();
  const reviewer = new Y.Doc();
  const relinker = new Y.Doc();
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  try {
    const id = anchorShot(base, 'script', original, [first], () => false, { title: 'Continuous shot' });
    productionText(base, 'shotNotes', 'script', id)!.insert(0, 'Keep notes through the relink.');
    const originalUpdate = Y.encodeStateAsUpdate(base);
    Y.applyUpdate(reviewer, originalUpdate);
    Y.applyUpdate(relinker, originalUpdate);
    clock.mockReturnValue(now + 1);
    anchorShot(relinker, 'script', original, [second], () => false, { shotId: id });
    const relinkReviewId = projectShots(relinker, 'script', original).shots[0].reviewId;
    // Give the review of the old anchor the newer clock without delivering the relink to that peer.
    clock.mockReturnValue(now + 2);
    const displayed = projectShots(reviewer, 'script', original).shots[0];
    reviewShot(reviewer, 'script', displayed, original);
    const reviewed = Y.encodeStateAsUpdate(reviewer);
    const relinked = Y.encodeStateAsUpdate(relinker);
    Y.applyUpdate(reviewer, relinked);
    Y.applyUpdate(relinker, reviewed);

    const edited = structuredClone(script);
    const line = edited.blocks.find(block => block.id === second);
    if (line?.kind !== 'line') throw new Error('Expected the second action line');
    line.runs = [{ text: 'A new take.' }];
    const latest = shotSources(edited);
    for (const peer of [reviewer, relinker]) {
      const [shot] = projectShots(peer, 'script', latest).shots;
      expect(shot).toMatchObject({ id, active: true, refs: [{ lineId: second }], notes: 'Keep notes through the relink.' });
      expect(shot.reviewId).toBe(relinkReviewId);
      expect(shot.flags).toContain('line-edited');
      expect(shot.flags).not.toContain('unreviewed');
      expect(collectShots({ project: peer, docId: 'script', script: edited }, false)!.records.filter(row => row.map === 'productionReviews')).toHaveLength(3);
      expect(projectShots(peer, 'other-script', latest).shots).toEqual([]);
    }
  } finally {
    clock.mockRestore();
    for (const doc of [base, reviewer, relinker]) doc.destroy();
  }
});

test('S2 inserting an entirely struck line leaves the anchor comparison unchanged', () => {
  const script = parseFountain('INT. STUDIO - DAY\n\nKeep this.\n\nKeep this.');
  const original = shotSources(script);
  const [, first] = [...original.printable.keys()];
  const doc = new Y.Doc();
  try {
    const id = anchorShot(doc, 'script', original, [first], () => false, { title: 'Original coverage' });
    const withStrike = structuredClone(script);
    withStrike.blocks.splice(1, 0, { ...mkLine('action', 'Struck line.', 'struck'), runs: [{ text: 'Struck line.', del: true }] });
    const [shot] = projectShots(doc, 'script', shotSources(withStrike)).shots;
    expect(shot).toMatchObject({ id, active: true, refs: [{ lineId: first }], flags: [] });
  } finally {
    doc.destroy();
  }
});
