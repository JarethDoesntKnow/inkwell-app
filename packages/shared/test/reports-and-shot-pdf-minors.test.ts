import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import { allLines, isSceneGone } from '@inkwell/shared/kernel';
import { installSharedModules } from '@inkwell/shared/modules';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { computeStats, locationsBreakdown } from '@inkwell/shared/modules/reports';
import { anchorShot, positionBetween, projectShots, shotSources, shotsPdf, writeFields } from '@inkwell/shared/modules/shot-list';

installSharedModules();

const fontDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'fonts');
const loadFont = (file: string) => new Uint8Array(readFileSync(join(fontDir, file)));

function extractPdf(bytes: Uint8Array) {
  return execFileSync('pdftotext', ['-raw', '-', '-'], { input: Buffer.from(bytes), encoding: 'utf8' });
}

describe('reports module uses single isSceneGone definition', () => {
  test('excludes both omitted and revision-cut scenes from intExt, times, and locationsBreakdown', () => {
    const script = parseFountain([
      'INT. ACTIVE ROOM - DAY',
      '',
      'Alice enters.',
      '',
      'EXT. CUT ALLEY - NIGHT',
      '',
      'Bob runs.',
      '',
      'INT. OMITTED ATTIC - DUSK',
      '',
      'Dust settles.',
    ].join('\n'));

    const lines = [...allLines(script)];
    const cutHeading = lines.find(l => l.type === 'scene' && l.runs.some(r => r.text.includes('CUT ALLEY')))!;
    cutHeading.runs = cutHeading.runs.map(r => ({ ...r, del: true }));
    const omittedHeading = lines.find(l => l.type === 'scene' && l.runs.some(r => r.text.includes('OMITTED ATTIC')))!;
    omittedHeading.omitted = true;

    expect(isSceneGone(cutHeading)).toBe(true);
    expect(isSceneGone(omittedHeading)).toBe(true);

    const stats = computeStats(script);
    expect(stats.intExt).toEqual({ INT: 1 });
    expect(stats.times).toEqual({ DAY: 1 });

    const locations = locationsBreakdown(script);
    expect(locations.map(l => l.location)).toEqual(['ACTIVE ROOM']);
  });
});

describe('shot-list PDF reference image count pluralization', () => {
  test('renders singular "1 reference image" and plural "2 reference images"', async () => {
    const script = parseFountain('INT. LAB - DAY\n\nAction one.\n\nAction two.');
    const source = shotSources(script);
    const doc = new Y.Doc();
    try {
      const s1 = anchorShot(doc, 'd1', source, [source.scenes[0].lineIds[1]], () => false, { title: 'Single ref' });
      const s2 = anchorShot(doc, 'd1', source, [source.scenes[0].lineIds[2]], () => false, { title: 'Two refs' });
      const p1 = positionBetween(null, null);
      const p2 = positionBetween(p1, null);
      writeFields(doc, 'd1', [
        ['shotImageFields', 'img1', 'exists', true],
        ['shotImageFields', 'img1', 'shotId', s1],
        ['shotImageFields', 'img1', 'assetId', '00000000-0000-4000-8000-000000000001'],
        ['shotImageFields', 'img1', 'position', p1],
        ['shotImageFields', 'img2', 'exists', true],
        ['shotImageFields', 'img2', 'shotId', s2],
        ['shotImageFields', 'img2', 'assetId', '00000000-0000-4000-8000-000000000002'],
        ['shotImageFields', 'img2', 'position', p1],
        ['shotImageFields', 'img3', 'exists', true],
        ['shotImageFields', 'img3', 'shotId', s2],
        ['shotImageFields', 'img3', 'assetId', '00000000-0000-4000-8000-000000000003'],
        ['shotImageFields', 'img3', 'position', p2],
      ]);
      const { active } = projectShots(doc, 'd1', source);
      const text = extractPdf(await shotsPdf(active, 'Refs Test', loadFont));
      expect(text).toContain('1 reference image');
      expect(text).not.toContain('1 reference images');
      expect(text).toContain('2 reference images');
    } finally {
      doc.destroy();
    }
  });
});
