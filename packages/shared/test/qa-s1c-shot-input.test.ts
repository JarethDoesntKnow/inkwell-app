import { expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import {
  anchorShot, key, parseShots, productionText, projectShots, publicShots,
  reviewShot, shotSources, textRoot, writeFields,
} from '@inkwell/shared/modules/shot-list';
import { parseFountain } from '@inkwell/shared/modules/transfer';

test('literal punctuation and object-property names keep their own scope and notes', () => {
  const doc = new Y.Doc();
  const records = [
    { scope: '雪|scene', id: '__proto__', title: 'First' },
    { scope: '雪|scene', id: 'constructor', title: 'Second' },
    { scope: '雪', id: 'scene|__proto__', title: 'Third' },
    { scope: '雪%7Cscene', id: '__proto__', title: 'Fourth' },
  ];
  try {
    for (const { scope, id, title } of records) {
      writeFields(doc, scope, [['shotFields', id, 'title', title]]);
      productionText(doc, 'shotNotes', scope, id)!.insert(0, title + ' notes');
    }
    for (const scope of new Set(records.map(record => record.scope))) {
      const result = projectShots(doc, scope, null);
      expect(result.shots.map(({ id, title, notes }) => ({ id, title, notes }))).toEqual(
        records.filter(record => record.scope === scope).map(({ id, title }) => ({ id, title, notes: title + ' notes' })),
      );
    }
  } finally {
    doc.destroy();
  }
});

test('an offline review of the old link leaves the new link and its baseline intact', () => {
  const project = new Y.Doc();
  const reviewer = new Y.Doc();
  const relinker = new Y.Doc();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(10_000);
  try {
    const scope = 'script-a';
    const source = shotSources(parseFountain('INT. STUDIO - DAY\n\nCamera one.\n\nCamera two.'));
    const [, first, second] = [...source.printable.keys()];
    const id = anchorShot(project, scope, source, [first], () => false, { title: 'Camera' });
    const initial = Y.encodeStateAsUpdate(project);
    Y.applyUpdate(reviewer, initial);
    Y.applyUpdate(relinker, initial);
    const displayed = projectShots(reviewer, scope, source).shots[0];

    clock.mockReturnValue(20_000);
    anchorShot(relinker, scope, source, [second], () => false, { shotId: id });
    const relinked = projectShots(relinker, scope, source).shots[0];
    clock.mockReturnValue(30_000);
    reviewShot(reviewer, scope, displayed, source);

    const reviewedUpdate = Y.encodeStateAsUpdate(reviewer);
    Y.applyUpdate(reviewer, Y.encodeStateAsUpdate(relinker));
    Y.applyUpdate(relinker, reviewedUpdate);
    for (const copy of [reviewer, relinker]) {
      const [current] = projectShots(copy, scope, source).shots;
      expect(current).toMatchObject({ active: true, generation: relinked.generation, reviewId: relinked.reviewId });
      expect(current.refs.map(ref => ref.lineId)).toEqual([second]);
      expect(current.flags).toEqual([]);
    }
  } finally {
    clock.mockRestore();
    project.destroy();
    reviewer.destroy();
    relinker.destroy();
  }
});

test('malformed shared state raises diagnostics and invalid edits leave state unchanged', () => {
  const doc = new Y.Doc();
  try {
    const scope = 'script-a';
    const source = shotSources(parseFountain('INT. STUDIO - DAY\n\nA camera rolls.'));
    const line = [...source.printable.keys()].at(-1)!;
    const id = anchorShot(doc, scope, source, [line], () => false, { title: 'Camera' });
    const map = doc.getMap('shotFields');
    map.set(key([scope, id, 'lensMm', 'bad-value']), { v: Number.MAX_VALUE, t: [0, 0], w: 'test' });
    doc.getArray(textRoot('shotNotes', scope, id)).push(['wrong shared type']);

    const projected = projectShots(doc, scope, source);
    expect(projected.warnings).toBeGreaterThanOrEqual(2);
    expect(publicShots(projected.shots, 'Studio').shots).toEqual([
      expect.objectContaining({ title: 'Camera', lensMm: null, notes: '' }),
    ]);
    const before = Y.encodeStateAsUpdate(doc);
    expect(() => writeFields(doc, scope, [
      ['shotFields', id, 'title', 'Changed'],
      ['shotFields', id, 'estimatedMinutes', Number.MAX_VALUE],
    ])).toThrow('Invalid production field');
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
    expect(() => parseShots({ version: 1, shots: 'a list was expected' })).toThrow(/Invalid or oversized portable shot list/);
  } finally {
    doc.destroy();
  }
});
