import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as Y from 'yjs';
import { describe, expect, test } from 'vitest';
import {
  applyOfflineReplay,
  collectCarried,
  extractCarried,
  extractOfflineReplay,
  filterOfflineReplay,
  isLineDeleted,
  isSceneGone,
  mergeOfflineReplays,
  mkLine,
  printedDoc,
  projectEntryDocId,
  projectRootDocId,
  restoreCarried,
  type DirtyTargets,
  type ScriptDoc,
} from '@inkwell/shared/kernel';
import {
  createElement,
  readElementRecords,
  readSceneRecords,
  removeElement,
  setSceneNotes,
} from '@inkwell/shared/modules/breakdown';
import { sceneList } from '@inkwell/shared/modules/pagination';
import {
  anchorShot,
  collectShots,
  positionBetween,
  productionText,
  projectShots,
  publicShots,
  restoreShots,
  reviewShot,
  shotSources,
  shotsCsv,
  shotsPdf,
  writeFields,
} from '@inkwell/shared/modules/shot-list';
import { installSharedModules } from '@inkwell/shared/modules';

installSharedModules();

function trackDirty(doc: Y.Doc): () => DirtyTargets {
  const maps = new Map<string, Set<string>>();
  const texts = new Set<string>();
  doc.on('afterTransaction', (tr: Y.Transaction) => {
    if (tr.origin === 'remote' || !tr.changed.size) return;
    for (const [type, subs] of tr.changed) {
      let top = type as Y.AbstractType<unknown>;
      while (top._item?.parent instanceof Y.AbstractType) top = top._item.parent as Y.AbstractType<unknown>;
      let rootName: string | undefined;
      for (const [name, root] of doc.share) {
        if (root === top) { rootName = name; break; }
      }
      if (!rootName) continue;
      if (top instanceof Y.Map) {
        let set = maps.get(rootName);
        for (const sub of subs) {
          if (typeof sub !== 'string') continue;
          if (!set) maps.set(rootName, set = new Set());
          set.add(sub);
        }
      } else {
        texts.add(rootName);
      }
    }
  });
  return () => ({
    maps: Object.fromEntries([...maps.entries()].map(([k, v]) => [k, [...v]])),
    texts: [...texts],
  });
}

function makeScript(title: string, scenes: { id: string; heading: string; lines: { id: string; text: string; type?: 'action' | 'dialogue' }[] }[]): ScriptDoc {
  const blocks: ScriptDoc['blocks'] = [];
  for (const s of scenes) {
    // builder: pass required id to mkLine and required template to ScriptMeta for strict tsc.
    blocks.push(mkLine('scene', s.heading, s.id));
    for (const l of s.lines) blocks.push(mkLine(l.type ?? 'action', l.text, l.id));
  }
  return { meta: { template: 'feature', titlePage: { title } }, blocks };
}

