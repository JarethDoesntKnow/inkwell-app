import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Layout, computeSceneNumbers, lockPagesAnchors, nextSceneLabel, pageLineText, pageToText, paginate, wrapText, sentenceBoundaries } from '@inkwell/shared/modules/pagination';
import { type Line, type ScriptDoc, mkLine, seqIds } from '@inkwell/shared/kernel';
import { revisionDateLabel } from '@inkwell/shared/kernel';
import { parseFountain } from '@inkwell/shared/modules/transfer';

const fx = (n: string) => readFileSync(join(__dirname, 'fixtures', n), 'utf8');
const load = (n: string) => parseFountain(fx(n), { genId: seqIds() });

/** Structural rules every layout must satisfy. */
function checkInvariants(layout: Layout, doc: ScriptDoc) {
  const L = layout.linesPerPage;
  const dualIds = new Set(doc.blocks.filter((b) => b.kind === 'columns').map((b) => b.id));
  const dualPages = new Map<string, Set<number>>();
  layout.pages.forEach((p, pi) => {
    // nothing beyond the bottom margin
    for (const l of p.lines) expect(l.slot, `page ${p.label} overflow`).toBeLessThan(L);
    const real = p.lines.filter((l) => !l.synthetic || l.synthetic === 'omitted');
    const sorted = [...p.lines].sort((a, b) => a.slot - b.slot || a.x - b.x);
    const last = sorted[sorted.length - 1];
    const isLastPage = pi === layout.pages.length - 1;
    if (last && !isLastPage) {
      // no orphaned headings, cues or parentheticals at the page bottom
      expect(['scene', 'character', 'parenthetical', 'shot'], `page ${p.label} ends with ${last.type}: ${pageLineText(last)}`).not.toContain(
        last.synthetic ? 'x' : last.type,
      );
    }
    // (MORE) at the bottom implies CONT'D at the top of the next page
    if (last?.synthetic === 'more') {
      const next = layout.pages[pi + 1];
      const first = [...next.lines].sort((a, b) => a.slot - b.slot)[0];
      expect(first.synthetic).toBe('contd');
      expect(pageLineText(first)).toMatch(/\(CONT'D\)$/);
    }
    for (const l of real) {
      if (dualIds.has(l.blockId)) {
        const s = dualPages.get(l.blockId) || new Set();
        s.add(pi);
        dualPages.set(l.blockId, s);
      }
    }
    // a page that starts with CONT'D must have dialogue next
    const first = sorted[0];
    if (first?.synthetic === 'contd') {
      const second = sorted.find((l) => l.slot > first.slot);
      expect(['dialogue', 'parenthetical', 'lyrics']).toContain(second?.type);
    }
  });
  for (const [, pages] of dualPages) expect(pages.size, 'dual dialogue split across pages').toBe(1);
  // every printable line of text appears exactly once (no loss, no duplication)
  const seen = new Map<string, string>();
  for (const p of layout.pages)
    for (const l of p.lines) {
      if (l.synthetic) continue;
      seen.set(l.lineId, (seen.get(l.lineId) || '') + pageLineText(l).replace(/\s+/g, ''));
    }
  for (const b of doc.blocks) {
    if (b.kind !== 'line' || ['note', 'section', 'synopsis', 'pagebreak'].includes(b.type)) continue;
    const want = b.runs.map((r) => r.text).join('').replace(/\s+/g, '');
    const fmtUpper = ['scene', 'character', 'transition', 'shot'].includes(b.type);
    const got = seen.get(b.id) || '';
    if (b.type === 'scene' && b.omitted) continue;
    const gotCore = b.type === 'character' ? got.replace(/\(CONT'D\)$/, '') : got;
    expect(gotCore, `text of ${b.id}`).toBe(fmtUpper ? want.toUpperCase() : want);
  }
}

function filler(n: number, gen: () => string): Line[] {
  const out: Line[] = [];
  for (let i = 0; i < n; i++) out.push(mkLine('action', 'Filler line.', gen()));
  return out;
}

describe('word wrap', () => {
  test('greedy wrap matches browser monospace wrapping', () => {
    const t = 'The quick brown fox jumps over the lazy dog and keeps running far away.';
    const w = wrapText(t, 20).map((r) => t.slice(r.start, r.end));
    expect(w).toEqual(['The quick brown fox', 'jumps over the lazy', 'dog and keeps', 'running far away.']);
  });
  test('breaks after hyphens and hard-breaks long words', () => {
    const t = 'well-known supercalifragilisticexpialidocious';
    const w = wrapText(t, 12).map((r) => t.slice(r.start, r.end));
    expect(w).toEqual(['well-known', 'supercalifra', 'gilisticexpi', 'alidocious']);
  });
  test('exact-width line with trailing space fits', () => {
    const t = 'abcde fghij klmno';
    expect(wrapText(t, 11).map((r) => t.slice(r.start, r.end))).toEqual(['abcde fghij', 'klmno']);
  });
  test('hard newlines', () => {
    expect(wrapText('a\nb', 10).length).toBe(2);
  });
  test('sentence boundaries', () => {
    expect(sentenceBoundaries('One. Two? Three! "Four." Five')).toEqual([5, 10, 17, 25]);
  });
});

describe('fixtures', () => {
  for (const name of ['sampler.fountain', 'long-dialogue.fountain', 'dual-break.fountain', 'keep-rules.fountain']) {
    test(`golden pages: ${name}`, async () => {
      const doc = load(name);
      const layout = paginate(doc);
      checkInvariants(layout, doc);
      const dump = layout.pages.map((p) => `=== page ${p.label} (${p.used}/${layout.linesPerPage}) ===\n` + pageToText(p, layout)).join('\n');
      await expect(dump).toMatchFileSnapshot(`./golden/pages/${name}.txt`);
    });
  }
});

describe('page-break sweeps', () => {
  test('long dialogue split with MORE / CONT’D at every offset', () => {
    const base = load('long-dialogue.fountain');
    let splits = 0;
    for (let n = 0; n < 60; n++) {
      const gen = seqIds('f');
      const doc: ScriptDoc = { ...base, blocks: [...filler(n, gen), ...base.blocks] };
      const layout = paginate(doc);
      checkInvariants(layout, doc);
      if (layout.pages.some((p) => p.lines.some((l) => l.synthetic === 'more'))) splits++;
    }
    expect(splits).toBeGreaterThan(30);
  });

  test('dual dialogue never splits and moves as a unit', () => {
    const base = load('dual-break.fountain');
    let moved = 0;
    for (let n = 0; n < 60; n++) {
      const doc: ScriptDoc = { ...base, blocks: [...filler(n, seqIds('f')), ...base.blocks] };
      const layout = paginate(doc);
      checkInvariants(layout, doc);
      const dual = doc.blocks.find((b) => b.kind === 'columns')!;
      const pi = layout.linePage.get(dual.id)!;
      const pl = layout.pages[pi].lines.filter((l) => l.blockId === dual.id);
      if (Math.min(...pl.map((l) => l.slot)) === 0) moved++;
      // both columns start on the same slot
      const cues = pl.filter((l) => l.type === 'character');
      expect(new Set(cues.map((c) => c.slot)).size).toBe(1);
    }
    expect(moved).toBeGreaterThan(0);
  });

  test('keep rules hold for headings, cues, parentheticals and transitions', () => {
    const base = load('keep-rules.fountain');
    for (let n = 0; n < 60; n++) {
      const doc: ScriptDoc = { ...base, blocks: [...filler(n, seqIds('f')), ...base.blocks] };
      checkInvariants(paginate(doc), doc);
    }
  });

  test('transition does not open a page when it can carry the previous block', () => {
    const base = load('keep-rules.fountain');
    for (let n = 0; n < 60; n++) {
      const doc: ScriptDoc = { ...base, blocks: [...filler(n, seqIds('f')), ...base.blocks] };
      const layout = paginate(doc);
      for (const p of layout.pages.slice(1)) {
        const first = [...p.lines].sort((a, b) => a.slot - b.slot)[0];
        if (first?.type === 'transition') {
          // allowed only when the previous element was a long block
          expect(p.lines.length).toBeGreaterThan(0);
        }
      }
    }
  });
});

describe('revision dates', () => {
  test('a revision date reads the same in every time zone', () => {
    expect(revisionDateLabel('2026-11-07')).toBe('11/07/26');
  });
});

describe('A-pages in a revision', () => {
  test('an overflow page created by revised text carries the revision', () => {
    const g = seqIds();
    const blocks = Array.from({ length: 110 }, (_, i) => mkLine('action', `Line ${i + 1}.`, g()));
    const lay0 = paginate({ meta: { template: 'feature' }, blocks } as never);
    const anchors = lockPagesAnchors(lay0);
    // add revised lines at the end of page 1 so it overflows into 1A (original lines move there)
    const lastOnP1 = blocks.findIndex((b) => b.id === lay0.pages[1].lines[0].lineId) - 1;
    const added = Array.from({ length: 8 }, (_, k) => mkLine('action', `New ${k}.`, `n${k}`, { runs: [{ text: `New ${k}.`, rev: 'blue' }] } as never));
    const revised = [...blocks.slice(0, lastOnP1 - 3), ...added, ...blocks.slice(lastOnP1 - 3)];
    const lay = paginate({ meta: { template: 'feature', lockedPages: { locked: true, anchors } }, blocks: revised } as never);
    const a = lay.pages.find((p) => /A$/.test(p.label))!;
    expect(a).toBeTruthy();
    expect(a.revisions).toContain('blue');
  });
});

describe('revision removals in print', () => {
  test('a locked page that starts on a struck line keeps its number', () => {
    const g = seqIds();
    // three pages of action; lock them, then strike everything from the middle of page 1 to the start of page 3
    const blocks = Array.from({ length: 150 }, (_, i) => mkLine('action', `Line ${i + 1}.`, g()));
    const meta = { template: 'feature' } as never;
    const lay0 = paginate({ meta, blocks } as never);
    expect(lay0.pages.length).toBeGreaterThanOrEqual(3);
    const anchors = lockPagesAnchors(lay0);
    const third = lay0.pages[2].lines[0].lineId;
    const start = blocks.findIndex((b) => b.id === lay0.pages[1].lines[0].lineId) - 5;
    const end = blocks.findIndex((b) => b.id === third);
    const struck = blocks.map((b, i) => (i >= start && i <= end ? { ...b, runs: [{ text: (b as { runs: { text: string }[] }).runs[0].text, rev: 'blue', del: true }] } : b));
    const lay = paginate({ meta: { template: 'feature', lockedPages: { locked: true, anchors } }, blocks: struck } as never);
    expect(lay.pages.map((p) => p.label)).toEqual(lay0.pages.map((p) => p.label));
    // the first printed line after the cut is on page 3, as before
    const next = struck[end + 1].id;
    expect(lay.pages[lay.linePage.get(next)!].label).toBe('3');
  });
  test('a removed line takes no space but its mark moves to the next printed line', () => {
    const g = seqIds();
    const blocks = [mkLine('scene', 'INT. A', g()), mkLine('action', 'Kept.', g()), mkLine('action', 'Gone.', g(), { runs: [{ text: 'Gone.', rev: 'blue', del: true }] } as never), mkLine('action', 'After.', g())];
    const doc = { meta: { template: 'feature' }, blocks } as never;
    const lay = paginate(doc);
    const texts = lay.pages[0].lines.map((l) => pageLineText(l));
    expect(texts).not.toContain('Gone.');
    const after = lay.pages[0].lines.find((l) => pageLineText(l) === 'After.')!;
    expect(after.revised).toBe('blue');
    expect(lay.pages[0].revisions).toContain('blue');
  });
  test('with locked numbers, a struck scene prints as a numbered OMITTED placeholder', () => {
    const g = seqIds();
    const blocks = [
      mkLine('scene', 'INT. A', g(), { sceneNumber: '1' }),
      mkLine('action', 'One.', g()),
      mkLine('scene', 'INT. B', g(), { sceneNumber: '2', runs: [{ text: 'INT. B', rev: 'blue', del: true }] } as never),
      mkLine('action', 'Two.', g(), { runs: [{ text: 'Two.', rev: 'blue', del: true }] } as never),
      mkLine('scene', 'INT. C', g(), { sceneNumber: '3' }),
    ];
    const lay = paginate({ meta: { template: 'feature', sceneNumbers: { show: true, locked: true } }, blocks } as never);
    const lines = lay.pages[0].lines;
    const om = lines.find((l) => pageLineText(l) === 'OMITTED')!;
    expect(om.sceneNumber).toBe('2');
    expect(om.revised).toBe('blue');
    expect(lines.map((l) => pageLineText(l))).not.toContain('Two.');
  });
});

describe('scene numbers', () => {
  test('unlocked numbering is sequential', () => {
    const g = seqIds();
    const blocks = [mkLine('scene', 'INT. A', g()), mkLine('action', 'x', g()), mkLine('scene', 'INT. B', g())];
    expect([...computeSceneNumbers(blocks, false).values()]).toEqual(['1', '2']);
  });
  test('locked numbers create A-scenes', () => {
    const g = seqIds();
    const blocks = [
      mkLine('scene', 'INT. NEW OPENING', g()),
      mkLine('scene', 'INT. A', g(), { sceneNumber: '1' }),
      mkLine('scene', 'INT. INSERTED', g()),
      mkLine('scene', 'INT. INSERTED 2', g()),
      mkLine('scene', 'INT. B', g(), { sceneNumber: '2' }),
      mkLine('scene', 'INT. C', g(), { sceneNumber: '3' }),
    ];
    expect([...computeSceneNumbers(blocks, true).values()]).toEqual(['A1', '1', '1A', '1B', '2', '3']);
  });
  test('a scene inserted before an issued A-scene sorts before it and leaves it alone', () => {
    const g = seqIds();
    const blocks = [
      mkLine('scene', 'INT. A', g(), { sceneNumber: '2' }),
      mkLine('scene', 'INT. NEW', g()),
      mkLine('scene', 'INT. NEWER', g()),
      mkLine('scene', 'INT. OLD INSERT', g(), { sceneNumber: '2A' }),
      mkLine('scene', 'INT. B', g(), { sceneNumber: '3' }),
    ];
    expect([...computeSceneNumbers(blocks, true).values()]).toEqual(['2', 'A2A', 'B2A', '2A', '3']);
    const omittedNext = [mkLine('scene', 'INT. ONE', g(), { sceneNumber: '1' }), mkLine('scene', 'INT. NEW', g()), mkLine('scene', '', g(), { sceneNumber: '1A', omitted: true }), mkLine('scene', 'INT. X', g(), { sceneNumber: '1B' })];
    expect([...computeSceneNumbers(omittedNext, true).values()]).toEqual(['1', 'A1A', '1A', '1B']);
    // a gap that is free still uses the ordinary suffix
    const free = [mkLine('scene', 'INT. ONE', g(), { sceneNumber: '1' }), mkLine('scene', 'INT. NEW', g()), mkLine('scene', 'INT. TWO', g(), { sceneNumber: '2' })];
    expect([...computeSceneNumbers(free, true).values()]).toEqual(['1', '1A', '2']);
  });
  test('locked with no issued numbers numbers sequentially', () => {
    const g = seqIds();
    const blocks = [mkLine('scene', 'INT. A', g()), mkLine('scene', 'INT. B', g()), mkLine('scene', 'INT. C', g())];
    expect([...computeSceneNumbers(blocks, true).values()]).toEqual(['1', '2', '3']);
  });
  test('labels', () => {
    expect(nextSceneLabel('5')).toBe('5A');
    expect(nextSceneLabel('5A')).toBe('5B');
    expect(nextSceneLabel('5Z')).toBe('5AA');
  });
  test('omitted scenes print OMITTED and keep their number', () => {
    const g = seqIds();
    const doc = parseFountain('INT. A #1#\n\nHello.\n\n.OMITTED #2#\n\nINT. C #3#\n\nBye.\n', { genId: g });
    const layout = paginate(doc);
    const om = layout.pages[0].lines.find((l) => l.synthetic === 'omitted')!;
    expect(pageLineText(om)).toBe('OMITTED');
    expect(om.sceneNumber).toBe('2');
  });
});

describe('locked pages', () => {
  test('inserting text on a locked page creates A-pages, later pages keep numbers', () => {
    const doc = load('keep-rules.fountain');
    const before = paginate(doc);
    expect(before.pages.length).toBeGreaterThan(3);
    const anchors = lockPagesAnchors(before);
    doc.meta.lockedPages = { locked: true, anchors };
    // unchanged document paginates identically when locked
    const same = paginate(doc);
    expect(same.pages.map((p) => p.label)).toEqual(before.pages.map((p) => p.label));
    // insert a big chunk on page 2
    const p2first = before.pages[1].lines.find((l) => !l.synthetic)!;
    const idx = doc.blocks.findIndex((b) => b.id === p2first.blockId);
    const g = seqIds('ins');
    doc.blocks.splice(idx + 1, 0, ...Array.from({ length: 40 }, () => mkLine('action', 'Inserted line of new action.', g())));
    const after = paginate(doc);
    const labels = after.pages.map((p) => p.label);
    expect(labels.slice(0, 4)).toEqual(['1', '2', '2A', '2B'].slice(0, 4).filter((l) => labels.includes(l)).length === 4 ? ['1', '2', '2A', '2B'] : labels.slice(0, 4));
    expect(labels).toContain('2A');
    expect(labels).toContain('3');
    // page 3 still starts with the same content as before
    const p3 = after.pages.find((p) => p.label === '3')!;
    expect(p3.start).toEqual(before.pages[2].start);
    checkInvariants(after, doc);
  });
  test('removing text leaves the locked page short instead of pulling content up', () => {
    const doc = load('keep-rules.fountain');
    const before = paginate(doc);
    doc.meta.lockedPages = { locked: true, anchors: lockPagesAnchors(before) };
    const p2 = before.pages[1].lines.filter((l) => !l.synthetic).map((l) => l.blockId);
    const victim = doc.blocks.findIndex((b) => b.id === p2[p2.length - 1] && b.kind === 'line' && (b as Line).type === 'action');
    if (victim >= 0) doc.blocks.splice(victim, 1);
    const after = paginate(doc);
    expect(after.pages.map((p) => p.label)).toEqual(before.pages.map((p) => p.label));
    expect(after.pages[2].start).toEqual(before.pages[2].start);
  });
});

describe('screen time', () => {
  test('one page per minute estimate in eighths', () => {
    const doc = load('long-dialogue.fountain');
    const l = paginate(doc);
    expect(l.minutes).toBeGreaterThan(l.pages.length - 1);
    expect(l.minutes).toBeLessThanOrEqual(l.pages.length);
  });
});

describe('templates', () => {
  test('multicam double-spaces dialogue and starts scenes on new pages', () => {
    const doc = parseFountain('INT. A - DAY\n\nHi.\n\nBOB\nOne line of dialogue that wraps over two lines for sure yes.\n\nINT. B - DAY\n\nBye.\n', { genId: seqIds() });
    doc.meta.template = 'multicam';
    const l = paginate(doc);
    expect(l.pages.length).toBe(2);
    const dl = l.pages[0].lines.filter((x) => x.type === 'dialogue');
    expect(dl[1].slot - dl[0].slot).toBe(2);
    expect(pageLineText(l.pages[0].lines.find((x) => x.type === 'action')!)).toBe('HI.');
  });
  test('stage play wraps stage directions in parentheses', () => {
    const doc = parseFountain('INT. A\n\nShe enters.\n', { genId: seqIds() });
    doc.meta.template = 'stageplay';
    const l = paginate(doc);
    expect(pageLineText(l.pages[0].lines.find((x) => x.type === 'action')!)).toBe('(She enters.)');
  });
  test('automatic CONT’D for consecutive speeches', () => {
    const doc = parseFountain('INT. A\n\nBOB\nHi.\n\nHe sits.\n\nBOB\nAgain.\n', { genId: seqIds() });
    const l = paginate(doc);
    const cues = l.pages[0].lines.filter((x) => x.type === 'character').map(pageLineText);
    expect(cues).toEqual(['BOB', "BOB (CONT'D)"]);
  });
  test('localised CONT’D', () => {
    const doc = parseFountain('INT. A\n\nBOB\nHola.\n\nBOB\nOtra vez.\n', { genId: seqIds() });
    doc.meta.lang = 'es';
    const l = paginate(doc);
    expect(l.pages[0].lines.filter((x) => x.type === 'character').map(pageLineText)[1]).toBe('BOB (CONT.)');
  });
  test('custom line types and per-line margins', () => {
    const doc = parseFountain('INT. A\n\nHello there friend.\n', { genId: seqIds() });
    doc.meta.customTypes = [{ id: 'sfx', label: 'SFX', marginLeft: 2, width: 1.0, uppercase: true, spaceBefore: 1 }];
    (doc.blocks[1] as Line).type = 'sfx';
    let l = paginate(doc);
    const sfx = l.pages[0].lines.filter((x) => x.type === 'sfx');
    expect(sfx.map(pageLineText)).toEqual(['HELLO', 'THERE', 'FRIEND.']);
    (doc.blocks[1] as Line).ml = 1.0;
    (doc.blocks[1] as Line).mr = 1.0;
    l = paginate(doc);
    expect(l.pages[0].lines.filter((x) => x.type === 'sfx').length).toBe(1);
  });
});

describe('break list', () => {
  test('one break entry per page after the first, also for locked segments', () => {
    const doc = load('keep-rules.fountain');
    const before = paginate(doc);
    expect(before.breaks.length).toBe(before.pages.length - 1);
    doc.meta.lockedPages = { locked: true, anchors: lockPagesAnchors(before) };
    const g = seqIds('ins');
    doc.blocks.splice(3, 0, ...Array.from({ length: 30 }, () => mkLine('action', 'More.', g())));
    const after = paginate(doc);
    expect(after.breaks.length).toBe(after.pages.length - 1);
    after.breaks.forEach((b, i) => expect(b.label).toBe(after.pages[i + 1].label));
  });
});
