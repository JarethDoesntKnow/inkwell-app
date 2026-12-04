import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { collectCarried, extractCarried, restoreCarried } from '@inkwell/shared/kernel';
import { addManualItem, readSceneRecords, setSceneNotes } from '@inkwell/shared/modules/breakdown';
import { importFile, parseFountain, writeFdx, writeJson } from '@inkwell/shared/modules/transfer';
import {
  anchorShot, productionText, projectShots, shotSources, shotsPdf, writeFields,
} from '@inkwell/shared/modules/shot-list';
import {
  createFrame, makeRecoveryGroups, projectStoryboard, setFrameDeleted, storyboardPdf,
} from '@inkwell/shared/modules/storyboard';

const numRuns = Number(process.env.FUZZ_RUNS) || 150;
const seed = process.env.FUZZ_SEED ? Number(process.env.FUZZ_SEED) : 91731;
const check = <T extends unknown[]>(property: fc.IProperty<T>) => fc.assert(property, { numRuns, seed });

const fontDir = join(import.meta.dirname, '..', 'fonts');
const fontCache = new Map<string, Uint8Array>();
const loadFont = (file: string): Uint8Array => {
  let bytes = fontCache.get(file);
  if (!bytes) {
    bytes = new Uint8Array(readFileSync(join(fontDir, file)));
    fontCache.set(file, bytes);
  }
  return bytes;
};

function extractPdfText(bytes: Uint8Array): string {
  return execFileSync('pdftotext', ['-raw', '-', '-'], { input: Buffer.from(bytes), encoding: 'utf8' });
}

function twoLineFixture() {
  const script = parseFountain('INT. STUDIO - DAY\n\nAlpha beat.\n\nBeta beat.');
  const source = shotSources(script);
  const lines = [...source.printable.keys()].slice(1);
  return { script, source, lines };
}

