import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import {
  collectCarried, extractCarried, mkLine, projectEntryDocId, projectRootDocId, restoreCarried,
} from '@inkwell/shared/kernel';
import { importFile, parseFountain, writeFdx, writeJson } from '@inkwell/shared/modules/transfer';
import {
  anchorShot, key, parseKey, positionBetween, productionText, shotSources, writeFields,
} from '@inkwell/shared/modules/shot-list';
import {
  collectStoryboard, createFrame, duplicateFrame, moveFrame, parseStoryboard, projectStoryboard,
  publicStoryboard, reorderFrames, restoreStoryboard, setFrameAsset, setFrameDeleted, setStoryboardTitle,
  storyboardMaps, storyboardPdf, summarizeStoryboard,
} from '@inkwell/shared/modules/storyboard';

// FUZZ_RUNS=1000 verification seeds: 91731, 1028467, 4109473, 8675309.
const numRuns = Number(process.env.FUZZ_RUNS) || 150;
const seed = process.env.FUZZ_SEED ? Number(process.env.FUZZ_SEED) : 91731;
const check = <T extends unknown[]>(property: fc.IProperty<T>) => fc.assert(property, { numRuns, seed });
const checkAsync = <T extends unknown[]>(property: fc.IAsyncProperty<T>) => fc.assert(property, { numRuns, seed });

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

const idArb = fc.oneof(
  fc.string({ minLength: 1, maxLength: 100 }),
  fc.constantFrom('|', '%5C', '雪', '__proto__', 'constructor', 'a:b', 'toString'),
);

function fixture() {
  const script = parseFountain('INT. TEST ROOM - DAY\n\nFirst beat.\n\nSecond beat.');
  const source = shotSources(script);
  const lines = [...source.printable.keys()].slice(1);
  return { script, source, lines };
}

function clone(doc: Y.Doc) {
  const result = new Y.Doc();
  Y.applyUpdate(result, Y.encodeStateAsUpdate(doc));
  return result;
}

