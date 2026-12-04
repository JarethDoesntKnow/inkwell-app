import { describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import { installSharedModules } from '@inkwell/shared/modules';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import {
  anchorShot, collectShots, compare, positionBetween, projectShots, restoreShots, shotSources, writeFields,
} from '@inkwell/shared/modules/shot-list';

installSharedModules();

describe('shot duplication and merge fractional position allocation (Item 7)', () => {
  test('duplicating a shot assigns a fresh position directly after the original', () => {
    const script = parseFountain('INT. LAB - DAY\n\nAction one.\n\nAction two.');
    const source = shotSources(script);
    const lineId = source.scenes[0].lineIds[1];
    const doc = new Y.Doc();
    try {
      const s1 = anchorShot(doc, 'd1', source, [lineId], () => false, { title: 'Master' });
      const s2 = anchorShot(doc, 'd1', source, [lineId], () => false, { title: 'Close' });
      const snap = collectShots({ project: doc, docId: 'd1', script }, false)!;

      // Duplicate s1 while s2 already sits after s1: duplicate must land strictly between s1 and s2.
      const dupId = restoreShots({ project: doc, docId: 'd1', script }, snap, 'merge', {
        onlyShot: s1,
        preserveSourceIds: true,
      })!;
      const after = projectShots(doc, 'd1', source).active;
      expect(after.map(s => s.id)).toEqual([s1, dupId, s2]);
      expect(compare(after[0].position, after[1].position)).toBeLessThan(0);
      expect(compare(after[1].position, after[2].position)).toBeLessThan(0);

      // Reordering a third shot between s1 and dupId succeeds without position collision.
      const between = positionBetween(after[0].position, after[1].position);
      writeFields(doc, 'd1', [['shotFields', s2, 'position', between]]);
      const reordered = projectShots(doc, 'd1', source).active;
      expect(reordered.map(s => s.id)).toEqual([s1, s2, dupId]);
    } finally {
      doc.destroy();
    }
  });

  test('merging shots from another script avoids colliding with existing scene positions', () => {
    const scriptA = parseFountain('INT. HALL - DAY\n\nWalks in.');
    const scriptB = parseFountain('INT. HALL - DAY\n\nWalks in.');
    const docA = new Y.Doc();
    const docB = new Y.Doc();
    try {
      const srcA = shotSources(scriptA);
      const srcB = shotSources(scriptB);
      anchorShot(docA, 'docA', srcA, [srcA.scenes[0].lineIds[1]], () => false, { title: 'Existing' });
      anchorShot(docB, 'docB', srcB, [srcB.scenes[0].lineIds[1]], () => false, { title: 'Incoming' });
      const snapB = collectShots({ project: docB, docId: 'docB', script: scriptB }, false)!;

      restoreShots({ project: docA, docId: 'docA', script: scriptA, inPlace: true }, snapB, 'merge');
      const merged = projectShots(docA, 'docA', srcA).active;
      expect(merged).toHaveLength(2);
      expect(new Set(merged.map(s => s.position)).size).toBe(2);
      expect(() => positionBetween(merged[0].position, merged[1].position)).not.toThrow();
    } finally {
      docA.destroy();
      docB.destroy();
    }
  });
});
