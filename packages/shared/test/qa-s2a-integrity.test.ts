import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import { allLines } from '@inkwell/shared/kernel';
import { installSharedModules } from '@inkwell/shared/modules';
import { parseFdx, parseFountain, writeFdx } from '@inkwell/shared/modules/transfer';
import {
  anchorShot, collectShots, projectShots, publicShots, restoreShots,
  reviewShot, shotSources, shotsCsv, shotsPdf, writeFields,
} from '@inkwell/shared/modules/shot-list';

installSharedModules();

const fontDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'fonts');
const loadFont = (file: string) => new Uint8Array(readFileSync(join(fontDir, file)));

function extractPdf(bytes: Uint8Array) {
  return execFileSync('pdftotext', ['-raw', '-', '-'], { input: Buffer.from(bytes), encoding: 'utf8' });
}

describe('qa-s2a PDF and CSV integrity (S11/S12)', () => {
  test('S12 PDF handles control characters, combining marks, CJK, Cyrillic, Greek, and missing glyphs without throwing', async () => {
    const script = parseFountain('INT. CAFÉ 東京 - DAY\n\nAction line.');
    const source = shotSources(script);
    const doc = new Y.Doc();
    try {
      const id = anchorShot(doc, 'd1', source, [source.scenes[0].lineIds[1]], () => false, { title: 'Shot\tαβγ\u0007' });
      const notes = 'Tab:\there | Bell:\u0007 | Null:\u0000 | Greek:Ελληνικά | Cyrillic:Кириллица | CJK:日本語한국어 | Arabic:مرحبا | Emoji:🎬';
      doc.getText('shotNotes:["d1","' + id + '"]').insert(0, notes);
      writeFields(doc, 'd1', [
        ['shotFields', id, 'estimatedMinutes', 0],
        ['shotFields', id, 'equipment.camera', 'Cam\tA'],
      ]);
      const { active } = projectShots(doc, 'd1', source);
      const bytes = await shotsPdf(active, 'Title 東京', loadFont);
      const text = extractPdf(bytes);
      expect(text).toContain('Title 東京');
      expect(text).toContain('Ελληνικά');
      expect(text).toContain('Кириллица');
      expect(text).toContain('日本語한국어');
      expect(text).toContain('[U+1F3AC]');
      expect(text).toContain('Warning: Unsupported characters');
      // Zero minutes must not be reported as Unknown.
      expect(text).toContain('0 min / 0 unestimated');
      expect(text).not.toContain('Unknown');
    } finally { doc.destroy(); }
  });

  test('S12 PDF preserves a long Unicode script title without silent truncation', async () => {
    const script = parseFountain('INT. ROOM - DAY\n\nAction line.');
    const source = shotSources(script);
    const doc = new Y.Doc();
    try {
      anchorShot(doc, 'd1', source, [source.scenes[0].lineIds[1]], () => false, { title: 'Master' });
      const { active } = projectShots(doc, 'd1', source);
      const longTitle = 'A Very Long Feature Screenplay Title About Extraordinary Cinematography Across Multiple Continents And Languages 東京 카메라 ENDMARKER';
      const bytes = await shotsPdf(active, longTitle, loadFont);
      const text = extractPdf(bytes);
      expect(text, 'long script title should wrap rather than silently truncate at line 1').toContain('ENDMARKER');
    } finally { doc.destroy(); }
  });

  test('S12 PDF uses singular "1 shot" when there is exactly one shot', async () => {
    const script = parseFountain('INT. ROOM - DAY\n\nAction line.');
    const source = shotSources(script);
    const doc = new Y.Doc();
    try {
      anchorShot(doc, 'd1', source, [source.scenes[0].lineIds[1]], () => false, { title: 'Solo' });
      const { active } = projectShots(doc, 'd1', source);
      const text = extractPdf(await shotsPdf(active, 'Solo Script', loadFont));
      expect(text).toMatch(/^1 shot \//m);
    } finally { doc.destroy(); }
  });

  test('S11 CSV, PDF, and public share agree on 0 minutes vs unknown and omit deleted/recovery shots', async () => {
    const script = parseFountain('INT. ONE - DAY\n\nLine one.\n\nINT. TWO - NIGHT\n\nLine two.\n\nINT. THREE - DAWN\n\nLine three.');
    const source = shotSources(script);
    const doc = new Y.Doc();
    try {
      const s1 = anchorShot(doc, 'd1', source, [source.scenes[0].lineIds[1]], () => false, { title: 'Zero min' });
      const s2 = anchorShot(doc, 'd1', source, [source.scenes[1].lineIds[1]], () => false, { title: 'Unknown min' });
      const s3 = anchorShot(doc, 'd1', source, [source.scenes[2].lineIds[1]], () => false, { title: 'Deleted shot' });
      writeFields(doc, 'd1', [
        ['shotFields', s1, 'estimatedMinutes', 0],
        ['shotFields', s3, 'deleted', true],
      ]);
      // Mark scene 2 heading as cut (all runs deleted).
      for (const line of allLines(script)) {
        if (line.id === source.scenes[1].id) line.runs.forEach(r => { r.del = true; });
      }
      const after = projectShots(doc, 'd1', shotSources(script));
      expect(after.active.map(s => s.id)).toEqual([s1]);
      expect(after.recovery.map(s => s.id).sort()).toEqual([s2, s3].sort());

      const pub = publicShots(after.active, 'Agreement');
      const csvActive = shotsCsv(after.active, 'Agreement');
      const csvAll = shotsCsv(after.shots, 'Agreement');
      const pdfText = extractPdf(await shotsPdf(after.active, 'Agreement', loadFont));

      expect(pub.shots.map(s => s.title)).toEqual(['Zero min']);
      expect(pub.minutes).toBe(0);
      expect(pub.unknown).toBe(0);
      expect(csvActive).toContain('Zero min');
      expect(csvActive).not.toContain('Unknown min');
      expect(csvActive).not.toContain('Deleted shot');
      expect(csvAll).toContain('Unknown min');
      expect(csvAll).toContain('Deleted shot');
      expect(pdfText).toContain('Zero min');
      expect(pdfText).not.toContain('Unknown min');
      expect(pdfText).not.toContain('Deleted shot');
    } finally { doc.destroy(); }
  });
});

describe('qa-s2a FDX/portable identity and review baseline (S1/S2/S3/S4/S9)', () => {
  test('S1/S2/S3 FDX round-trip preserves identical-text disambiguation, review baseline text, and omitted scene heading', () => {
    const script = parseFountain('INT. HALL - DAY\n\nSame action.\n\nSame action.\n\nINT. ROOF - NIGHT\n\nWind blows.');
    const source = shotSources(script);
    const [, firstLine, secondLine] = source.scenes[0].lineIds;
    const doc = new Y.Doc();
    try {
      const s1 = anchorShot(doc, 'd1', source, [secondLine], () => false, { title: 'Second identical line' });
      const s2 = anchorShot(doc, 'd1', source, [source.scenes[1].lineIds[1]], () => false, { title: 'Roof shot' });
      // Edit the covered line so review flags it with baseline before/after text.
      for (const line of allLines(script)) {
        if (line.id === secondLine) line.runs = [{ text: 'Same action, changed.' }];
        if (line.id === source.scenes[1].id) line.omitted = true;
      }
      const before = projectShots(doc, 'd1', shotSources(script));
      const flagged = before.shots.find(s => s.id === s1)!;
      expect(flagged.flags).toContain('line-edited');
      expect(flagged.changedLines[0]?.before).toBe('Same action.');
      expect(flagged.changedLines[0]?.after).toBe('Same action, changed.');
      expect(before.shots.find(s => s.id === s2)!.active).toBe(false);

      // Round-trip through FDX into a new doc and verify baseline and omission state survive.
      const snapshot = collectShots({ project: doc, docId: 'd1', script }, false)!;
      script.meta.shotList = snapshot;
      const fdx = writeFdx(script);
      const reparsed = parseFdx(fdx);
      const target = new Y.Doc();
      try {
        restoreShots({ project: target, docId: 'd2', script: reparsed }, reparsed.meta.shotList as typeof snapshot, 'replace');
        const after = projectShots(target, 'd2', shotSources(reparsed));
        const restored1 = after.shots.find(s => s.title === 'Second identical line')!;
        const restored2 = after.shots.find(s => s.title === 'Roof shot')!;
        expect(restored1.active).toBe(true);
        expect(restored1.flags).toContain('line-edited');
        expect(restored1.changedLines[0]?.before).toBe('Same action.');
        expect(restored1.changedLines[0]?.after).toBe('Same action, changed.');
        expect(restored2.active).toBe(false);
        // Un-omitting scene 2 restores the heading and makes s2 active again.
        for (const line of allLines(reparsed)) if (line.omitted) line.omitted = false;
        const unomitted = projectShots(target, 'd2', shotSources(reparsed));
        expect(unomitted.active.map(s => s.title).sort()).toEqual(['Roof shot', 'Second identical line']);
      } finally { target.destroy(); }
    } finally { doc.destroy(); }
  });

  test('S3 reviewShot acknowledges only the displayed source snapshot, leaving newer unseen edits flagged', () => {
    const script = parseFountain('INT. OFFICE - DAY\n\nOriginal line.');
    const displayed = shotSources(script);
    const lineId = displayed.scenes[0].lineIds[1];
    const doc = new Y.Doc();
    try {
      const id = anchorShot(doc, 'd1', displayed, [lineId], () => false, { title: 'Desk' });
      // Edit #1 (displayed to reviewer).
      for (const line of allLines(script)) if (line.id === lineId) line.runs = [{ text: 'Edit one.' }];
      const seenSources = shotSources(script);
      const seenShot = projectShots(doc, 'd1', seenSources).shots[0];
      expect(seenShot.flags).toContain('line-edited');
      // Edit #2 arrives concurrently after reviewer saw Edit #1.
      for (const line of allLines(script)) if (line.id === lineId) line.runs = [{ text: 'Edit two.' }];
      // Reviewer acknowledges what they displayed (Edit #1).
      reviewShot(doc, 'd1', seenShot, seenSources);
      const latest = projectShots(doc, 'd1', shotSources(script)).shots[0];
      expect(latest.id).toBe(id);
      expect(latest.flags).toContain('line-edited');
      expect(latest.changedLines[0]?.before).toBe('Edit one.');
      expect(latest.changedLines[0]?.after).toBe('Edit two.');
    } finally { doc.destroy(); }
  });
});