describe('storyboard production invariants', () => {
  test('key parts round-trip and stay strictly isolated across scripts and projectScope (S7, SB1)', () => check(fc.property(
    idArb, idArb, idArb, idArb,
    (scope, shotId, frameId, other) => {
      const otherScope = other === scope ? scope + '-other' : other;
      expect(parseKey(key([scope, frameId, 'shotId', 'op']), 4)).toEqual([scope, frameId, 'shotId', 'op']);
      expect(projectEntryDocId('frameFields', key([scope, frameId, 'shotId', 'op']))).toBe(scope);
      expect(projectEntryDocId('storyboardFields', key([scope, scope, 'title', 'op']))).toBe(scope);
      expect(projectEntryDocId('importedFrameIds', key([scope, otherScope, 'frameFields', frameId]))).toBe(scope);
      expect(projectEntryDocId('importedLineIds', key([scope, frameId]))).toBe(scope);
      expect(projectRootDocId('frameCaption:' + key([scope, frameId]))).toBe(scope);
      expect(projectRootDocId('frameAlt:' + key([scope, frameId]))).toBe(scope);

      const doc = new Y.Doc();
      writeFields(doc, scope, [
        ['storyboardFields', scope, 'exists', true],
        ['storyboardFields', scope, 'title', 'Board A'],
        ['frameFields', frameId, 'exists', true],
        ['frameFields', frameId, 'shotId', shotId],
        ['frameFields', frameId, 'position', 'a0'],
      ]);
      expect(projectStoryboard(doc, scope, null).title).toBe('Board A');
      expect(projectStoryboard(doc, scope, null).frames.map(f => f.id)).toEqual([frameId]);
      expect(projectStoryboard(doc, otherScope, null).title).toBe('');
      expect(projectStoryboard(doc, otherScope, null).frames).toEqual([]);
      doc.destroy();
    },
  )));

  test('script and shot lifecycle transitions preserve frame identity, captions, assets, inherited flags and recovery (SB4, SB6)', () => check(fc.property(
    fc.array(
      fc.constantFrom('whitespace', 'note', 'strike', 'edit', 'removeLine', 'restoreLine', 'omitScene', 'cutScene', 'deleteShot', 'restoreShot'),
      { minLength: 1, maxLength: 12 },
    ),
    fc.string({ minLength: 1, maxLength: 50 }),
    (actions, caption) => {
      const { script, source, lines } = fixture();
      const doc = new Y.Doc();
      const shotId = anchorShot(doc, 'd', source, [lines[0]], () => false, { title: 'Opening' });
      const assetId = crypto.randomUUID();
      const frameId = createFrame(doc, 'd', shotId, { assetId, caption, alt: 'Alt description' });

      const model = { linePresent: true, edited: false, omitted: false, cut: false, shotDeleted: false };
      let current = structuredClone(script);
      const head = current.blocks[0];
      const originalLine = structuredClone(current.blocks.find(b => b.id === lines[0])!);

      for (const action of actions) {
        if (head.kind !== 'line' || originalLine.kind !== 'line') throw new Error('Expected line fixture');
        const first = current.blocks.find(b => b.id === lines[0]);
        switch (action) {
          case 'note':
            current.blocks.splice(1, 0, mkLine('note', 'Director note', crypto.randomUUID()));
            break;
          case 'strike':
            if (first?.kind === 'line') first.runs.push({ text: ' struck', del: true });
            break;
          case 'whitespace':
            if (first?.kind === 'line') first.runs = [{ text: model.edited ? '  Changed   beat. ' : ' First   beat. ' }];
            break;
          case 'edit':
            if (first?.kind === 'line') { first.runs = [{ text: 'Changed beat.' }]; model.edited = true; }
            break;
          case 'removeLine':
            current = { ...current, blocks: current.blocks.filter(b => b.id !== lines[0]) };
            model.linePresent = false;
            break;
          case 'restoreLine':
            if (!first) {
              current.blocks.splice(1, 0, structuredClone(originalLine));
              model.linePresent = true;
              model.edited = false;
            }
            break;
          case 'omitScene':
            model.omitted = !model.omitted;
            head.omitted = model.omitted;
            break;
          case 'cutScene':
            model.cut = !model.cut;
            for (const run of head.runs) run.del = model.cut;
            break;
          case 'deleteShot':
          case 'restoreShot':
            model.shotDeleted = action === 'deleteShot';
            writeFields(doc, 'd', [['shotFields', shotId, 'deleted', model.shotDeleted]]);
            break;
        }

        const proj = projectStoryboard(doc, 'd', shotSources(current));
        const frame = proj.frames.find(f => f.id === frameId)!;
        const shotActive = model.linePresent && !model.omitted && !model.cut && !model.shotDeleted;

        // Frame identity, caption, alt, assetId and deleted=false are NEVER overwritten by script/shot transitions.
        expect(frame).toMatchObject({
          id: frameId,
          shotId,
          assetId,
          caption,
          alt: 'Alt description',
          deleted: false,
          active: shotActive,
        });
        if (shotActive) {
          expect(frame.ownerStatus).toBe('active');
          expect(proj.active.map(f => f.id)).toEqual([frameId]);
          expect(proj.recovery).toEqual([]);
          expect(proj.groups[0].shot.flags.includes('line-edited')).toBe(model.edited);
        } else {
          expect(frame.ownerStatus).toBe(model.shotDeleted ? 'deleted-shot' : 'removed-source');
          expect(proj.active).toEqual([]);
          expect(proj.recovery.map(f => f.id)).toEqual([frameId]);
        }
      }
      doc.destroy();
    },
  )));

  test('3-client partitions converge under shuffled duplicate deliveries with single-group ownership and preserved captions (SB1, SB2, SB3)', () => check(fc.property(
    fc.string({ maxLength: 30 }),
    fc.boolean(),
    (boardTitle, reverse) => {
      const { source, lines } = fixture();
      const base = new Y.Doc();
      const shotA = anchorShot(base, 'd', source, [lines[0]], () => false, { title: 'Shot A' });
      const shotB = anchorShot(base, 'd', source, [lines[1]], () => false, { title: 'Shot B' });
      const sharedAsset = crypto.randomUUID();
      const sharedFrame = createFrame(base, 'd', shotA, { assetId: sharedAsset, caption: '' });

      const a = clone(base), b = clone(base), c = clone(base);
      // Client A: sets board title, moves sharedFrame to shotB, creates frameA, types caption 'a'.
      setStoryboardTitle(a, 'd', boardTitle);
      moveFrame(a, 'd', sharedFrame, shotB, null, null);
      const frameA = createFrame(a, 'd', shotA, { caption: 'Only A' });
      productionText(a, 'frameCaption', 'd', sharedFrame)!.insert(0, 'a');

      // Client B: concurrently moves sharedFrame back to shotA, replaces asset, creates frameB, types caption 'b'.
      const assetB = crypto.randomUUID();
      moveFrame(b, 'd', sharedFrame, shotA, null, null);
      setFrameAsset(b, 'd', sharedFrame, assetB);
      const frameB = createFrame(b, 'd', shotB, { caption: 'Only B' });
      productionText(b, 'frameCaption', 'd', sharedFrame)!.insert(0, 'b');

      // Client C: concurrently deletes a different frame (or creates frameC) and types caption 'c' + alt.
      const frameC = createFrame(c, 'd', shotA, { caption: 'Only C' });
      setFrameDeleted(c, 'd', frameC, true);
      productionText(c, 'frameCaption', 'd', sharedFrame)!.insert(0, 'c');
      productionText(c, 'frameAlt', 'd', sharedFrame)!.insert(0, 'alt-c');

      const updates = [a, b, c].map(doc => Y.encodeStateAsUpdate(doc, Y.encodeStateVector(base)));
      const replicas = [clone(base), clone(base)];
      for (const [index, copy] of replicas.entries()) {
        const order = Boolean(index) === reverse ? updates : [...updates].reverse();
        for (const update of order) {
          Y.applyUpdate(copy, update);
          Y.applyUpdate(copy, update); // duplicate delivery
        }
      }

      const [first, second] = replicas.map(doc => projectStoryboard(doc, 'd', source));
      expect(first).toEqual(second);
      expect(first.title).toBe(boardTitle.slice(0, 120));

      // Each frame appears in AT MOST ONE active group (single owner winner).
      const activeIds = first.groups.flatMap(g => g.frames.map(f => f.id));
      expect(new Set(activeIds).size).toBe(activeIds.length);
      expect(activeIds.filter(id => id === sharedFrame)).toHaveLength(1);
      expect(activeIds).toContain(frameA);
      expect(activeIds).toContain(frameB);
      expect(activeIds).not.toContain(frameC); // deleted frame stays in recovery, never resurrected
      expect(first.recovery.map(f => f.id)).toContain(frameC);

      // Concurrent caption characters and independent alt/asset writes survive.
      const mergedShared = first.frames.find(f => f.id === sharedFrame)!;
      expect(mergedShared.caption.split('').sort().join('')).toBe('abc');
      expect(mergedShared.alt).toBe('alt-c');
      expect(mergedShared.assetId).toBe(assetB);

      for (const doc of [base, a, b, c, ...replicas]) doc.destroy();
    },
  )));

  test('colliding fractional positions sort deterministically by stable ID, reorderFrames resolves collisions, and concurrent duplicates do not collide (SB3)', () => check(fc.property(
    fc.integer({ min: 3, max: 10 }),
    fc.integer({ min: 0, max: 9 }),
    fc.integer({ min: 0, max: 9 }),
    (count, rawFrom, rawTo) => {
      const { source, lines } = fixture();
      const doc = new Y.Doc();
      const shotId = anchorShot(doc, 'd', source, [lines[0]], () => false, { title: 'Order' });
      const ids = Array.from({ length: count }, () => createFrame(doc, 'd', shotId));
      // Force colliding positions across all frames.
      writeFields(doc, 'd', ids.map(id => ['frameFields', id, 'position', 'a0']));
      const ordered = projectStoryboard(doc, 'd', source).groups[0].frames;
      expect(ordered.map(f => f.id)).toEqual([...ids].sort());
      expect(ordered.map(f => f.ordinal)).toEqual(ids.map((_, idx) => idx + 1));

      // Reordering even when every frame shares the exact same colliding position succeeds and matches target order.
      const from = rawFrom % count;
      const to = rawTo % count;
      const expected = ordered.map(f => f.id);
      const [moved] = expected.splice(from, 1);
      expected.splice(to, 0, moved);
      reorderFrames(doc, 'd', ordered[from].id, shotId, to);
      const afterReorder = projectStoryboard(doc, 'd', source).groups[0].frames;
      expect(afterReorder.map(f => f.id)).toEqual(expected);

      // Duplicating even under tight/colliding positions succeeds without overwriting or colliding.
      const dup1 = duplicateFrame(doc, 'd', ids[0]);
      const dup2 = duplicateFrame(doc, 'd', ids[0]);
      const afterDup = projectStoryboard(doc, 'd', source).groups[0].frames;
      expect(new Set(afterDup.map(f => f.id)).size).toBe(count + 2);
      expect(afterDup.find(f => f.id === dup1)!.position).not.toBe(afterDup.find(f => f.id === dup2)!.position);

      // Equal bounds and over-length positions throw atomically without mutating state.
      const snapshotBefore = projectStoryboard(doc, 'd', source).groups[0].frames.map(f => [f.id, f.position]);
      expect(() => positionBetween('a0', 'a0')).toThrow();
      expect(() => writeFields(doc, 'd', [['frameFields', ids[0], 'position', 'a0' + 'z'.repeat(256)]])).toThrow();
      expect(projectStoryboard(doc, 'd', source).groups[0].frames.map(f => [f.id, f.position])).toEqual(snapshotBefore);

      doc.destroy();
    },
  )));

  test('repeated JSON merges of the same file are a no-op and live order survives delete+move+import (SB16)', () => check(fc.property(
    fc.array(fc.constantFrom('create', 'delete', 'reorder', 'duplicate'), { minLength: 3, maxLength: 14 }),
    fc.integer({ min: 2, max: 4 }),
    (ops, mergeCount) => {
      const { script, source, lines } = fixture();
      const doc = new Y.Doc();
      const shotId = anchorShot(doc, 'src', source, [lines[0]], () => false, { title: 'Order Shot' });
      let seq = 0;
      for (let i = 0; i < 3; i++) {
        createFrame(doc, 'src', shotId, { caption: `F${++seq}` });
      }
      for (const op of ops) {
        const live = projectStoryboard(doc, 'src', source).groups[0].frames;
        if (op === 'create') {
          createFrame(doc, 'src', shotId, { caption: `F${++seq}` });
        } else if (op === 'delete' && live.length > 2) {
          setFrameDeleted(doc, 'src', live[Math.floor(live.length / 2)].id, true);
        } else if (op === 'reorder' && live.length >= 2) {
          reorderFrames(doc, 'src', live[live.length - 1].id, shotId, Math.floor(live.length / 2));
        } else if (op === 'duplicate' && live.length >= 1) {
          duplicateFrame(doc, 'src', live[0].id);
        }
      }

      const expectedOrder = projectStoryboard(doc, 'src', source).groups[0].frames.map(f => f.caption);
      const expectedRecoveryCount = projectStoryboard(doc, 'src', source).recovery.length;
      const carried = collectCarried({ project: doc, docId: 'src', script });
      const jsonBytes = new TextEncoder().encode(writeJson(carried));

      // First import as a new script (inPlace: false).
      const target = new Y.Doc();
      const firstScript = importFile('board.json', jsonBytes);
      restoreCarried({ project: target, docId: 'dst', script: firstScript }, extractCarried(firstScript), 'merge');
      const afterFirst = projectStoryboard(target, 'dst', shotSources(firstScript));
      expect(afterFirst.groups[0].frames.map(f => f.caption)).toEqual(expectedOrder);
      expect(afterFirst.recovery).toHaveLength(expectedRecoveryCount);

      const snapshotActiveIds = afterFirst.active.map(f => f.id);
      const snapshotRecoveryIds = afterFirst.recovery.map(f => f.id);
      const snapshotShotIds = afterFirst.shots.map(s => s.id);

      // Repeated in-place merges of the exact same file must be a strict no-op.
      for (let i = 0; i < mergeCount; i++) {
        const reimported = importFile('board.json', jsonBytes);
        restoreCarried({ project: target, docId: 'dst', script: reimported, inPlace: true }, extractCarried(reimported), 'merge');
        const afterRepeat = projectStoryboard(target, 'dst', shotSources(reimported));
        expect(afterRepeat.shots.map(s => s.id)).toEqual(snapshotShotIds);
        expect(afterRepeat.active.map(f => f.id)).toEqual(snapshotActiveIds);
        expect(afterRepeat.recovery.map(f => f.id)).toEqual(snapshotRecoveryIds);
        expect(afterRepeat.groups[0].frames.map(f => f.caption)).toEqual(expectedOrder);
      }

      doc.destroy();
      target.destroy();
    },
  )));

  test('hostile live data and wrong shared types never crash projection, share DTO or PDF (SB7)', () => checkAsync(fc.asyncProperty(
    fc.jsonValue(),
    fc.double(),
    async (json, clock) => {
      const { source, lines } = fixture();
      const doc = new Y.Doc();
      const shotId = anchorShot(doc, 'd', source, [lines[0]], () => false, { title: 'Safe Shot' });
      const validId = createFrame(doc, 'd', shotId, { caption: 'Verified caption', alt: 'Verified alt' });
      const hostileId = crypto.randomUUID();

      for (const name of storyboardMaps) {
        const map = doc.getMap(name);
        map.set('broken-key', json);
        map.set(key(['d', validId, 'position', 'bad-clock']), { v: json, t: [clock, -1], w: 'bad' });
        map.set(key(['d', hostileId, 'assetId', 'bad-asset']), { v: 'not-a-uuid', t: [Date.now(), 1], w: 'w' });
        map.set(key(['d', validId, 'shotId', 'nested-ymap']), new Y.Map());
      }
      // Wrong top-level shared type for a hostile frame's caption/alt.
      doc.getArray('frameCaption:' + key(['d', hostileId])).push([json]);
      doc.getArray('frameAlt:' + key(['d', hostileId])).push([json]);

      const proj = projectStoryboard(doc, 'd', source);
      expect(proj.warnings).toBeGreaterThan(0);
      expect(proj.active.find(f => f.id === validId)?.caption).toBe('Verified caption');

      const pub = publicStoryboard(proj, 'Fallback');
      expect(pub.groups[0].frames.find(f => f.caption === 'Verified caption')).toBeDefined();
      expect(() => collectStoryboard({ project: doc, docId: 'd', script: fixture().script }, false)).toThrow(/invalid storyboard/i);

      // PDF generation on hostile/valid projection succeeds and outputs a valid PDF header.
      const pdfBytes = await storyboardPdf(proj.groups, pub.title, loadFont, { layout: 4 });
      expect(new TextDecoder().decode(pdfBytes.subarray(0, 5))).toBe('%PDF-');
      doc.destroy();
    },
  )));

  test('portable JSON and FDX round-trips preserve frames, order, captions, alt, assets and recovery without touching target data (SB8)', () => check(fc.property(
    fc.string({ maxLength: 60 }),
    fc.string({ maxLength: 40 }),
    fc.boolean(),
    (caption, alt, deleted) => {
      const { script, source, lines } = fixture();
      const doc = new Y.Doc(), target = new Y.Doc();
      const shotId = anchorShot(doc, 'src', source, [lines[0]], () => false, { title: 'Source Shot' });
      const assetId = crypto.randomUUID();
      setStoryboardTitle(doc, 'src', 'Source Board');
      const frameId = createFrame(doc, 'src', shotId, { assetId, caption, alt });
      if (deleted) setFrameDeleted(doc, 'src', frameId, true);

      // Prepopulate target with its own shot and frame that must remain completely untouched.
      const targetShot = anchorShot(target, 'dst', source, [lines[1]], () => false, { title: 'Target Shot' });
      const targetFrame = createFrame(target, 'dst', targetShot, { caption: 'Keep target frame' });

      // Full JSON/FDX carried round-trip (shots + storyboard together).
      const carried = collectCarried({ project: doc, docId: 'src', script });
      const fdxBytes = new TextEncoder().encode(writeFdx(carried));
      const imported = importFile('board.fdx', fdxBytes);
      const values = extractCarried(imported);
      restoreCarried({ project: target, docId: 'dst', script: imported }, values);

      const newSource = shotSources(imported);
      const result = projectStoryboard(target, 'dst', newSource);
      const copied = result.frames.find(f => f.id !== targetFrame)!;
      expect(copied).toMatchObject({ caption, alt, assetId, deleted });
      expect(copied.id).not.toBe(frameId);
      expect(copied.shotId).not.toBe(shotId);
      // Prepopulated target frame stayed untouched.
      expect(result.frames.find(f => f.id === targetFrame)?.caption).toBe('Keep target frame');

      // Mutated storyboard snapshot (duplicate record / missing shot-list dependency) is rejected atomically.
      const rawBoard = collectStoryboard({ project: doc, docId: 'src', script }, false)!;
      expect(() => parseStoryboard({ ...rawBoard, records: [...rawBoard.records, rawBoard.records[0]] })).toThrow();
      const atomicTarget = new Y.Doc();
      const beforeUpdate = Y.encodeStateAsUpdate(atomicTarget);
      expect(() => restoreStoryboard(
        { project: atomicTarget, docId: 'atomic', script, presentCodecs: new Set(['storyboard.entries']) },
        rawBoard,
        'merge',
      )).toThrow(/shot list/i);
      expect(projectStoryboard(atomicTarget, 'atomic', source).frames).toEqual([]);
      expect(Y.encodeStateAsUpdate(atomicTarget)).toEqual(beforeUpdate);

      doc.destroy(); target.destroy(); atomicTarget.destroy();
    },
  )));

  test('board projection, summary, public share DTO, PDF and media reachability agree on active vs hidden/deleted items (SB5, SB9, SB12)', () => checkAsync(fc.asyncProperty(
    fc.boolean(),
    fc.boolean(),
    fc.boolean(),
    fc.boolean(),
    async (omitScene, deleteShot, deleteFrame, blankFrame) => {
      const { script, source: initialSource, lines } = fixture();
      const doc = new Y.Doc();
      const shot1 = anchorShot(doc, 'd', initialSource, [lines[0]], () => false, { title: 'Shot One' });
      const shot2 = anchorShot(doc, 'd', initialSource, [lines[1]], () => false, { title: 'Empty Shot' });
      const current = structuredClone(script);
      if (omitScene && current.blocks[0].kind === 'line') current.blocks[0].omitted = true;
      const source = shotSources(current);
      // Attach a shot reference image to shot1 — it must NEVER leak into storyboard share reachability!
      const shotRefAsset = crypto.randomUUID();
      writeFields(doc, 'd', [
        ['shotImageFields', crypto.randomUUID(), 'exists', true],
        ['shotImageFields', 'ref-1', 'exists', true],
        ['shotImageFields', 'ref-1', 'shotId', shot1],
        ['shotImageFields', 'ref-1', 'position', 'a0'],
        ['shotImageFields', 'ref-1', 'assetId', shotRefAsset],
      ]);
      const frameAsset = blankFrame ? null : crypto.randomUUID();
      const frameId = createFrame(doc, 'd', shot1, { assetId: frameAsset, caption: 'Visible frame' });
      if (deleteFrame) setFrameDeleted(doc, 'd', frameId, true);
      if (deleteShot) writeFields(doc, 'd', [['shotFields', shot1, 'deleted', true]]);

      const proj = projectStoryboard(doc, 'd', source);
      const summary = summarizeStoryboard(proj.groups);
      const pub = publicStoryboard(proj, 'Board');

      // Board view, summary, and public share DTO agree strictly.
      expect(pub.shotCount).toBe(summary.shotCount);
      expect(pub.frameCount).toBe(summary.frameCount);
      expect(pub.blankFrameCount).toBe(summary.blankFrameCount);
      expect(pub.emptyShotCount).toBe(summary.emptyShotCount);
      expect(pub.groups.length).toBe(proj.groups.length);
      expect(pub.groups.flatMap(g => g.frames).length).toBe(proj.active.length);

      // Media reachability: only active non-blank frame assets are reachable; shotRefAsset is NEVER reachable.
      const reachable = pub.groups.flatMap(g => g.frames.flatMap(f => f.assetId ? [f.assetId] : []));
      expect(reachable).not.toContain(shotRefAsset);
      const shouldBeReachable = !omitScene && !deleteShot && !deleteFrame && frameAsset !== null;
      expect(reachable).toEqual(shouldBeReachable ? [frameAsset] : []);

      // Empty shot2 appears when scene is not omitted, with 0 frames.
      if (!omitScene) {
        expect(proj.groups.some(g => g.shot.id === shot2 && g.frames.length === 0)).toBe(true);
        expect(pub.emptyShotCount).toBeGreaterThanOrEqual(1);
      } else {
        expect(proj.groups).toEqual([]);
        expect(pub.groups).toEqual([]);
      }

      // PDF generates cleanly for this exact projection.
      const pdf = await storyboardPdf(proj.groups, pub.title, loadFont, { layout: 4 });
      expect(new TextDecoder().decode(pdf.subarray(0, 5))).toBe('%PDF-');

      doc.destroy();
    },
  )));
});

