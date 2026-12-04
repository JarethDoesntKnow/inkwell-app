import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import sharp from 'sharp';
import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } from '@cantoo/pdf-lib';
import {
  applyOfflineReplay,
  collectCarried,
  extractCarried,
  extractOfflineReplay,
  mkLine,
  restoreCarried,
  type DirtyTargets,
} from '@inkwell/shared/kernel';
import { importFile, parseFountain, writeJson } from '@inkwell/shared/modules/transfer';
import {
  anchorShot,
  collectShots,
  productionText,
  restoreShots,
  shotSources,
  writeFields,
} from '@inkwell/shared/modules/shot-list';
import {
  createFrame,
  duplicateFrame,
  moveFrame,
  projectStoryboard,
  publicStoryboard,
  setFrameDeleted,
  setStoryboardTitle,
  storyboardPdf,
  summarizeStoryboard,
  type StoryboardGroup,
  type StoryboardPdfImage,
} from '@inkwell/shared/modules/storyboard';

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

function twoSceneScript() {
  const script = parseFountain([
    'INT. STUDIO - DAY',
    '',
    'Director frames the wide shot.',
    '',
    'Actor steps into the light.',
    '',
    'EXT. STREET - NIGHT',
    '',
    'Rain pours on empty asphalt.',
    '',
    'A taxi pulls up.',
  ].join('\n'));
  const source = shotSources(script);
  const entries = [...source.printable.entries()];
  const scene1Lines = entries.filter(([, l]) => l.sceneId === source.scenes[0].id && l.type !== 'scene').map(([id]) => id);
  const scene2Lines = entries.filter(([, l]) => l.sceneId === source.scenes[1].id && l.type !== 'scene').map(([id]) => id);
  return { script, source, scene1Lines, scene2Lines };
}