describe('qa-s3a: passing checks for S1-S4, S9, S11-S12, S24, and Round 1-2 fixes', () => {
  test('S24: multi-script chained restores, deletions without conflict, special docIds, and dropped flag accuracy', () => {
    const docA = 'doc|a%7C1';
    const docB = '__proto__';
    const docC = 'script-c-日本語';

    expect(projectRootDocId('bdnote:doc%7Ca%257C1|sc1')).toBe(docA);
    expect(projectEntryDocId('breakdown', 'doc%7Ca%257C1|sc1|i|props:hat')).toBe(docA);
    expect(projectEntryDocId('shotFields', JSON.stringify([docB, 's1', 'title', 'op1']))).toBe(docB);
    expect(projectRootDocId('shotNotes:' + JSON.stringify([docC, 's1']))).toBe(docC);
    expect(projectEntryDocId('elements', 'props:hat')).toBeNull();

    const scriptC = makeScript('Third', [{ id: 'sc-c1', heading: 'EXT. PIER - DAWN', lines: [{ id: 'ln-c1', text: 'Fog rolls in.' }] }]);
    const sourceC = shotSources(scriptC);

    const server = new Y.Doc();
    const doomedElem = createElement(server, 'Props', 'Old map');
    createElement(server, 'Props', 'Keycard');
    const shotC = anchorShot(server, docC, sourceC, ['ln-c1'], () => false, { title: 'C original' });

    const peer = new Y.Doc();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(server), 'remote');
    const snapshotDirty = trackDirty(peer);

    writeFields(peer, docA, [['shotFields', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'title', 'Drop A']]);
    writeFields(peer, docB, [['shotFields', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'title', 'Drop B']]);
    writeFields(peer, docC, [['shotFields', shotC, 'title', 'Keep C']]);
    productionText(peer, 'shotNotes', docC, shotC)!.insert(0, 'C offline note');
    setSceneNotes(peer, docC, 'sc-c1', 'C breakdown note');
    removeElement(peer, doomedElem);
    createElement(peer, 'Wardrobe', 'Raincoat');

    const r1 = extractOfflineReplay(peer, snapshotDirty(), [docA]);
    expect(r1.dropped).toBe(true);

    const r2 = filterOfflineReplay(r1.replay, [docB]);
    expect(r2.dropped).toBe(true);

    const r3 = filterOfflineReplay(r2.replay, ['script-d']);
    expect(r3.dropped).toBe(false);

    const merged = mergeOfflineReplays(r3.replay, { maps: [], texts: [] });
    const next = new Y.Doc();
    Y.applyUpdate(next, Y.encodeStateAsUpdate(server));
    applyOfflineReplay(next, merged);

    // builder: pass required source=null argument to projectShots for strict tsc.
    expect(projectShots(next, docA, null).shots).toHaveLength(0);
    expect(projectShots(next, docB, null).shots).toHaveLength(0);
    const shotsC = projectShots(next, docC, sourceC).shots;
    expect(shotsC).toHaveLength(1);
    expect(shotsC[0].title).toBe('Keep C');
    expect(shotsC[0].notes).toBe('C offline note');
    expect(readSceneRecords(next, docC)['sc-c1']?.notes).toBe('C breakdown note');
    const elems = Object.values(readElementRecords(next));
    expect(elems.some(e => e.name === 'Old map')).toBe(false);
    expect(elems.some(e => e.name === 'Keycard')).toBe(true);
    expect(elems.some(e => e.name === 'Raincoat')).toBe(true);
  });

  test('S1-S4: stable identity, whitespace/note/struck invariance, review baseline, delete/restore recovery', () => {
    const docId = 'doc-1';
    const script = makeScript('Test', [
      { id: 's1', heading: 'INT. CAFE - DAY', lines: [{ id: 'l1', text: 'Elena enters.' }, { id: 'l2', text: 'Elena sits.' }] },
      { id: 's2', heading: 'INT. CAFE - DAY', lines: [{ id: 'l3', text: 'Elena enters.' }] },
    ]);
    const project = new Y.Doc();
    // builder: estimatedMinutes is not an anchorShot option.
    const id1 = anchorShot(project, docId, shotSources(script), ['l1'], () => false, { title: 'Master' });
    const id2 = anchorShot(project, docId, shotSources(script), ['l3'], () => false, { title: 'Master' });

    const initial = projectShots(project, docId, shotSources(script));
    expect(initial.active.find(s => s.id === id1)?.sceneId).toBe('s1');
    expect(initial.active.find(s => s.id === id2)?.sceneId).toBe('s2');

    const tweaked: ScriptDoc = {
      ...script,
      blocks: [
        script.blocks[0],
        // builder: pass required id argument to mkLine for strict tsc.
        { ...mkLine('action', '', 'l1'), runs: [{ text: '  Elena   enters.  ' }, { text: 'CUT WORDS', del: true }] },
        mkLine('note', 'Director note', 'n1'),
        ...script.blocks.slice(2),
      ],
    };
    expect(projectShots(project, docId, shotSources(tweaked)).active.find(s => s.id === id1)?.flags).toEqual([]);

    const edited: ScriptDoc = {
      ...script,
      blocks: [
        script.blocks[0],
        mkLine('action', 'Elena storms in.', 'l1'),
        ...script.blocks.slice(2),
      ],
    };
    const shot1 = projectShots(project, docId, shotSources(edited)).active.find(s => s.id === id1)!;
    expect(shot1.flags).toContain('line-edited');
    reviewShot(project, docId, shot1, shotSources(edited));
    expect(projectShots(project, docId, shotSources(edited)).active.find(s => s.id === id1)?.flags).toEqual([]);

    productionText(project, 'shotNotes', docId, id1)!.insert(0, 'Keep me');
    writeFields(project, docId, [['shotFields', id1, 'deleted', true]]);
    const deletedView = projectShots(project, docId, shotSources(edited));
    expect(deletedView.active.some(s => s.id === id1)).toBe(false);
    expect(deletedView.recovery.find(s => s.id === id1)?.notes).toBe('Keep me');
    writeFields(project, docId, [['shotFields', id1, 'deleted', false]]);
    expect(projectShots(project, docId, shotSources(edited)).active.find(s => s.id === id1)?.notes).toBe('Keep me');
  });

  test('reimport identity and duplicate shot fractional positions with adjacent deleted shots', () => {
    const docId = 'doc-dup';
    const script = makeScript('Dup', [{ id: 's1', heading: 'INT. ROOM - DAY', lines: [{ id: 'l1', text: 'Beat.' }] }]);
    const source = shotSources(script);
    const project = new Y.Doc();
    const s1 = anchorShot(project, docId, source, ['l1'], () => false, { title: 'One' });
    const s2 = anchorShot(project, docId, source, ['l1'], () => false, { title: 'Two' });

    const snap1 = collectShots({ project, docId, script }, false)!;
    const copy1 = restoreShots({ project, docId, script }, snap1, 'merge', { onlyShot: s1, preserveSourceIds: true })!;
    writeFields(project, docId, [['shotFields', copy1, 'deleted', true]]);
    const snap2 = collectShots({ project, docId, script }, false)!;
    const copy2 = restoreShots({ project, docId, script }, snap2, 'merge', { onlyShot: s1, preserveSourceIds: true })!;
    const copy3 = restoreShots({ project, docId, script }, snap2, 'merge', { onlyShot: s1, preserveSourceIds: true })!;

    const all = projectShots(project, docId, source).shots;
    const positions = all.map(s => s.position);
    expect(new Set(positions).size).toBe(positions.length);

    const active = projectShots(project, docId, source).active;
    const idx1 = active.findIndex(s => s.id === s1);
    const idxCopy2 = active.findIndex(s => s.id === copy2);
    expect(idxCopy2).toBeGreaterThan(idx1);
    const between = positionBetween(active[idx1].position, active[idx1 + 1].position);
    writeFields(project, docId, [['shotFields', s2, 'position', between]]);
    expect(projectShots(project, docId, source).active[idx1 + 1].id).toBe(s2);
    expect(copy3).not.toBe(copy2);

    const carried = collectCarried({ project, docId, script }, true);
    const values = extractCarried(carried);
    writeFields(project, docId, [['shotFields', s1, 'title', 'Edited live']]);
    restoreCarried({ project, docId, script, inPlace: true }, values, 'merge');
    const afterMerge = projectShots(project, docId, source).shots;
    expect(afterMerge.length).toBe(all.length);
    expect(afterMerge.find(s => s.id === s1)?.title).toBe('Edited live');

    restoreCarried({ project, docId, script, inPlace: true }, values, 'replace');
    const afterRestore = projectShots(project, docId, source).shots;
    expect(afterRestore.find(s => s.id === s1)?.title).toBe('One');
  });

  test('single definition of gone agrees across printedDoc, sceneList, shotSources, projectShots, CSV, and publicShots', () => {
    const docId = 'doc-gone';
    const script: ScriptDoc = {
      // builder: add required template and mkLine id args for strict tsc.
      meta: { template: 'feature', titlePage: { title: 'Gone Agreement' } },
      blocks: [
        mkLine('scene', 'INT. ACTIVE - DAY', 'sc-active'),
        mkLine('action', 'Active line.', 'ln-active'),
        { ...mkLine('scene', '', 'sc-revdel'), runs: [], revLine: 'blue:deleted' },
        mkLine('action', 'Line inside revdel scene.', 'ln-revdel'),
        { ...mkLine('scene', '', 'sc-struck'), runs: [{ text: 'INT. STRUCK - NIGHT', del: true }] },
        mkLine('action', 'Line inside struck scene.', 'ln-struck'),
        { ...mkLine('scene', 'INT. OMITTED - DAY', 'sc-omit'), omitted: true },
        mkLine('action', 'Line inside omitted scene.', 'ln-omit'),
      ],
    };

    const headings = script.blocks.filter((b): b is Extract<typeof b, { kind: 'line' }> => b.kind === 'line' && b.type === 'scene');
    expect(isSceneGone(headings[0])).toBe(false);
    expect(isLineDeleted(headings[1])).toBe(true);
    expect(isSceneGone(headings[1])).toBe(true);
    expect(isLineDeleted(headings[2])).toBe(true);
    expect(isSceneGone(headings[2])).toBe(true);
    expect(isSceneGone(headings[3])).toBe(true);

    const printed = printedDoc(script);
    expect(printed.blocks.some(b => b.kind === 'line' && b.id === 'sc-revdel')).toBe(false);
    expect(printed.blocks.some(b => b.kind === 'line' && b.id === 'sc-struck')).toBe(false);

    const scenes = sceneList(script);
    expect(scenes.find(s => s.id === 'sc-revdel')?.cut).toBe(true);
    expect(scenes.find(s => s.id === 'sc-struck')?.cut).toBe(true);
    expect(scenes.find(s => s.id === 'sc-omit')?.omitted).toBe(true);

    const liveScript = makeScript('Gone Agreement', [
      { id: 'sc-active', heading: 'INT. ACTIVE - DAY', lines: [{ id: 'ln-active', text: 'Active line.' }] },
      { id: 'sc-revdel', heading: 'INT. REVDEL - DAY', lines: [{ id: 'ln-revdel', text: 'Line inside revdel scene.' }] },
      { id: 'sc-struck', heading: 'INT. STRUCK - NIGHT', lines: [{ id: 'ln-struck', text: 'Line inside struck scene.' }] },
      { id: 'sc-omit', heading: 'INT. OMITTED - DAY', lines: [{ id: 'ln-omit', text: 'Line inside omitted scene.' }] },
    ]);
    const project = new Y.Doc();
    const liveSource = shotSources(liveScript);
    anchorShot(project, docId, liveSource, ['ln-active'], () => false, { title: 'Active shot' });
    anchorShot(project, docId, liveSource, ['ln-revdel'], () => false, { title: 'Revdel shot' });
    anchorShot(project, docId, liveSource, ['ln-struck'], () => false, { title: 'Struck shot' });
    anchorShot(project, docId, liveSource, ['ln-omit'], () => false, { title: 'Omit shot' });

    const projected = projectShots(project, docId, shotSources(script));
    expect(projected.active.map(s => s.title)).toEqual(['Active shot']);
    expect(projected.recovery.map(s => s.title).sort()).toEqual(['Omit shot', 'Revdel shot', 'Struck shot']);

    const csvText = shotsCsv(projected.active, 'Gone Agreement');
    expect(csvText).toContain('Active shot');
    expect(csvText).not.toContain('Revdel shot');
    expect(csvText).not.toContain('Struck shot');
    expect(csvText).not.toContain('Omit shot');

    const shared = publicShots(projected.active, 'Gone Agreement');
    expect(shared.shots.map(s => s.title)).toEqual(['Active shot']);
  });

  test('S11/S12: CSV formula neutralization across every column, 0 vs unknown time, and PDF full text + word-boundary wrapping', async () => {
    const docId = 'doc-export';
    const longTitle = 'Chronicles of the Extraordinary Midnight Cinematography Expedition Across Northernfjords and Valleys';
    const script = makeScript(longTitle, [
      { id: 'sc1', heading: 'INT. STUDIO - NIGHT', lines: [{ id: 'l1', text: 'Lights rise.' }] },
    ]);
    const source = shotSources(script);
    const project = new Y.Doc();
    const s1 = anchorShot(project, docId, source, ['l1'], () => false, {
      title: '=HYPERLINK("http://evil","Click")',
    });
    writeFields(project, docId, [
      ['shotFields', s1, 'estimatedMinutes', 0],
      ['shotFields', s1, 'equipment.camera', '+CMD()'],
      ['shotFields', s1, 'equipment.lighting', '-1+1'],
      ['shotFields', s1, 'equipment.support', '@SUM(A1:A2)'],
      ['shotFields', s1, 'equipment.other', '\tTAB'],
    ]);
    productionText(project, 'shotNotes', docId, s1)!.insert(0, '=1+1 日本語 notes');
    // builder: estimatedMinutes is not an anchorShot option (defaults to null).
    anchorShot(project, docId, source, ['l1'], () => false, {
      title: 'Unknown time shot',
    });

    const { active } = projectShots(project, docId, source);
    const csv = shotsCsv(active, longTitle);
    const lines = csv.trim().split(/\r?\n/);
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain("'=HYPERLINK");
    expect(lines[1]).toContain("'+CMD()");
    expect(lines[1]).toContain("'-1+1");
    expect(lines[1]).toContain("'@SUM(A1:A2)");
    expect(lines[1]).toContain("'\tTAB");
    expect(lines[1]).toContain("'=1+1 日本語 notes");
    const headers = lines[0].split(",");
    const estIdx = headers.findIndex(h => /minutes/i.test(h));
    expect(estIdx).toBeGreaterThan(-1);
    expect(lines[1]).toContain(",0,");
    expect(lines[2].split(",")[estIdx]).toBe("");

    const fontDir = join(process.cwd(), 'packages/shared/fonts');
    const loadFont = (file: string) => new Uint8Array(readFileSync(join(fontDir, file)));
    const pdfBytes = await shotsPdf(active, longTitle, loadFont, { paper: 'Letter' });
    const extracted = execFileSync('pdftotext', ['-', '-'], { input: Buffer.from(pdfBytes) }).toString('utf8');
    expect(extracted).toContain('2 shots / 0 min / 1 unestimated');
    expect(extracted).toContain('Unknown');
    expect(extracted).toContain('日本語');
    for (const word of longTitle.split(' ')) {
      expect(extracted).toContain(word);
    }

    const onePdf = await shotsPdf([active[0]], 'Single Shot Title', loadFont);
    const oneText = execFileSync('pdftotext', ['-', '-'], { input: Buffer.from(onePdf) }).toString('utf8');
    expect(oneText).toContain('1 shot / 0 min / 0 unestimated');
    expect(oneText).not.toContain('1 shots');
  });
});