const shortTextArb = fc.stringOf(
  fc.constantFrom(...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 -_.!'),
  { minLength: 1, maxLength: 24 },
);

const shotSpecArb = fc.record({
  kind: fc.constantFrom('active', 'deleted', 'removed-source', 'incomplete-register', 'text-only-orphan'),
  title: shortTextArb,
  notes: shortTextArb,
  minutes: fc.option(fc.integer({ min: 1, max: 60 }), { nil: null }),
});

const frameSpecArb = fc.record({
  kind: fc.constantFrom('active', 'deleted', 'missing-shot', 'incomplete-register', 'caption-only-orphan', 'alt-only-orphan', 'both-text-orphan'),
  caption: shortTextArb,
  alt: shortTextArb,
  hasAsset: fc.boolean(),
});

function shotSignature(shot: ReturnType<typeof projectShots>['shots'][number]) {
  return {
    active: shot.active,
    deleted: shot.deleted,
    incomplete: shot.incomplete,
    unresolved: shot.unresolved,
    title: shot.title,
    notes: shot.notes,
    estimatedMinutes: shot.estimatedMinutes,
  };
}

function frameSignature(frame: ReturnType<typeof projectStoryboard>['frames'][number]) {
  return {
    active: frame.active,
    deleted: frame.deleted,
    incomplete: frame.incomplete,
    ownerStatus: frame.ownerStatus,
    assetId: frame.assetId,
    caption: frame.caption,
    alt: frame.alt,
  };
}

const sortSigs = <T>(items: T[]) => [...items].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

describe('portable projection completeness (SB19 & SB20)', () => {
  test('SB19 property: any projected storyboard and shot-list state (active + recovery + text-only orphans) round-trips through JSON, FDX, and in-place replace', () => check(fc.property(
    fc.array(shotSpecArb, { minLength: 1, maxLength: 5 }),
    fc.array(frameSpecArb, { minLength: 1, maxLength: 6 }),
    fc.constantFrom('json', 'fdx', 'replace'),
    (shotSpecs, frameSpecs, path) => {
      const { script, source, lines } = twoLineFixture();
      const doc = new Y.Doc();
      const createdShots: { id: string; active: boolean }[] = [];

      for (const spec of shotSpecs) {
        if (spec.kind === 'active' || spec.kind === 'deleted' || spec.kind === 'removed-source') {
          const lineId = spec.kind === 'removed-source' ? lines[1] : lines[0];
          const id = anchorShot(doc, 'doc-1', source, [lineId], () => false, { title: spec.title });
          if (spec.minutes !== null) writeFields(doc, 'doc-1', [['shotFields', id, 'estimatedMinutes', spec.minutes]]);
          if (spec.kind === 'deleted') writeFields(doc, 'doc-1', [['shotFields', id, 'deleted', true]]);
          productionText(doc, 'shotNotes', 'doc-1', id)!.insert(0, spec.notes);
          createdShots.push({ id, active: spec.kind === 'active' });
        } else if (spec.kind === 'incomplete-register') {
          const id = crypto.randomUUID();
          writeFields(doc, 'doc-1', [['shotFields', id, 'title', spec.title]]);
          productionText(doc, 'shotNotes', 'doc-1', id)!.insert(0, spec.notes);
          createdShots.push({ id, active: false });
        } else {
          const id = crypto.randomUUID();
          productionText(doc, 'shotNotes', 'doc-1', id)!.insert(0, spec.notes);
          createdShots.push({ id, active: false });
        }
      }

      const activeShots = createdShots.filter(s => s.active);
      for (const spec of frameSpecs) {
        const assetId = spec.hasAsset ? crypto.randomUUID() : null;
        if ((spec.kind === 'active' || spec.kind === 'deleted') && activeShots.length > 0) {
          const owner = activeShots[0].id;
          const id = createFrame(doc, 'doc-1', owner, { assetId, caption: spec.caption, alt: spec.alt });
          if (spec.kind === 'deleted') setFrameDeleted(doc, 'doc-1', id, true);
        } else if (spec.kind === 'missing-shot') {
          const id = crypto.randomUUID();
          writeFields(doc, 'doc-1', [
            ['frameFields', id, 'exists', true],
            ['frameFields', id, 'deleted', false],
            ['frameFields', id, 'shotId', crypto.randomUUID()],
            ['frameFields', id, 'position', 'a0'],
            ['frameFields', id, 'assetId', assetId],
          ]);
          productionText(doc, 'frameCaption', 'doc-1', id)!.insert(0, spec.caption);
          productionText(doc, 'frameAlt', 'doc-1', id)!.insert(0, spec.alt);
        } else if (spec.kind === 'incomplete-register') {
          const id = crypto.randomUUID();
          writeFields(doc, 'doc-1', [['frameFields', id, 'assetId', assetId]]);
          productionText(doc, 'frameCaption', 'doc-1', id)!.insert(0, spec.caption);
        } else if (spec.kind === 'caption-only-orphan') {
          const id = crypto.randomUUID();
          productionText(doc, 'frameCaption', 'doc-1', id)!.insert(0, spec.caption);
        } else if (spec.kind === 'alt-only-orphan') {
          const id = crypto.randomUUID();
          productionText(doc, 'frameAlt', 'doc-1', id)!.insert(0, spec.alt);
        } else {
          const id = crypto.randomUUID();
          productionText(doc, 'frameCaption', 'doc-1', id)!.insert(0, spec.caption);
          productionText(doc, 'frameAlt', 'doc-1', id)!.insert(0, spec.alt);
        }
      }

      // Remove line[1] from the working script if any shot targeted removed-source.
      const hasRemovedSource = shotSpecs.some(s => s.kind === 'removed-source');
      const liveScript = hasRemovedSource
        ? { ...script, blocks: script.blocks.filter(b => b.id !== lines[1]) }
        : script;
      const liveSource = shotSources(liveScript);
      const before = projectStoryboard(doc, 'doc-1', liveSource);

      const target = path === 'replace' ? doc : new Y.Doc();
      const targetDocId = path === 'replace' ? 'doc-1' : 'doc-2';
      let afterScript = liveScript;

      if (path === 'replace') {
        const snapshot = collectCarried({ project: doc, docId: 'doc-1', script: liveScript }, true);
        const values = extractCarried(structuredClone(snapshot));
        restoreCarried({ project: doc, docId: 'doc-1', script: liveScript, inPlace: true }, values, 'replace');
      } else {
        const carried = collectCarried({ project: doc, docId: 'doc-1', script: liveScript });
        const wire = path === 'json' ? writeJson(carried) : writeFdx(carried);
        afterScript = importFile(`roundtrip.${path}`, new TextEncoder().encode(wire));
        const values = extractCarried(afterScript);
        restoreCarried({ project: target, docId: targetDocId, script: afterScript }, values, 'merge');
      }

      const after = projectStoryboard(target, targetDocId, shotSources(afterScript));
      expect(sortSigs(after.activeShots.map(shotSignature))).toEqual(sortSigs(before.activeShots.map(shotSignature)));
      expect(sortSigs(after.recoveryShots.map(shotSignature))).toEqual(sortSigs(before.recoveryShots.map(shotSignature)));
      expect(sortSigs(after.active.map(frameSignature))).toEqual(sortSigs(before.active.map(frameSignature)));
      expect(sortSigs(after.recovery.map(frameSignature))).toEqual(sortSigs(before.recovery.map(frameSignature)));

      doc.destroy();
      if (target !== doc) target.destroy();
    },
  )));

  test('SB20 property: restoring an export where any module had zero records clears records added since across every contributor', () => check(fc.property(
    fc.boolean(),
    fc.boolean(),
    fc.boolean(),
    fc.constantFrom('json', 'fdx'),
    (hadBreakdown, hadShots, hadFrames, format) => {
      const { script, source, lines } = twoLineFixture();
      const sceneId = script.blocks[0].id;
      const doc = new Y.Doc();

      if (hadBreakdown) {
        addManualItem(doc, 'doc-1', sceneId, { category: 'props', name: 'Initial Prop' });
        setSceneNotes(doc, 'doc-1', sceneId, 'Initial note');
      }
      let initialShot: string | null = null;
      if (hadShots) {
        initialShot = anchorShot(doc, 'doc-1', source, [lines[0]], () => false, { title: 'Initial Shot' });
        if (hadFrames) {
          createFrame(doc, 'doc-1', initialShot, { caption: 'Initial frame' });
        }
      }

      // Export backup with default (non-replace) collection — empty modules must still emit explicit empty blocks.
      const carried = collectCarried({ project: doc, docId: 'doc-1', script });
      const wire = format === 'json' ? writeJson(carried) : writeFdx(carried);

      // Mutate ALL three modules after the export.
      addManualItem(doc, 'doc-1', sceneId, { category: 'props', name: 'Added Later Prop' });
      setSceneNotes(doc, 'doc-1', sceneId, 'Added later note');
      const extraShot = anchorShot(doc, 'doc-1', source, [lines[1]], () => false, { title: 'Added Later Shot' });
      createFrame(doc, 'doc-1', extraShot, { caption: 'Added later frame' });

      // Restore backup in-place (mode='replace').
      const parsed = importFile(`backup.${format}`, new TextEncoder().encode(wire));
      const values = extractCarried(parsed);
      restoreCarried({ project: doc, docId: 'doc-1', script: parsed, inPlace: true }, values, 'replace');

      const afterSource = shotSources(parsed);
      const afterProj = projectStoryboard(doc, 'doc-1', afterSource);
      const afterRecords = readSceneRecords(doc, 'doc-1');
      const liveSceneId = parsed.blocks[0].id;

      expect(afterRecords[liveSceneId]?.items.map(i => i.name) ?? []).toEqual(hadBreakdown ? ['Initial Prop'] : []);
      expect(afterRecords[liveSceneId]?.notes ?? '').toBe(hadBreakdown ? 'Initial note' : '');
      expect(afterProj.shots.map(s => s.title)).toEqual(hadShots ? ['Initial Shot'] : []);
      expect(afterProj.frames.map(f => f.caption)).toEqual(hadShots && hadFrames ? ['Initial frame'] : []);

      doc.destroy();
    },
  )));

  test('SB20 property: self-restore preserves importedShotIds and importedFrameIds provenance so re-merging external export never duplicates', () => check(fc.property(
    shortTextArb,
    shortTextArb,
    fc.constantFrom('json', 'fdx'),
    (shotTitle, frameCaption, format) => {
      const { script, source, lines } = twoLineFixture();
      const externalDoc = new Y.Doc();
      const extShot = anchorShot(externalDoc, 'ext-doc', source, [lines[0]], () => false, { title: shotTitle });
      createFrame(externalDoc, 'ext-doc', extShot, { caption: frameCaption });
      const extWire = format === 'json'
        ? writeJson(collectCarried({ project: externalDoc, docId: 'ext-doc', script }))
        : writeFdx(collectCarried({ project: externalDoc, docId: 'ext-doc', script }));

      // Merge external file into target script.
      const targetDoc = new Y.Doc();
      const firstImport = importFile(`ext.${format}`, new TextEncoder().encode(extWire));
      restoreCarried({ project: targetDoc, docId: 'target', script: firstImport, inPlace: true }, extractCarried(firstImport), 'merge');
      expect(projectStoryboard(targetDoc, 'target', shotSources(firstImport)).active).toHaveLength(1);

      // Export backup of target script, then self-restore (replace).
      const selfBackup = collectCarried({ project: targetDoc, docId: 'target', script: firstImport });
      const backupWire = writeJson(selfBackup);
      const parsedBackup = importFile('self-backup.json', new TextEncoder().encode(backupWire));
      restoreCarried({ project: targetDoc, docId: 'target', script: parsedBackup, inPlace: true }, extractCarried(parsedBackup), 'replace');

      // Re-merge the exact original external file -> must remain idempotent (no duplicate shot or frame).
      const secondImport = importFile(`ext.${format}`, new TextEncoder().encode(extWire));
      restoreCarried({ project: targetDoc, docId: 'target', script: secondImport, inPlace: true }, extractCarried(secondImport), 'merge');

      const finalProj = projectStoryboard(targetDoc, 'target', shotSources(secondImport));
      expect(finalProj.shots).toHaveLength(1);
      expect(finalProj.frames).toHaveLength(1);

      externalDoc.destroy();
      targetDoc.destroy();
    },
  )));

  test('recovery PDF summaries count active items separately from recovery and distinguish pending uploads from blank frames', async () => {
    await fc.assert(fc.asyncProperty(
      fc.integer({ min: 0, max: 2 }),
      fc.integer({ min: 0, max: 2 }),
      fc.integer({ min: 1, max: 2 }),
      fc.boolean(),
      async (blankCount, pendingCount, recoveryCount, pendingRecovery) => {
        const { script, source, lines } = twoLineFixture();
        const doc = new Y.Doc();
        const activeShot = anchorShot(doc, 'd', source, [lines[0]], () => false, { title: 'Active Shot' });
        const deletedShot = anchorShot(doc, 'd', source, [lines[1]], () => false, { title: 'Deleted Shot' });
        writeFields(doc, 'd', [['shotFields', deletedShot, 'deleted', true]]);

        for (let i = 0; i < blankCount; i++) {
          createFrame(doc, 'd', activeShot, { caption: `Blank ${i}` });
        }
        const pendingIds = new Set<string>();
        for (let i = 0; i < pendingCount; i++) {
          const fid = createFrame(doc, 'd', activeShot, { caption: `Pending ${i}` });
          pendingIds.add(fid);
        }
        for (let i = 0; i < recoveryCount; i++) {
          const orphanId = crypto.randomUUID();
          productionText(doc, 'frameCaption', 'd', orphanId)!.insert(0, `Orphan ${i}`);
          if (pendingRecovery) pendingIds.add(orphanId);
        }

        const proj = projectStoryboard(doc, 'd', source);
        const shotById = new Map(proj.shots.map(s => [s.id, s]));
        const groupsWithRecovery = [...proj.groups, ...makeRecoveryGroups(proj.recovery, shotById)];

        const boardPdfText = extractPdfText(await storyboardPdf(groupsWithRecovery, 'Board', loadFont, {
          pendingFrames: pendingIds,
          filters: 'Including recovery frames',
        }));
        const expectedActiveFrames = blankCount + pendingCount;
        const expectedEmpty = expectedActiveFrames === 0 ? '1 empty shot' : '0 empty shots';
        const expectedParts = [
          '1 shot',
          expectedActiveFrames === 1 ? '1 frame' : `${expectedActiveFrames} frames`,
          `${blankCount} blank`,
          ...(pendingCount > 0 ? [`${pendingCount} pending`] : []),
          expectedEmpty,
          `${recoveryCount} recovery`,
          ...(pendingRecovery ? [`${recoveryCount} pending in recovery`] : []),
        ];
        expect(boardPdfText).toContain(expectedParts.join(' / '));
        if (pendingCount > 0 || pendingRecovery) expect(boardPdfText).toContain('Pending upload');

        const shotPdfText = extractPdfText(await shotsPdf(proj.shots, 'Shots', loadFont, {
          filters: 'Including recovery shots',
        }));
        expect(shotPdfText).toContain('1 shot / 0 min / 1 unestimated / 1 recovery');

        doc.destroy();
      },
    ), { numRuns: Math.min(numRuns, 24), seed });
  });
});