test('present invalid contributor entries never fall back to valid legacy blocks (SB23)', () => check(fc.property(
  fc.constantFrom('storyboard.entries', 'shot-list.entries', 'breakdown.production'),
  fc.jsonValue().filter(version => version !== 1),
  fc.constantFrom('bad-version', 'missing-value', 'null-entry'),
  (id, version, corruption) => {
    const project = new Y.Doc();
    const { script } = fixture();
    const exported = collectCarried({ project, docId: 'd', script });
    project.destroy();
    const meta = exported.meta;
    const modules = meta.extensions!.modules as Record<string, unknown>;
    // Breakdown is optional in a normal export. Give it the same valid legacy control.
    meta.production = { version: 1, scenes: [] };
    const value = (modules[id] as { value: unknown } | undefined)?.value ?? meta.production;
    modules[id] = corruption === 'null-entry' ? null
      : corruption === 'missing-value' ? { version: 1 } : { version, value };
    const read = () => importFile('board.json', new TextEncoder().encode(writeJson(exported)));
    expect(() => extractCarried(read())).toThrow(/portable contributor/i);
    delete modules[id];
    expect(extractCarried(read())[id]).toMatchObject({ version: 1 });
  },
)));

test('merging any earlier snapshot preserves current frame and shot state and text (SB24)', () => check(fc.property(
  fc.array(fc.tuple(fc.string(), fc.string(), fc.string()), { minLength: 2, maxLength: 6 }),
  fc.constantFrom('active', 'deleted', 'text-only'),
  fc.constantFrom('active', 'deleted', 'text-only'),
  fc.boolean(),
  (edits, shotState, frameState, imported) => {
    const { script, source, lines } = fixture();
    const project = new Y.Doc();
    const originalShot = anchorShot(project, 'source', source, [lines[0]], () => false, { title: 'Shot' });
    const originalFrame = createFrame(project, 'source', originalShot, {});
    const setText = (doc: Y.Doc, docId: string, shot: string, frame: string, [notes, caption, alt]: typeof edits[number]) => {
      for (const [kind, id, value] of [
        ['shotNotes', shot, notes], ['frameCaption', frame, caption], ['frameAlt', frame, alt],
      ] as const) {
        const text = productionText(doc, kind, docId, id)!;
        text.delete(0, text.length);
        text.insert(0, value);
      }
    };
    const snapshots = edits.slice(0, -1).map(edit => {
      setText(project, 'source', originalShot, originalFrame, edit);
      return collectCarried({ project, docId: 'source', script });
    });

    const docId = imported ? 'destination' : 'source';
    const target = imported ? new Y.Doc() : project;
    const ctx = { project: target, docId, script, inPlace: true };
    if (imported) restoreCarried(ctx, extractCarried(structuredClone(snapshots[0])));
    const { shots, frames } = projectStoryboard(target, docId, source);
    const shot = shots[0].id;
    const frame = frames[0].id;
    setText(target, docId, shot, frame, edits.at(-1)!);
    for (const [namespace, id, state] of [['shotFields', shot, shotState], ['frameFields', frame, frameState]] as const) {
      if (state === 'deleted') writeFields(target, docId, [[namespace, id, 'deleted', true]]);
      if (state === 'text-only') {
        // Keep peer text when the creator's registers are removed by Undo.
        const registers = target.getMap(namespace);
        for (const entry of registers.keys()) {
          const parts = parseKey(entry, 4);
          if (parts?.[0] === docId && parts[1] === id) registers.delete(entry);
        }
        const kind = namespace === 'shotFields' ? 'shotNotes' : 'frameCaption';
        const text = productionText(target, kind, docId, id)!;
        if (!text.length) text.insert(0, 'Peer edit');
      }
    }
    const before = projectStoryboard(target, docId, source);
    for (const snapshot of snapshots) {
      restoreCarried(ctx, extractCarried(structuredClone(snapshot)), 'merge');
      expect(projectStoryboard(target, docId, source)).toEqual(before);
    }
    if (imported) target.destroy();
    project.destroy();
  },
)));
