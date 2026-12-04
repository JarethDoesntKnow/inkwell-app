import { describe, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
// builder: @inkwell/shared root barrel was split into kernel and module subpath exports
import {
  FRAGMENT,
  lineText,
  replaceScriptInYdoc,
  seqIds,
  ydocToScript,
  type Block,
  type Line,
} from '@inkwell/shared/kernel';
import { sceneList } from '@inkwell/shared/modules/pagination';
import { parseFountain } from '@inkwell/shared/modules/transfer';

// builder: yops moved to kernel/document/mutations.ts (factory) and scriptHistory moved to kernel/editor/undo.ts
import { createSceneMutations, sceneSpan } from './mutations.js';
import { scriptHistory } from '../editor/undo.js';

const toastMock = vi.fn();
const {
  moveScene,
  moveSceneAfter,
  moveSceneBeforeSection,
  moveSceneToSection,
  moveSceneToSectionEnd,
  unlocked,
} = createSceneMutations({
  actor: () => 'me',
  lockedByOther: (holder, me) => !!holder && holder !== me,
  onLockRefused: () => toastMock('locked', 'error'),
  revisions: {
    draftOf: () => null,
    line: () => new Y.XmlElement('line'),
    replaceText: () => {},
    deleteTracked: () => {},
  },
});

function makeDoc(fountain: string) {
  const ydoc = new Y.Doc();
  const parsed = parseFountain(fountain, { genId: seqIds() });
  replaceScriptInYdoc(ydoc, parsed);
  return ydoc;
}

function summarize(ydoc: Y.Doc): string[] {
  const doc = ydocToScript(ydoc);
  return doc.blocks.map((b) => {
    if (b.kind !== 'line') return `columns:${b.id}`;
    const lvl = b.type === 'section' ? `#${b.level || 1}` : '';
    return `${b.type}${lvl}:${lineText(b)}`;
  });
}

function findId(ydoc: Y.Doc, type: string, text: string): string {
  const doc = ydocToScript(ydoc);
  const b = doc.blocks.find(
    (x): x is Line => x.kind === 'line' && x.type === type && lineText(x) === text,
  );
  if (!b) throw new Error(`Block not found: ${type}:${text}`);
  return b.id;
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('yops scene moves across sections', () => {
  test('moving the last scene of Act 1 into Act 2 and the first scene of Act 2 into Act 1', () => {
    const ydoc = makeDoc(
      [
        '# ACT ONE',
        '= Act 1 overview',
        '',
        '[[Act 1 note]]',
        '',
        'INT. KITCHEN - DAY',
        '= Kitchen synopsis',
        'Alice brews coffee.',
        '',
        'EXT. PORCH - DAY',
        '= Porch synopsis',
        'Rain falls.',
        '',
        '# ACT TWO',
        '= Act 2 overview',
        '',
        '[[Act 2 note]]',
        '',
        'INT. OFFICE - DAY',
        '= Office synopsis',
        'Bob answers the phone.',
        '',
        'EXT. ROOF - NIGHT',
        'Wind howls.',
      ].join('\n'),
    );
    const porch = findId(ydoc, 'scene', 'EXT. PORCH - DAY');
    const office = findId(ydoc, 'scene', 'INT. OFFICE - DAY');
    const act1 = findId(ydoc, 'section', 'ACT ONE');
    const act2 = findId(ydoc, 'section', 'ACT TWO');

    // Last scene of Act 1 -> start of Act 2 (via section heading)
    moveSceneToSection(ydoc, porch, act2);
    expect(summarize(ydoc)).toEqual([
      'section#1:ACT ONE',
      'synopsis:Act 1 overview',
      'note:Act 1 note',
      'scene:INT. KITCHEN - DAY',
      'synopsis:Kitchen synopsis',
      'action:Alice brews coffee.',
      'section#1:ACT TWO',
      'synopsis:Act 2 overview',
      'note:Act 2 note',
      'scene:EXT. PORCH - DAY',
      'synopsis:Porch synopsis',
      'action:Rain falls.',
      'scene:INT. OFFICE - DAY',
      'synopsis:Office synopsis',
      'action:Bob answers the phone.',
      'scene:EXT. ROOF - NIGHT',
      'action:Wind howls.',
    ]);

    // First original scene of Act 2 (Office) -> start of Act 1
    moveSceneToSection(ydoc, office, act1);
    expect(summarize(ydoc)).toEqual([
      'section#1:ACT ONE',
      'synopsis:Act 1 overview',
      'note:Act 1 note',
      'scene:INT. OFFICE - DAY',
      'synopsis:Office synopsis',
      'action:Bob answers the phone.',
      'scene:INT. KITCHEN - DAY',
      'synopsis:Kitchen synopsis',
      'action:Alice brews coffee.',
      'section#1:ACT TWO',
      'synopsis:Act 2 overview',
      'note:Act 2 note',
      'scene:EXT. PORCH - DAY',
      'synopsis:Porch synopsis',
      'action:Rain falls.',
      'scene:EXT. ROOF - NIGHT',
      'action:Wind howls.',
    ]);

    // Moving the last scene of Act 1 onto the first scene of Act 2 moves it into Act 2 before that scene
    const kitchen = findId(ydoc, 'scene', 'INT. KITCHEN - DAY');
    moveScene(ydoc, kitchen, porch);
    expect(summarize(ydoc)).toEqual([
      'section#1:ACT ONE',
      'synopsis:Act 1 overview',
      'note:Act 1 note',
      'scene:INT. OFFICE - DAY',
      'synopsis:Office synopsis',
      'action:Bob answers the phone.',
      'section#1:ACT TWO',
      'synopsis:Act 2 overview',
      'note:Act 2 note',
      'scene:INT. KITCHEN - DAY',
      'synopsis:Kitchen synopsis',
      'action:Alice brews coffee.',
      'scene:EXT. PORCH - DAY',
      'synopsis:Porch synopsis',
      'action:Rain falls.',
      'scene:EXT. ROOF - NIGHT',
      'action:Wind howls.',
    ]);
    ydoc.destroy();
  });

  test('moving into an empty act (middle and trailing) keeps act synopses and notes in place', () => {
    const ydoc = makeDoc(
      [
        '# ACT ONE',
        '= Act 1 synopsis',
        '',
        'INT. ROOM 1 - DAY',
        '= Room 1 synopsis',
        'Action 1.',
        '',
        '# ACT TWO',
        '= Act 2 synopsis',
        '',
        '[[Act 2 note]]',
        '',
        '# ACT THREE',
        '= Act 3 synopsis',
        '',
        '[[Act 3 note]]',
      ].join('\n'),
    );
    const s1 = findId(ydoc, 'scene', 'INT. ROOM 1 - DAY');
    const act2 = findId(ydoc, 'section', 'ACT TWO');
    const act3 = findId(ydoc, 'section', 'ACT THREE');

    // Move into empty middle Act 2
    moveSceneToSection(ydoc, s1, act2);
    expect(summarize(ydoc)).toEqual([
      'section#1:ACT ONE',
      'synopsis:Act 1 synopsis',
      'section#1:ACT TWO',
      'synopsis:Act 2 synopsis',
      'note:Act 2 note',
      'scene:INT. ROOM 1 - DAY',
      'synopsis:Room 1 synopsis',
      'action:Action 1.',
      'section#1:ACT THREE',
      'synopsis:Act 3 synopsis',
      'note:Act 3 note',
    ]);

    // Move into empty trailing Act 3
    moveSceneToSection(ydoc, s1, act3);
    expect(summarize(ydoc)).toEqual([
      'section#1:ACT ONE',
      'synopsis:Act 1 synopsis',
      'section#1:ACT TWO',
      'synopsis:Act 2 synopsis',
      'note:Act 2 note',
      'section#1:ACT THREE',
      'synopsis:Act 3 synopsis',
      'note:Act 3 note',
      'scene:INT. ROOM 1 - DAY',
      'synopsis:Room 1 synopsis',
      'action:Action 1.',
    ]);
    ydoc.destroy();
  });

  test('moving to the end of an act places the scene before the next act heading', () => {
    const ydoc = makeDoc(
      [
        '# ACT ONE',
        '= Act 1 syn',
        '',
        'INT. S1 - DAY',
        '= S1 syn',
        'One.',
        '',
        'INT. S2 - DAY',
        '= S2 syn',
        'Two.',
        '',
        '# ACT TWO',
        '= Act 2 syn',
        '',
        'INT. S3 - DAY',
        'Three.',
        '',
        '# ACT THREE',
        '= Act 3 syn',
      ].join('\n'),
    );
    const s1 = findId(ydoc, 'scene', 'INT. S1 - DAY');
    const s3 = findId(ydoc, 'scene', 'INT. S3 - DAY');
    const act1 = findId(ydoc, 'section', 'ACT ONE');
    const act2 = findId(ydoc, 'section', 'ACT TWO');
    const act3 = findId(ydoc, 'section', 'ACT THREE');

    // Move S3 from Act 2 to the end of Act 1 via moveSceneToSectionEnd
    moveSceneToSectionEnd(ydoc, s3, act1);
    expect(summarize(ydoc)).toEqual([
      'section#1:ACT ONE',
      'synopsis:Act 1 syn',
      'scene:INT. S1 - DAY',
      'synopsis:S1 syn',
      'action:One.',
      'scene:INT. S2 - DAY',
      'synopsis:S2 syn',
      'action:Two.',
      'scene:INT. S3 - DAY',
      'action:Three.',
      'section#1:ACT TWO',
      'synopsis:Act 2 syn',
      'section#1:ACT THREE',
      'synopsis:Act 3 syn',
    ]);

    // Move S1 to the end of Act 1 via moveSceneBeforeSection(act2)
    moveSceneBeforeSection(ydoc, s1, act2);
    expect(summarize(ydoc)).toEqual([
      'section#1:ACT ONE',
      'synopsis:Act 1 syn',
      'scene:INT. S2 - DAY',
      'synopsis:S2 syn',
      'action:Two.',
      'scene:INT. S3 - DAY',
      'action:Three.',
      'scene:INT. S1 - DAY',
      'synopsis:S1 syn',
      'action:One.',
      'section#1:ACT TWO',
      'synopsis:Act 2 syn',
      'section#1:ACT THREE',
      'synopsis:Act 3 syn',
    ]);

    // Move S1 to the end of empty Act 3 via moveSceneToSectionEnd
    moveSceneToSectionEnd(ydoc, s1, act3);
    expect(summarize(ydoc)).toEqual([
      'section#1:ACT ONE',
      'synopsis:Act 1 syn',
      'scene:INT. S2 - DAY',
      'synopsis:S2 syn',
      'action:Two.',
      'scene:INT. S3 - DAY',
      'action:Three.',
      'section#1:ACT TWO',
      'synopsis:Act 2 syn',
      'section#1:ACT THREE',
      'synopsis:Act 3 syn',
      'scene:INT. S1 - DAY',
      'synopsis:S1 syn',
      'action:One.',
    ]);
    ydoc.destroy();
  });

  test('multi-level sections (act > sequence > beat): sceneSpan and moves keep all section levels intact', () => {
    const ydoc = makeDoc(
      [
        '# ACT ONE',
        '= Act 1 syn',
        '',
        '## SEQUENCE A',
        '= Seq A syn',
        '',
        'INT. ROOM 1 - DAY',
        '= Scene 1 synopsis',
        'Alice enters.',
        '',
        '### BEAT 2',
        '= Beat 2 synopsis',
        '',
        'INT. ROOM 2 - DAY',
        'Bob waits.',
        '',
        '## SEQUENCE B',
        '= Seq B syn',
        '',
        'INT. ROOM 3 - DAY',
        'Carol arrives.',
        '',
        '# ACT TWO',
        '= Act 2 syn',
      ].join('\n'),
    );
    const s1 = findId(ydoc, 'scene', 'INT. ROOM 1 - DAY');
    const s3 = findId(ydoc, 'scene', 'INT. ROOM 3 - DAY');
    const act1 = findId(ydoc, 'section', 'ACT ONE');
    const seqA = findId(ydoc, 'section', 'SEQUENCE A');
    const seqB = findId(ydoc, 'section', 'SEQUENCE B');
    const beat2 = findId(ydoc, 'section', 'BEAT 2');

    // sceneSpan stops at level-3 section BEAT 2
    const blocks = ydocToScript(ydoc).blocks;
    const beatIdx = blocks.findIndex((b: Block) => b.kind === 'line' && b.id === beat2);
    expect(sceneSpan(ydoc, s1)![1]).toBe(beatIdx);

    // End of SEQUENCE A stops before SEQUENCE B (level 2 <= 2), passing BEAT 2 (level 3 > 2)
    moveSceneToSectionEnd(ydoc, s3, seqA);
    expect(summarize(ydoc)).toEqual([
      'section#1:ACT ONE',
      'synopsis:Act 1 syn',
      'section#2:SEQUENCE A',
      'synopsis:Seq A syn',
      'scene:INT. ROOM 1 - DAY',
      'synopsis:Scene 1 synopsis',
      'action:Alice enters.',
      'section#3:BEAT 2',
      'synopsis:Beat 2 synopsis',
      'scene:INT. ROOM 2 - DAY',
      'action:Bob waits.',
      'scene:INT. ROOM 3 - DAY',
      'action:Carol arrives.',
      'section#2:SEQUENCE B',
      'synopsis:Seq B syn',
      'section#1:ACT TWO',
      'synopsis:Act 2 syn',
    ]);

    // End of ACT ONE stops before ACT TWO (level 1 <= 1), passing SEQUENCE B (level 2 > 1)
    moveSceneToSectionEnd(ydoc, s1, act1);
    expect(summarize(ydoc)).toEqual([
      'section#1:ACT ONE',
      'synopsis:Act 1 syn',
      'section#2:SEQUENCE A',
      'synopsis:Seq A syn',
      'section#3:BEAT 2',
      'synopsis:Beat 2 synopsis',
      'scene:INT. ROOM 2 - DAY',
      'action:Bob waits.',
      'scene:INT. ROOM 3 - DAY',
      'action:Carol arrives.',
      'section#2:SEQUENCE B',
      'synopsis:Seq B syn',
      'scene:INT. ROOM 1 - DAY',
      'synopsis:Scene 1 synopsis',
      'action:Alice enters.',
      'section#1:ACT TWO',
      'synopsis:Act 2 syn',
    ]);

    // Before SEQUENCE B puts ROOM 1 back at end of SEQUENCE A (after ROOM 3)
    moveSceneBeforeSection(ydoc, s1, seqB);
    expect(summarize(ydoc)).toEqual([
      'section#1:ACT ONE',
      'synopsis:Act 1 syn',
      'section#2:SEQUENCE A',
      'synopsis:Seq A syn',
      'section#3:BEAT 2',
      'synopsis:Beat 2 synopsis',
      'scene:INT. ROOM 2 - DAY',
      'action:Bob waits.',
      'scene:INT. ROOM 3 - DAY',
      'action:Carol arrives.',
      'scene:INT. ROOM 1 - DAY',
      'synopsis:Scene 1 synopsis',
      'action:Alice enters.',
      'section#2:SEQUENCE B',
      'synopsis:Seq B syn',
      'section#1:ACT TWO',
      'synopsis:Act 2 syn',
    ]);
    ydoc.destroy();
  });

  test('moveSceneAfter places a scene after the target inside the target\'s act (including before the next act)', () => {
    const ydoc = makeDoc(
      [
        '# ACT ONE',
        '= Act 1 syn',
        '',
        'INT. S1 - DAY',
        'One.',
        '',
        'INT. S2 - DAY',
        'Two.',
        '',
        '# ACT TWO',
        '= Act 2 syn',
        '',
        'INT. S3 - DAY',
        'Three.',
        '',
        'INT. S4 - DAY',
        'Four.',
      ].join('\n'),
    );
    const history = scriptHistory(ydoc);
    const s1 = findId(ydoc, 'scene', 'INT. S1 - DAY');
    const s2 = findId(ydoc, 'scene', 'INT. S2 - DAY');
    const s3 = findId(ydoc, 'scene', 'INT. S3 - DAY');
    const s4 = findId(ydoc, 'scene', 'INT. S4 - DAY');

    // Already directly after S1 -> no-op (undo stack stays empty)
    moveSceneAfter(ydoc, s2, s1);
    expect(history.canUndo()).toBe(false);

    // Move S3 (first scene of Act 2) after S2 (last scene of Act 1) -> lands at end of Act 1 before ACT TWO
    moveSceneAfter(ydoc, s3, s2);
    expect(summarize(ydoc)).toEqual([
      'section#1:ACT ONE',
      'synopsis:Act 1 syn',
      'scene:INT. S1 - DAY',
      'action:One.',
      'scene:INT. S2 - DAY',
      'action:Two.',
      'scene:INT. S3 - DAY',
      'action:Three.',
      'section#1:ACT TWO',
      'synopsis:Act 2 syn',
      'scene:INT. S4 - DAY',
      'action:Four.',
    ]);

    // Move S1 (from Act 1) after S4 (last scene of Act 2 / script) -> lands at end of Act 2
    moveSceneAfter(ydoc, s1, s4);
    expect(summarize(ydoc)).toEqual([
      'section#1:ACT ONE',
      'synopsis:Act 1 syn',
      'scene:INT. S2 - DAY',
      'action:Two.',
      'scene:INT. S3 - DAY',
      'action:Three.',
      'section#1:ACT TWO',
      'synopsis:Act 2 syn',
      'scene:INT. S4 - DAY',
      'action:Four.',
      'scene:INT. S1 - DAY',
      'action:One.',
    ]);

    // Swap adjacent scenes within Act 1 (S2 after S3)
    moveSceneAfter(ydoc, s2, s3);
    expect(summarize(ydoc)).toEqual([
      'section#1:ACT ONE',
      'synopsis:Act 1 syn',
      'scene:INT. S3 - DAY',
      'action:Three.',
      'scene:INT. S2 - DAY',
      'action:Two.',
      'section#1:ACT TWO',
      'synopsis:Act 2 syn',
      'scene:INT. S4 - DAY',
      'action:Four.',
      'scene:INT. S1 - DAY',
      'action:One.',
    ]);
    ydoc.destroy();
  });

  test('unknown target ids and no-op moves leave the document and undo stack untouched', () => {
    const ydoc = makeDoc(
      ['# ACT ONE', '', 'INT. ROOM 1 - DAY', 'A.', '', '# ACT TWO', '', 'INT. ROOM 2 - DAY', 'B.'].join('\n'),
    );
    const history = scriptHistory(ydoc);
    const before = summarize(ydoc);
    const s1 = findId(ydoc, 'scene', 'INT. ROOM 1 - DAY');
    const s2 = findId(ydoc, 'scene', 'INT. ROOM 2 - DAY');
    const act1 = findId(ydoc, 'section', 'ACT ONE');
    const act2 = findId(ydoc, 'section', 'ACT TWO');

    moveScene(ydoc, s1, 'missing-scene');
    moveSceneAfter(ydoc, s1, 'missing-scene');
    moveSceneAfter(ydoc, s1, s1);
    moveSceneToSection(ydoc, s2, 'missing-section');
    moveSceneToSectionEnd(ydoc, s1, 'missing-section');
    moveSceneBeforeSection(ydoc, s1, 'missing-section');
    // Already at start/end of Act 1 and end of script
    moveSceneToSection(ydoc, s1, act1);
    moveSceneToSectionEnd(ydoc, s1, act1);
    moveSceneBeforeSection(ydoc, s1, act2);
    moveScene(ydoc, s2, null);

    expect(summarize(ydoc)).toEqual(before);
    expect(history.canUndo()).toBe(false);
    ydoc.destroy();
  });

  test('undo and redo restore cross-act moves in a single step', () => {
    const ydoc = makeDoc(
      [
        '# ACT ONE',
        '= Act 1 syn',
        '',
        'INT. S1 - DAY',
        '= S1 syn',
        'One.',
        '',
        '# ACT TWO',
        '= Act 2 syn',
        '',
        'INT. S2 - DAY',
        'Two.',
        '',
        '# ACT THREE',
      ].join('\n'),
    );
    const history = scriptHistory(ydoc);
    const initial = summarize(ydoc);
    const s1 = findId(ydoc, 'scene', 'INT. S1 - DAY');
    const act3 = findId(ydoc, 'section', 'ACT THREE');

    moveSceneToSection(ydoc, s1, act3);
    const moved = summarize(ydoc);
    expect(moved).not.toEqual(initial);
    expect(history.canUndo()).toBe(true);

    history.undo();
    expect(summarize(ydoc)).toEqual(initial);
    expect(history.canRedo()).toBe(true);

    history.redo();
    expect(summarize(ydoc)).toEqual(moved);
    ydoc.destroy();
  });

  test('locked scenes cannot pass unlocked() guard', () => {
    toastMock.mockClear();
    const ydoc = makeDoc(['# ACT ONE', '', 'INT. LOCKED - DAY', 'Action.'].join('\n'));
    const f = ydoc.getXmlFragment(FRAGMENT);
    const action = f.toArray()[2] as Y.XmlElement;
    action.setAttribute('lockedBy', 'other-user');
    const lockedId = findId(ydoc, 'scene', 'INT. LOCKED - DAY');
    expect(unlocked(ydoc, lockedId)).toBe(false);
    expect(toastMock).toHaveBeenCalledTimes(1);
    ydoc.destroy();
  });

  test('sceneList does not attach a following act synopsis to the preceding scene', () => {
    const ydoc = makeDoc(
      [
        '# ACT ONE',
        '= Act one overview',
        '',
        'INT. ROOM 1 - DAY',
        'Alice enters.',
        '',
        '# ACT TWO',
        '= Act two overview',
        '',
        'INT. ROOM 2 - DAY',
        '= Room two synopsis',
        'Bob enters.',
      ].join('\n'),
    );
    const scenes = sceneList(ydocToScript(ydoc));
    expect(scenes.map((s) => ({ heading: s.heading, synopsis: s.synopsis }))).toEqual([
      { heading: 'INT. ROOM 1 - DAY', synopsis: '' },
      { heading: 'INT. ROOM 2 - DAY', synopsis: 'Room two synopsis' },
    ]);
    ydoc.destroy();
  });

  test('property fuzz: random sequences of cross-act moves preserve every block, section order, section notes/synopses, and scene spans', () => {
    const rand = mulberry32(20261129);
    for (let trial = 0; trial < 15; trial++) {
      const ydoc = makeDoc(
        [
          '# ACT ONE',
          '= Act 1 syn',
          '',
          '[[Act 1 note]]',
          '',
          '## SEQ 1A',
          '= Seq 1A syn',
          '',
          'INT. S1 - DAY',
          '= S1 syn',
          '[[S1 note]]',
          'Action 1.',
          '',
          'INT. S2 - NIGHT',
          'Action 2.',
          '',
          '### BEAT 1B',
          '= Beat 1B syn',
          '',
          'INT. S3 - DAY',
          '= S3 syn',
          'Action 3.',
          '',
          '# ACT TWO',
          '= Act 2 syn',
          '',
          '[[Act 2 note]]',
          '',
          'INT. S4 - DAY',
          'Action 4.',
          '',
          '# ACT THREE',
          '= Act 3 syn',
          '',
          '[[Act 3 note]]',
        ].join('\n'),
      );
      const history = scriptHistory(ydoc);
      const initialBlocks = ydocToScript(ydoc).blocks;
      const initialIds = initialBlocks.map((b) => b.id);
      const sectionOrder = initialBlocks
        .filter((b): b is Line => b.kind === 'line' && b.type === 'section')
        .map((b) => b.id);
      const sceneIds = initialBlocks
        .filter((b): b is Line => b.kind === 'line' && b.type === 'scene')
        .map((b) => b.id);

      // Snapshot each section's own header + immediate synopses/notes
      const sectionHeaders = new Map<string, string[]>();
      for (let i = 0; i < initialBlocks.length; i++) {
        const b = initialBlocks[i];
        if (b.kind === 'line' && b.type === 'section') {
          const group = [b.id];
          let j = i + 1;
          while (
            j < initialBlocks.length &&
            initialBlocks[j].kind === 'line' &&
            ['synopsis', 'note'].includes((initialBlocks[j] as Line).type)
          ) {
            group.push(initialBlocks[j].id);
            j++;
          }
          sectionHeaders.set(b.id, group);
        }
      }

      // Snapshot each scene's own block id sequence
      const sceneBlocks = new Map<string, string[]>();
      for (const sid of sceneIds) {
        const [s, e] = sceneSpan(ydoc, sid)!;
        sceneBlocks.set(
          sid,
          initialBlocks.slice(s, e).map((b) => b.id),
        );
      }

      const verifyInvariants = () => {
        const curBlocks = ydocToScript(ydoc).blocks;
        const curIds = curBlocks.map((b) => b.id);
        // Every block appears exactly once
        expect(curIds.length).toBe(initialIds.length);
        expect(new Set(curIds)).toEqual(new Set(initialIds));

        // Sections stay in their exact relative order
        const curSections = curBlocks
          .filter((b): b is Line => b.kind === 'line' && b.type === 'section')
          .map((b) => b.id);
        expect(curSections).toEqual(sectionOrder);

        // Every section keeps its own synopses and notes directly after it
        for (const [secId, expectedGroup] of sectionHeaders) {
          const idx = curIds.indexOf(secId);
          expect(idx).toBeGreaterThanOrEqual(0);
          expect(curIds.slice(idx, idx + expectedGroup.length)).toEqual(expectedGroup);
        }

        // Every scene keeps its own blocks contiguous and in exact order
        for (const [sid, expectedSceneIds] of sceneBlocks) {
          const span = sceneSpan(ydoc, sid);
          expect(span).not.toBeNull();
          expect(curIds.slice(span![0], span![1])).toEqual(expectedSceneIds);
        }
      };

      for (let step = 0; step < 40; step++) {
        const op = Math.floor(rand() * 7);
        const sid = sceneIds[Math.floor(rand() * sceneIds.length)];
        const secId = sectionOrder[Math.floor(rand() * sectionOrder.length)];
        if (op === 0) {
          const target = rand() < 0.25 ? null : sceneIds[Math.floor(rand() * sceneIds.length)];
          moveScene(ydoc, sid, target);
        } else if (op === 1) {
          const target = sceneIds[Math.floor(rand() * sceneIds.length)];
          moveSceneAfter(ydoc, sid, target);
        } else if (op === 2) {
          moveSceneToSection(ydoc, sid, secId);
        } else if (op === 3) {
          moveSceneToSectionEnd(ydoc, sid, secId);
        } else if (op === 4) {
          moveSceneBeforeSection(ydoc, sid, secId);
        } else if (op === 5 && history.canUndo()) {
          history.undo();
        } else if (op === 6 && history.canRedo()) {
          history.redo();
        }
        verifyInvariants();
      }
      ydoc.destroy();
    }
  });
});