describe('qa-sb1a: storyboard data integrity, ordering, recovery, flags, portable round-trips, replay, and PDF', () => {
  test('SB1 & SB4: shot delete, restore, relink (same/cross-scene) and duplicate preserve frame ownership and deleted-frame state', () => {
    const { script, source, scene1Lines, scene2Lines } = twoSceneScript();
    const doc = new Y.Doc();
    const shot1 = anchorShot(doc, 'doc-1', source, [scene1Lines[0]], () => false, { title: 'Shot One' });
    const asset1 = crypto.randomUUID();
    const asset2 = crypto.randomUUID();
    const liveFrame = createFrame(doc, 'doc-1', shot1, { assetId: asset1, caption: 'Live beat', alt: 'Live alt' });
    const deletedFrame = createFrame(doc, 'doc-1', shot1, { assetId: asset2, caption: 'Deleted beat', alt: 'Deleted alt' });
    setFrameDeleted(doc, 'doc-1', deletedFrame, true);

    // 1. Duplicate shot1 -> frames MUST stay exclusively on shot1; duplicated shot starts empty.
    const shotSnap = collectShots({ project: doc, docId: 'doc-1', script }, false)!;
    const dupShot = restoreShots({ project: doc, docId: 'doc-1', script }, shotSnap, 'merge', {
      onlyShot: shot1,
      preserveSourceIds: true,
    })!;
    expect(dupShot).not.toBe(shot1);
    let proj = projectStoryboard(doc, 'doc-1', source);
    expect(proj.groups.find(g => g.shot.id === shot1)?.frames.map(f => f.id)).toEqual([liveFrame]);
    expect(proj.groups.find(g => g.shot.id === dupShot)?.frames).toEqual([]);
    expect(proj.recovery.map(f => f.id)).toEqual([deletedFrame]);

    // 2. Delete shot1 -> liveFrame moves to recovery ('deleted-shot'); deletedFrame remains deleted.
    writeFields(doc, 'doc-1', [['shotFields', shot1, 'deleted', true]]);
    proj = projectStoryboard(doc, 'doc-1', source);
    expect(proj.active).toEqual([]);
    expect(proj.recovery.find(f => f.id === liveFrame)).toMatchObject({
      ownerStatus: 'deleted-shot',
      deleted: false,
      caption: 'Live beat',
      alt: 'Live alt',
      assetId: asset1,
    });
    expect(proj.recovery.find(f => f.id === deletedFrame)).toMatchObject({
      ownerStatus: 'deleted-shot',
      deleted: true,
      caption: 'Deleted beat',
      assetId: asset2,
    });

    // 3. Restore shot1 -> liveFrame returns active; deletedFrame MUST NOT be resurrected.
    writeFields(doc, 'doc-1', [['shotFields', shot1, 'deleted', false]]);
    proj = projectStoryboard(doc, 'doc-1', source);
    expect(proj.active.map(f => f.id)).toEqual([liveFrame]);
    expect(proj.recovery.map(f => f.id)).toEqual([deletedFrame]);
    expect(proj.recovery[0].deleted).toBe(true);
    expect(proj.recovery[0].ownerStatus).toBe('active');

    // 4. Remove shot1's source line -> liveFrame moves to recovery ('removed-source'); relink shot1 to scene 2 -> returns active under scene 2 with same IDs!
    const withoutLine = structuredClone(script);
    withoutLine.blocks = withoutLine.blocks.filter(b => b.id !== scene1Lines[0]);
    const removedSource = shotSources(withoutLine);
    proj = projectStoryboard(doc, 'doc-1', removedSource);
    expect(proj.active).toEqual([]);
    expect(proj.recovery.find(f => f.id === liveFrame)?.ownerStatus).toBe('removed-source');

    anchorShot(doc, 'doc-1', removedSource, [scene2Lines[0]], () => false, { shotId: shot1 });
    proj = projectStoryboard(doc, 'doc-1', removedSource);
    const restoredLive = proj.active.find(f => f.id === liveFrame)!;
    expect(restoredLive).toBeDefined();
    expect(restoredLive.shotId).toBe(shot1);
    expect(restoredLive.caption).toBe('Live beat');
    expect(restoredLive.assetId).toBe(asset1);
    // Shot 1 moved to Scene 2 so its label starts with '2-'
    expect(restoredLive.label).toBe('2-1.1');

    doc.destroy();
  });

  test('SB3: concurrent duplicates of the same frame on two replicas should not collide on fractional position', () => {
    const { source, scene1Lines } = twoSceneScript();
    const base = new Y.Doc();
    const shot1 = anchorShot(base, 'doc-1', source, [scene1Lines[0]], () => false, { title: 'Shot One' });
    const f1 = createFrame(base, 'doc-1', shot1, { caption: 'First' });
    createFrame(base, 'doc-1', shot1, { caption: 'Second' });

    const clientA = new Y.Doc();
    const clientB = new Y.Doc();
    Y.applyUpdate(clientA, Y.encodeStateAsUpdate(base));
    Y.applyUpdate(clientB, Y.encodeStateAsUpdate(base));

    const dupA = duplicateFrame(clientA, 'doc-1', f1);
    const dupB = duplicateFrame(clientB, 'doc-1', f1);

    Y.applyUpdate(clientA, Y.encodeStateAsUpdate(clientB));
    Y.applyUpdate(clientB, Y.encodeStateAsUpdate(clientA));

    const framesA = projectStoryboard(clientA, 'doc-1', source).groups[0].frames;
    const framesB = projectStoryboard(clientB, 'doc-1', source).groups[0].frames;
    expect(framesA.map(f => f.id)).toEqual(framesB.map(f => f.id));

    const posA = framesA.find(f => f.id === dupA)!.position;
    const posB = framesA.find(f => f.id === dupB)!.position;
    // SB3: "concurrent duplicates never collide on position"
    expect(posA).not.toBe(posB);

    base.destroy();
    clientA.destroy();
    clientB.destroy();
  });

  test('SB3 & SB8: single-user delete + move between neighbors + JSON/FDX portable round-trip must preserve frame order', () => {
    const { script, source, scene1Lines } = twoSceneScript();
    const doc = new Y.Doc();
    const shot1 = anchorShot(doc, 'doc-1', source, [scene1Lines[0]], () => false, { title: 'Order Shot' });

    // Create F1 ('a0'), F2 ('a1'), F4 ('a2') in order.
    createFrame(doc, 'doc-1', shot1, { caption: 'Frame 1' });
    const f2 = createFrame(doc, 'doc-1', shot1, { caption: 'Frame 2 (will delete)' });
    createFrame(doc, 'doc-1', shot1, { caption: 'Frame 4' });

    // Delete middle frame F2 ('a1'). Active frames: [F1 ('a0'), F4 ('a2')].
    setFrameDeleted(doc, 'doc-1', f2, true);

    // Create F3 ('a3'), then move F3 between F1 and F4 (exactly what View.tsx "Move earlier" does!).
    const f3 = createFrame(doc, 'doc-1', shot1, { caption: 'Frame 3 (moved middle)' });
    const beforeMove = projectStoryboard(doc, 'doc-1', source).groups[0].frames;
    expect(beforeMove.map(f => f.caption)).toEqual(['Frame 1', 'Frame 4', 'Frame 3 (moved middle)']);

    moveFrame(doc, 'doc-1', f3, shot1, beforeMove[0].position, beforeMove[1].position);
    const activeOrderBefore = projectStoryboard(doc, 'doc-1', source).groups[0].frames.map(f => f.caption);
    expect(activeOrderBefore).toEqual(['Frame 1', 'Frame 3 (moved middle)', 'Frame 4']);

    // Export JSON and import into a fresh target document (mode='merge').
    const carried = collectCarried({ project: doc, docId: 'doc-1', script });
    const jsonBytes = new TextEncoder().encode(writeJson(carried));
    const imported = importFile('order.json', jsonBytes);
    const values = extractCarried(imported);

    const target = new Y.Doc();
    restoreCarried({ project: target, docId: 'doc-2', script: imported }, values, 'merge');
    const activeOrderAfter = projectStoryboard(target, 'doc-2', shotSources(imported)).groups[0].frames.map(f => f.caption);

    // Order MUST survive JSON round-trip!
    expect(activeOrderAfter).toEqual(activeOrderBefore);

    doc.destroy();
    target.destroy();
  });

  test('SB6: inherited Module 2 flags propagate without mutating captions/alt, and whitespace/notes/struck text produce no flags', () => {
    const { script, source, scene1Lines } = twoSceneScript();
    const doc = new Y.Doc();
    const shot1 = anchorShot(doc, 'doc-1', source, [scene1Lines[0]], () => false, { title: 'Flagged Shot' });
    const frameId = createFrame(doc, 'doc-1', shot1, { caption: 'Original storyboard caption', alt: 'Original alt' });

    // Whitespace, writer's note, and struck revision text must NOT raise flags.
    const cleanEdit = structuredClone(script);
    const line = cleanEdit.blocks.find(b => b.id === scene1Lines[0])!;
    if (line.kind === 'line') {
      line.runs = [{ text: '  Director   frames the wide shot. ' }, { text: ' deleted text', del: true }];
    }
    cleanEdit.blocks.splice(1, 0, mkLine('note', 'Private writer note', crypto.randomUUID()));
    let proj = projectStoryboard(doc, 'doc-1', shotSources(cleanEdit));
    expect(proj.groups[0].shot.flags).toEqual([]);
    expect(proj.groups[0].frames[0].caption).toBe('Original storyboard caption');

    // Substantive line edit + scene renumber raise flags without altering frame caption/alt.
    const substantive = structuredClone(script);
    const head = substantive.blocks[0];
    substantive.meta.sceneNumbers = { show: true, locked: true };
    if (head.kind === 'line') head.sceneNumber = '10A';
    const targetLine = substantive.blocks.find(b => b.id === scene1Lines[0])!;
    if (targetLine.kind === 'line') targetLine.runs = [{ text: 'Director frames a tight close-up.' }];
    proj = projectStoryboard(doc, 'doc-1', shotSources(substantive));
    expect(proj.groups[0].shot.flags).toContain('line-edited');
    expect(proj.groups[0].shot.flags).toContain('renumbered');
    expect(proj.groups[0].frames[0]).toMatchObject({
      id: frameId,
      caption: 'Original storyboard caption',
      alt: 'Original alt',
    });
    expect(publicStoryboard(proj, 'Board').groups[0].needsReview).toBe(true);

    doc.destroy();
  });

  test('SB8: legacy backup missing storyboard block leaves existing frames alone, while explicit empty storyboard replace clears them', () => {
    const { script, source, scene1Lines } = twoSceneScript();
    const doc = new Y.Doc();
    const shot1 = anchorShot(doc, 'doc-1', source, [scene1Lines[0]], () => false, { title: 'Shot One' });

    // Capture a replace-mode backup BEFORE any frames exist (explicit empty storyboard block).
    const emptyBackup = collectCarried({ project: doc, docId: 'doc-1', script }, true);
    expect(emptyBackup.meta.storyboard).toEqual({ version: 1, sourceDocId: 'doc-1', records: [] });

    // Capture a legacy backup that has shotList ONLY (no storyboard block at all).
    const legacyBackup = structuredClone(emptyBackup);
    delete legacyBackup.meta.storyboard;

    // Now add a storyboard frame.
    const f1 = createFrame(doc, 'doc-1', shot1, { caption: 'Added after backup' });
    expect(projectStoryboard(doc, 'doc-1', source).active.map(f => f.id)).toEqual([f1]);

    // Restoring legacy backup (missing storyboard) leaves existing frame untouched!
    const legacyValues = extractCarried(structuredClone(legacyBackup));
    restoreCarried({ project: doc, docId: 'doc-1', script: legacyBackup, inPlace: true }, legacyValues, 'replace');
    expect(projectStoryboard(doc, 'doc-1', source).active.map(f => f.caption)).toEqual(['Added after backup']);

    // Restoring replace-mode backup (explicit empty storyboard) clears the frame added later!
    const emptyValues = extractCarried(structuredClone(emptyBackup));
    restoreCarried({ project: doc, docId: 'doc-1', script: emptyBackup, inPlace: true }, emptyValues, 'replace');
    expect(projectStoryboard(doc, 'doc-1', source).frames).toEqual([]);

    doc.destroy();
  });

  test('S24 & S30: per-script restore drops replaced script storyboard edits while preserving other script offline storyboard CRDT edits', () => {
    const { source: srcA, scene1Lines: linesA } = twoSceneScript();
    const { source: srcB, scene1Lines: linesB } = twoSceneScript();

    const server = new Y.Doc();
    const shotA = anchorShot(server, 'script-A', srcA, [linesA[0]], () => false, { title: 'Shot A' });
    const shotB = anchorShot(server, 'script-B', srcB, [linesB[0]], () => false, { title: 'Shot B' });
    const frameA = createFrame(server, 'script-A', shotA, { caption: 'Base A' });
    const frameB = createFrame(server, 'script-B', shotB, { caption: 'Base B', alt: 'Alt B' });
    setStoryboardTitle(server, 'script-B', 'Board B Base');

    // Sync client from server, capture baseline SV.
    const client = new Y.Doc();
    Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
    const baseSV = Y.encodeStateVector(client);

    // Track dirty targets like DocConnection does.
    const dirtyMaps: Record<string, Set<string>> = {};
    const dirtyTexts = new Set<string>();
    client.on('afterTransaction', (tr: Y.Transaction) => {
      for (const [type, subs] of tr.changed) {
        let top = type as Y.AbstractType<unknown>;
        while (top._item?.parent instanceof Y.AbstractType) top = top._item.parent as Y.AbstractType<unknown>;
        let rootName: string | undefined;
        for (const [n, root] of client.share) if (root === top) { rootName = n; break; }
        if (!rootName) continue;
        if (top instanceof Y.Map) {
          for (const sub of subs) {
            if (typeof sub !== 'string') continue;
            (dirtyMaps[rootName] ??= new Set()).add(sub);
          }
        } else {
          dirtyTexts.add(rootName);
        }
      }
    });

    // While client is offline:
    // 1. Client edits Script A (will be discarded when Script A is restored).
    const offlineFrameA = createFrame(client, 'script-A', shotA, { caption: 'Offline A discarded' });
    productionText(client, 'frameCaption', 'script-A', frameA)!.insert(6, ' offline-A');

    // 2. Client edits Script B (MUST survive and CRDT-merge with concurrent online Script B edits!).
    setStoryboardTitle(client, 'script-B', 'Board B Offline Title');
    const offlineFrameB = createFrame(client, 'script-B', shotB, { caption: 'Offline B new frame', alt: 'Offline B alt' });
    productionText(client, 'frameCaption', 'script-B', frameB)!.insert(6, ' [client]');

    // 3. Concurrently online on server: Script B gets a peer edit, and Script A is restored (wiped/replaced).
    productionText(server, 'frameCaption', 'script-B', frameB)!.insert(0, '[peer] ');
    const onlineFrameB = createFrame(server, 'script-B', shotB, { caption: 'Online B frame' });
    const dirty: DirtyTargets = {
      maps: Object.fromEntries(Object.entries(dirtyMaps).map(([k, v]) => [k, [...v]])),
      texts: [...dirtyTexts],
    };

    const { replay, dropped } = extractOfflineReplay(client, dirty, ['script-A'], baseSV);
    expect(dropped).toBe(true);

    // Apply replay to a fresh generation copy of server.
    const fresh = new Y.Doc();
    Y.applyUpdate(fresh, Y.encodeStateAsUpdate(server));
    const applied = applyOfflineReplay(fresh, replay);
    expect(applied).toBe(true);

    // Script A MUST NOT contain client's offline frame or caption edit.
    const boardA = projectStoryboard(fresh, 'script-A', srcA);
    expect(boardA.frames.map(f => f.id)).toEqual([frameA]);
    expect(boardA.frames[0].caption).toBe('Base A');
    expect(boardA.frames.some(f => f.id === offlineFrameA)).toBe(false);

    // Script B MUST contain title, offline new frame, online new frame, AND CRDT-merged caption!
    const boardB = projectStoryboard(fresh, 'script-B', srcB);
    expect(boardB.title).toBe('Board B Offline Title');
    expect(boardB.active.map(f => f.id)).toContain(frameB);
    expect(boardB.active.map(f => f.id)).toContain(offlineFrameB);
    expect(boardB.active.map(f => f.id)).toContain(onlineFrameB);
    expect(boardB.active.find(f => f.id === frameB)!.caption).toBe('[peer] Base B [client]');
    expect(boardB.active.find(f => f.id === offlineFrameB)!.alt).toBe('Offline B alt');

    server.destroy();
    client.destroy();
    fresh.destroy();
  });

  test('SB9: PDF order, CJK/Emoji/RTL captions, aspect ratios, missing images, placeholders', async () => {
    const { source, scene1Lines, scene2Lines } = twoSceneScript();
    const doc = new Y.Doc();
    const shot1 = anchorShot(doc, 'doc-1', source, [scene1Lines[0]], () => false, { title: 'Visual Shot' });
    anchorShot(doc, 'doc-1', source, [scene2Lines[0]], () => false, { title: 'Empty Shot' });

    const wideAsset = crypto.randomUUID();
    const tallAsset = crypto.randomUUID();
    const missingAsset = crypto.randomUUID();

    // Wide 6:1 image and Tall 1:6 image.
    const widePng = new Uint8Array(await sharp({ create: { width: 240, height: 40, channels: 3, background: '#cc2222' } }).png().toBuffer());
    const tallPng = new Uint8Array(await sharp({ create: { width: 40, height: 240, channels: 3, background: '#2244cc' } }).png().toBuffer());

    const f1 = createFrame(doc, 'doc-1', shot1, {
      assetId: wideAsset,
      caption: '日本語と中文と한국어 CJK caption 🎬 مرحبا بالعالم שלום עולם ' + 'Continuation token '.repeat(40),
      alt: 'Wide panorama alt',
    });
    const f2 = createFrame(doc, 'doc-1', shot1, {
      assetId: tallAsset,
      caption: 'Tall portrait beat.',
      alt: 'Tall portrait alt',
    });
    const f3 = createFrame(doc, 'doc-1', shot1, {
      assetId: missingAsset,
      caption: 'Missing media beat.',
      alt: 'Broken storyboard image',
    });
    const f4 = createFrame(doc, 'doc-1', shot1, {
      assetId: null,
      caption: 'Blank placeholder beat.',
    });
    const deletedFrame = createFrame(doc, 'doc-1', shot1, {
      assetId: null,
      caption: 'Deleted frame caption',
    });
    setFrameDeleted(doc, 'doc-1', deletedFrame, true);

    const proj = projectStoryboard(doc, 'doc-1', source);
    const pub = publicStoryboard(proj, 'Multilingual Board');
    const summary = summarizeStoryboard(proj.groups);

    expect(summary).toEqual({
      shotCount: 2,
      frameCount: 4,
      blankFrameCount: 1,
      imageFrameCount: 3,
      emptyShotCount: 1,
      needsReviewShotCount: 0,
    });
    expect(pub.shotCount).toBe(summary.shotCount);
    expect(pub.frameCount).toBe(summary.frameCount);
    expect(pub.blankFrameCount).toBe(summary.blankFrameCount);
    expect(pub.emptyShotCount).toBe(summary.emptyShotCount);

    const images = new Map<string, StoryboardPdfImage | null>([
      [wideAsset, { bytes: widePng, mime: 'image/png' }],
      [tallAsset, { bytes: tallPng, mime: 'image/png' }],
      [missingAsset, null],
    ]);

    const pdfBytes = await storyboardPdf(proj.groups, 'Multilingual Board', loadFont, {
      layout: 4,
      paper: 'A4',
      images,
    });
    const text = extractPdfText(pdfBytes);
    const normalized = text.replace(/\s+/g, ' ');

    // 1. Summary counts match app & share.
    expect(text).toContain('2 shots / 4 frames / 1 blank / 1 empty shot');

    // 2. Exact order of frames & empty shot.
    const posF1 = text.indexOf(f1.slice(0, 8));
    const posF2 = text.indexOf(f2.slice(0, 8));
    const posF3 = text.indexOf(f3.slice(0, 8));
    const posF4 = text.indexOf(f4.slice(0, 8));
    const posEmpty = text.indexOf('2-1 Empty Shot (No frames)');
    expect(posF1).toBeGreaterThan(-1);
    expect(posF2).toBeGreaterThan(posF1);
    expect(posF3).toBeGreaterThan(posF2);
    expect(posF4).toBeGreaterThan(posF3);
    expect(posEmpty).toBeGreaterThan(posF4);

    // 3. CJK text preserved cleanly, continuation page has full caption without truncation.
    expect(text).toContain('日本語と中文と한국어');
    expect(text).toContain('Caption continuations');
    expect(normalized.match(/Continuation/g)?.length).toBe(40);
    expect(normalized.match(/token/g)?.length).toBe(40);

    // 4. Emoji and RTL: check whether rendered or fallback [U+...] with warning.
    expect(text).toContain('Warning: Unsupported characters are shown as [U+...] code points.');
    expect(text).toContain('[U+1F3AC]'); // 🎬
    expect(text).toContain('[U+645]'); // Arabic م (0x0645)

    // 5. Missing image placeholder, blank frame, empty shot all distinct; deleted frame excluded by default.
    expect(text).toContain('Unavailable image (Broken storyboard image)');
    expect(text).toContain('Blank frame');
    expect(text).toContain('No frames yet');
    expect(text).not.toContain('Deleted frame caption');

    // 6. Verify aspect ratio preservation by inspecting `cm` image draw matrices in Page 1 stream.
    const parsedPdf = await PDFDocument.load(pdfBytes);
    const page1 = parsedPdf.getPage(0);
    const contents = page1.node.Contents();
    const refs = contents instanceof PDFArray ? Array.from({ length: contents.size() }, (_, i) => contents.get(i)) : [contents];
    const rawOps = refs.map(r => {
      const st = parsedPdf.context.lookup(r);
      return st instanceof PDFRawStream ? new TextDecoder().decode(decodePDFRawStream(st).decode()) : '';
    }).join('\n');
    const draws = [...rawOps.matchAll(/([\d.]+)\s+0\s+0\s+([\d.]+)\s+0\s+0\s+cm\s+1\s+0\s+0\s+1\s+0\s+0\s+cm\s+\/Image-\S+\s+Do/g)]
      .map(m => ({ w: Number(m[1]), h: Number(m[2]), ratio: Number(m[1]) / Number(m[2]) }));
    expect(draws.length).toBe(2);
    expect(draws[0].ratio).toBeCloseTo(6.0, 2);
    expect(draws[1].ratio).toBeCloseTo(1 / 6, 2);

    doc.destroy();
  });

  test('SB9 minor: unsupported glyph only in unrendered alt text should not trigger spurious warning', async () => {
    const { source, scene1Lines } = twoSceneScript();
    const cleanDoc = new Y.Doc();
    const sClean = anchorShot(cleanDoc, 'doc-clean', source, [scene1Lines[0]], () => false, { title: 'Clean Shot' });
    const wideAsset = crypto.randomUUID();
    const widePng = new Uint8Array(await sharp({ create: { width: 120, height: 60, channels: 3, background: '#336699' } }).png().toBuffer());
    createFrame(cleanDoc, 'doc-clean', sClean, {
      assetId: wideAsset,
      caption: 'Plain ASCII caption',
      alt: 'Alt with emoji 🎬 never shown when image loads',
    });
    const cleanProj = projectStoryboard(cleanDoc, 'doc-clean', source);
    const cleanPdf = await storyboardPdf(cleanProj.groups, 'Clean Board', loadFont, {
      layout: 2,
      images: new Map([[wideAsset, { bytes: widePng, mime: 'image/png' }]]),
    });
    const cleanText = extractPdfText(cleanPdf);
    expect(cleanText).not.toContain('[U+1F3AC]');
    expect(cleanText).not.toContain('Unsupported characters');
    cleanDoc.destroy();
  });

  test('SB5 & SB9: recovery PDF distinguishes deleted frame (no Frame 0) and does not double-count active shot', async () => {
    const { source, scene1Lines, scene2Lines } = twoSceneScript();
    const doc = new Y.Doc();
    const shot1 = anchorShot(doc, 'doc-1', source, [scene1Lines[0]], () => false, { title: 'Visual Shot' });
    anchorShot(doc, 'doc-1', source, [scene2Lines[0]], () => false, { title: 'Empty Shot' });
    createFrame(doc, 'doc-1', shot1, { assetId: null, caption: 'Live blank' });
    const deletedFrame = createFrame(doc, 'doc-1', shot1, { assetId: null, caption: 'Deleted frame caption' });
    setFrameDeleted(doc, 'doc-1', deletedFrame, true);

    const proj = projectStoryboard(doc, 'doc-1', source);
    const groupsWithRecovery: StoryboardGroup[] = [
      ...proj.groups,
      { shot: proj.shots.find(s => s.id === shot1)!, frames: proj.recovery },
    ];
    const recPdf = await storyboardPdf(groupsWithRecovery, 'Board With Recovery', loadFont, {
      layout: 4,
      filters: 'Including recovery frames',
    });
    const recText = extractPdfText(recPdf);
    expect(recText).not.toContain('Frame 0');
    expect(recText).toContain('Deleted frame');
    expect(recText).toContain('2 shots /');
    doc.destroy();
  });
});
