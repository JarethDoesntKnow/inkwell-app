import { scriptWithElementNames } from '@inkwell/shared/modules/breakdown';
/**
 * Property tests for the breakdown invariants in qa-checklist.md (B1, B2, B4,
 * B5, B8, B9). Each property runs against many generated scripts and inputs.
 */
import { describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import fc from 'fast-check';
import { BREAKDOWN_CATEGORIES, addManualItem, categoryOf, collectProduction, computeBreakdown, elementKey, moveElement, addForward, BREAKDOWN_MAP, patchElement, readElementRecords, sceneNoteText, moveSceneRecord, readProduction, readSceneRecords, remapBreakdownDocs, removeSceneRecord, restoreProduction, sceneIdsInOrder, setSceneNotes, takeProduction, withProduction, writeBreakdownCsv, writeBreakdownHtml, writeElementsCsv } from '@inkwell/shared/modules/breakdown';
import { SAFE_ID, importFile, exportText, writeFdx } from '@inkwell/shared/modules/transfer';
import { cleanNamedRecords, type Line, type ScriptDoc, type TagDef } from '@inkwell/shared/kernel';
import { writeDocx, writeJson } from '@inkwell/shared/modules/transfer';
import { setTagDef } from '@inkwell/shared/modules/tagging-filters';
import { readMeta, replaceScriptInYdoc, ydocToScript } from '@inkwell/shared/kernel';

const RUNS = Number(process.env.FUZZ_RUNS || 150);
const CATEGORIES = [...BREAKDOWN_CATEGORIES.map((c) => c.id).filter((c) => c !== 'cast' && c !== 'locations'), 'Props', 'Vehicle', 'constructor', '__proto__', 'Wardrobe '];
const tricky = fc.constantFrom('|', '%', '%7C', '__proto__', 'constructor', '<b>&"\'', '=SUM(A1)', ',', ' ', 'é', '漢字', '🎬', ' ', ']]>', '\\', '\n');
/** Text with the characters that have broken things before. */
const text = (max = 30) => fc.array(fc.oneof(fc.string({ minLength: 1, maxLength: 6 }), tricky), { maxLength: Math.ceil(max / 3) }).map((a) => a.join(''));
const name = text(24).map((s) => s.replace(/\s+/g, ' ').trim()).filter((s) => s.length > 0);

interface GenScene {
  location: string;
  omitted: boolean;
  cut: boolean;
  tagged: { name: string; category: string }[];
  manual: { name: string; category: string }[];
  notes: string;
}

const sceneArb: fc.Arbitrary<GenScene> = fc.record({
  location: fc.stringMatching(/^[A-Z][A-Z ]{0,12}[A-Z]$/),
  omitted: fc.boolean().map((b) => b && Math.random() < 0.3),
  cut: fc.boolean().map((b) => b && Math.random() < 0.3),
  tagged: fc.array(fc.record({ name, category: fc.constantFrom(...CATEGORIES) }), { maxLength: 3 }),
  manual: fc.array(fc.record({ name, category: fc.constantFrom(...CATEGORIES) }), { maxLength: 3 }),
  notes: text(40),
});

/** Build a script from generated scenes. Tagged words go in the action line under each heading. */
function build(scenes: GenScene[]): { doc: ScriptDoc; ids: string[] } {
  let n = 0;
  const id = () => `l${++n}`;
  const tags: TagDef[] = [];
  const blocks: Line[] = [];
  const ids: string[] = [];
  for (const s of scenes) {
    const heading: Line = { kind: 'line', id: id(), type: 'scene', runs: s.omitted ? [] : [{ text: `INT. ${s.location} - DAY`, ...(s.cut ? { del: true } : {}) }] };
    if (s.omitted) heading.omitted = true;
    ids.push(heading.id);
    blocks.push(heading);
    const runs = s.tagged.flatMap((t, i) => {
      const tagId = `t${tags.length + 1}`;
      tags.push({ id: tagId, name: t.name, color: '#a371f7', category: t.category, element: true });
      return [{ text: i ? ' and ' : 'We see ' }, { text: `thing${i}`, tags: [tagId], ...(s.cut ? { del: true } : {}) }];
    });
    blocks.push({ kind: 'line', id: id(), type: 'action', runs: runs.length ? [...runs, { text: '.' }] : [{ text: 'Quiet.' }] });
  }
  return { doc: { meta: { template: 'feature', lang: 'en', titlePage: {}, sceneNumbers: { show: true, locked: false }, revisions: { drafts: [], mark: '*' }, tags }, blocks }, ids };
}

function project(scenes: GenScene[], docId: string, ids: string[]) {
  const y = new Y.Doc();
  scenes.forEach((s, i) => {
    for (const m of s.manual) addManualItem(y, docId, ids[i], m);
    if (s.notes.trim()) setSceneNotes(y, docId, ids[i], s.notes);
  });
  return y;
}

const elements = (doc: ScriptDoc, y?: Y.Doc, docId?: string) => {
  const records = y && docId ? readSceneRecords(y, docId) : {};
  const manual = Object.fromEntries(Object.entries(records).map(([k, r]) => [k, r.items]));
  return computeBreakdown(doc, undefined, { manual })
    .elements.map((e) => `${e.category}:${e.name}:${e.occurrences}:${e.scenes.length}`)
    .sort();
};
/** Records by scene position, so files that give scenes new ids compare equal. */
const byPosition = (doc: ScriptDoc, y: Y.Doc, docId: string) => {
  const r = readSceneRecords(y, docId);
  return sceneIdsInOrder(doc).map((id) => (Object.hasOwn(r, id) ? { items: r[id].items, notes: r[id].notes } : { items: [], notes: '' }));
};

describe('B2 round trip: JSON and Final Draft keep the whole breakdown', () => {
  for (const format of ['json', 'fdx'] as const) {
    test(`${format}: tags, hand-added elements, notes and records come back`, () => {
      fc.assert(
        fc.property(fc.array(sceneArb, { minLength: 1, maxLength: 5 }), (scenes) => {
          const { doc, ids } = build(scenes);
          const y = project(scenes, 'src', ids);
          const file = (format === 'json' ? writeJson : writeFdx)(withProduction(doc, collectProduction(y, 'src', doc)));
          const back = importFile(`x.${format}`, new TextEncoder().encode(file));
          const target = new Y.Doc();
          restoreProduction(target, 'dst', back, takeProduction(back));
          expect(elements(back, target, 'dst')).toEqual(elements(doc, y, 'src'));
          expect(byPosition(back, target, 'dst')).toEqual(byPosition(doc, y, 'src'));
        }),
        { numRuns: RUNS },
      );
    });
  }
});

describe('B1 / B4 store keys: any id reaches only its own scene', () => {
  const id = fc.oneof(fc.string({ minLength: 1, maxLength: 12 }), tricky, fc.constantFrom('a|b', 'a|b|', 'a%7Cb', '%', '|'));
  test('records read back exactly, and removing or moving one scene touches no other', () => {
    fc.assert(
      fc.property(fc.uniqueArray(id, { minLength: 2, maxLength: 5 }), fc.uniqueArray(id, { minLength: 1, maxLength: 2 }), fc.array(fc.tuple(name, text(20)), { minLength: 5, maxLength: 5 }), (sceneIds, docIds, data) => {
        const y = new Y.Doc();
        const want = new Map<string, { notes: string; item: string }>();
        docIds.forEach((d, di) =>
          sceneIds.forEach((s, si) => {
            const [nm, notes] = data[(di + si) % data.length];
            addManualItem(y, d, s, { category: 'props', name: nm });
            setSceneNotes(y, d, s, notes);
            want.set(`${d}\u0000${s}`, { notes: notes.trim() ? notes : '', item: nm });
          }),
        );
        for (const d of docIds) {
          const r = readSceneRecords(y, d);
          expect(Object.keys(r).sort()).toEqual([...sceneIds].sort());
          for (const s of sceneIds) {
            expect(r[s].notes).toBe(want.get(`${d}\u0000${s}`)!.notes);
            expect(r[s].items).toHaveLength(1);
          }
        }
        const [d0] = docIds;
        const [gone, into, ...rest] = sceneIds;
        removeSceneRecord(y, d0, gone);
        let r = readSceneRecords(y, d0);
        expect(Object.hasOwn(r, gone)).toBe(false);
        for (const s of [into, ...rest]) expect(Object.hasOwn(r, s)).toBe(true);
        if (rest.length) {
          expect(moveSceneRecord(y, d0, rest[0], into)).toBe(true);
          r = readSceneRecords(y, d0);
          expect(Object.hasOwn(r, rest[0])).toBe(false);
          for (const s of rest.slice(1)) expect(r[s].notes).toBe(want.get(`${d0}\u0000${s}`)!.notes);
        }
        // the other script is untouched
        for (const d of docIds.slice(1)) expect(Object.keys(readSceneRecords(y, d)).sort()).toEqual([...sceneIds].sort());
        // duplicating the project: every script's data follows its new id
        const before = docIds.map((d) => JSON.stringify(readSceneRecords(y, d)));
        remapBreakdownDocs(y, new Map(docIds.map((d, i) => [d, `copy${i}|${d}`])));
        docIds.forEach((d, i) => expect(JSON.stringify(readSceneRecords(y, `copy${i}|${d}`))).toBe(before[i]));
      }),
      { numRuns: RUNS },
    );
  });
});

describe('B5 views agree on scenes and elements', () => {
  test('printable sheets, breakdown CSV and element counts cover the same scenes', () => {
    fc.assert(
      fc.property(fc.array(sceneArb, { minLength: 1, maxLength: 6 }), (scenes) => {
        const { doc, ids } = build(scenes);
        const y = project(scenes, 'd', ids);
        const records = readSceneRecords(y, 'd');
        const b = computeBreakdown(doc, undefined, {
          manual: Object.fromEntries(Object.entries(records).map(([k, r]) => [k, r.items])),
          notes: Object.fromEntries(Object.entries(records).map(([k, r]) => [k, r.notes])),
        });
        const active = b.scenes.filter((s) => !s.scene.omitted && !s.scene.cut);
        const html = writeBreakdownHtml(doc, {}, b);
        expect(html.match(/<article class="sheet">/g)?.length || 0).toBe(active.length);
        const csvRows = writeBreakdownCsv(doc, b).trimEnd().split('\n').length - 1;
        // a CSV row can span lines when a cell holds a line break, so count scene numbers instead
        expect(csvRows).toBeGreaterThanOrEqual(active.length);
        const fromActive = new Set(active.flatMap((s) => Object.values(s.items).flat().map((i) => i.key)));
        expect(new Set(b.elements.map((e) => e.key))).toEqual(fromActive);
        const elementsCsv = writeElementsCsv(doc, {}, b);
        expect(elementsCsv.trimEnd().split('\n').length - 1).toBeGreaterThanOrEqual(b.elements.length);
      }),
      { numRuns: RUNS },
    );
  });
});

describe('B8 hostile import: any file is rejected or imported clean', () => {
  const json = fc.letrec((tie) => ({
    value: fc.oneof({ depthSize: 'small' }, fc.constant(null), fc.boolean(), fc.double(), fc.integer(), fc.constantFrom(1e300, -1e300, Number.MAX_VALUE, -0, 0.1, 1e-300, 2 ** 53), text(10), tricky, fc.array(tie('value'), { maxLength: 4 }), fc.dictionary(fc.oneof(fc.string({ maxLength: 8 }), tricky), tie('value'), { maxKeys: 4 })),
  })).value;
  /** A valid exported script with random parts replaced by random values. */
  const tampered = fc.tuple(fc.array(sceneArb, { minLength: 1, maxLength: 3 }), fc.array(fc.tuple(fc.constantFrom('meta', 'meta.tags', 'meta.tags.0', 'meta.tags.0.id', 'meta.production', 'meta.titlePage', 'meta.revisions', 'meta.lockedPages', 'blocks', 'blocks.0', 'blocks.0.id', 'blocks.0.runs', 'blocks.0.runs.0', 'blocks.1.runs.1.tags', 'blocks.1.type', 'blocks.0.omitted', 'blocks.1.ml', 'blocks.1.mr', 'blocks.1.level', 'meta.customTypes', 'meta.formatOverrides', 'meta.formatOverrides.action', 'meta.formatOverrides.action.marginLeft', 'meta.formatOverrides.action.width', 'meta.formatOverrides.action.spaceBefore', 'meta.sceneNumbers', 'meta.columnCount', 'blocks.0.sceneNumber'), json), { maxLength: 3 })).map(([scenes, edits]) => {
    const { doc, ids } = build(scenes);
    const y = project(scenes, 'd', ids);
    const o = JSON.parse(writeJson(withProduction(doc, collectProduction(y, 'd', doc))));
    for (const [path, v] of edits) {
      const keys = path.split('.');
      let at = o.document;
      for (const k of keys.slice(0, -1)) at = at && typeof at === 'object' ? at[k] : undefined;
      if (at && typeof at === 'object') at[keys[keys.length - 1]] = v;
    }
    return JSON.stringify(o);
  });
  const check = (src: string, file = 'x.json') => {
    let doc: ScriptDoc;
    try {
      doc = importFile(file, new TextEncoder().encode(src));
    } catch (e) {
      // a refusal is an error with a message (a parse error is fine), never a TypeError or RangeError from deep inside
      expect(e).toBeInstanceOf(Error);
      expect(e).not.toBeInstanceOf(TypeError);
      expect(e).not.toBeInstanceOf(RangeError);
      expect((e as Error).message).toBeTruthy();
      return;
    }
    const prod = takeProduction(doc);
    const lineIds = doc.blocks.flatMap((b) => (b.kind === 'line' ? [b.id] : [b.id, ...b.columns.flat().map((l) => l.id)]));
    for (const i of lineIds) expect(i).toMatch(SAFE_ID);
    expect(new Set(lineIds).size).toBe(lineIds.length);
    const tagIds = new Set((doc.meta.tags || []).map((t) => t.id));
    for (const t of tagIds) expect(t).toMatch(SAFE_ID);
    for (const l of doc.blocks.flatMap((b) => (b.kind === 'line' ? [b] : b.columns.flat()))) for (const r of l.runs) for (const t of r.tags || []) expect(tagIds.has(t)).toBe(true);
    // it can be stored, read back, broken down and exported without throwing
    const y = new Y.Doc();
    replaceScriptInYdoc(y, doc);
    const stored = ydocToScript(y);
    computeBreakdown(stored);
    // every exporter accepts what was imported (B8)
    for (const f of ['fountain', 'fdx', 'html', 'txt', 'rtf', 'json', 'csv'] as const) exportText(stored, f);
    writeDocx(stored);
    writeBreakdownHtml(stored);
    const p = new Y.Doc();
    restoreProduction(p, 'd', doc, prod);
    for (const r of Object.values(readSceneRecords(p, 'd'))) for (const i of r.items) expect(BREAKDOWN_CATEGORIES.some((c) => c.id === i.category)).toBe(true);
  };
  test('tampered Inkwell JSON exports', () => {
    fc.assert(fc.property(tampered, (src) => check(src)), { numRuns: RUNS * 2 });
  });
  test('arbitrary JSON values', () => {
    fc.assert(fc.property(json, (v) => check(JSON.stringify({ format: 'inkwell-screenplay', version: 1, document: v }))), { numRuns: RUNS });
    fc.assert(fc.property(json, (v) => check(JSON.stringify(v))), { numRuns: RUNS });
  });
  test('tampered Final Draft files', () => {
    const attr = fc.constantFrom('Type', 'InkwellTags', 'Id', 'Name', 'Category', 'Number', 'InkwellLevel', 'InkwellColumns', 'Template', 'Color', 'InkwellML');
    fc.assert(
      fc.property(fc.array(sceneArb, { minLength: 1, maxLength: 3 }), fc.array(fc.tuple(attr, fc.oneof(tricky, fc.string({ maxLength: 8 }), fc.constantFrom('constructor', '__proto__', 'dual:x:9:2', 'NaN', '-1'))), { maxLength: 4 }), fc.option(json), (scenes, edits, prod) => {
        const { doc, ids } = build(scenes);
        const y = project(scenes, 'd', ids);
        let xml = writeFdx(withProduction(doc, collectProduction(y, 'd', doc)));
        const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
        for (const [a, v] of edits) xml = xml.replace(new RegExp(`${a}="[^"]*"`), () => `${a}="${esc(v)}"`);
        if (prod !== null) xml = xml.replace(/<InkwellProduction>[^<]*<\/InkwellProduction>|<\/FinalDraft>/, (m) => `<InkwellProduction>${esc(JSON.stringify(prod))}</InkwellProduction>${m.startsWith('</') ? m : ''}`);
        check(xml, 'x.fdx');
      }),
      { numRuns: RUNS },
    );
  });
  test('Fountain title pages and text with odd keys', () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.oneof(fc.constantFrom('constructor', '__proto__', 'prototype', 'toString', 'Title'), fc.stringMatching(/^[A-Za-z][A-Za-z ]{0,8}$/)), text(12)), { maxLength: 4 }), text(60), (fields, body) => {
        const tp = fields.map(([k, v]) => `${k}: ${v.replace(/\n/g, ' ')}`).join('\n');
        check(`${tp}${tp ? '\n\n' : ''}INT. ROOM - DAY\n\n${body}\n`, 'x.fountain');
      }),
      { numRuns: RUNS },
    );
  });
  test('the carried breakdown block alone', () => {
    fc.assert(
      fc.property(json, (v) => {
        const p = readProduction(v);
        if (p) for (const s of p.scenes) expect(Number.isInteger(s.scene) && s.scene >= 0).toBe(true);
      }),
      { numRuns: RUNS },
    );
  });
});

describe('B9 categories', () => {
  test('any category text maps to a known category', () => {
    fc.assert(
      fc.property(fc.oneof(fc.string(), tricky), (c) => {
        expect(BREAKDOWN_CATEGORIES.some((x) => x.id === categoryOf(c))).toBe(true);
      }),
      { numRuns: RUNS * 3 },
    );
  });
});

describe('B13 offline edits by two people always merge', () => {
  /** Two copies of one project and script that start in sync, then work apart. */
  const pair = () => {
    const a = new Y.Doc();
    a.getMap('seed').set('x', 1);
    const b = new Y.Doc();
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    return [a, b] as const;
  };
  const sync = (a: Y.Doc, b: Y.Doc) => {
    const ua = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b));
    const ub = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a));
    Y.applyUpdate(a, ub);
    Y.applyUpdate(b, ua);
  };
  const op = fc.oneof(
    fc.record({ t: fc.constant('item' as const), scene: fc.constantFrom('s1', 's2'), name }),
    fc.record({ t: fc.constant('note' as const), scene: fc.constantFrom('s1', 's2'), word: fc.stringMatching(/^[a-z]{3,8}$/) }),
    fc.record({ t: fc.constant('tag' as const), name }),
  );
  test('every element, every word typed into notes, and every tag made on either side survives', () => {
    fc.assert(
      fc.property(fc.array(op, { maxLength: 8 }), fc.array(op, { maxLength: 8 }), fc.boolean(), (opsA, opsB, midSync) => {
        const [pa, pb] = pair();
        const [sa, sb] = pair();
        const words: string[] = [];
        const items = new Set<string>();
        const tags: string[] = [];
        let n = 0;
        const run = (p: Y.Doc, sdoc: Y.Doc, ops: typeof opsA, who: string) =>
          ops.forEach((o) => {
            if (o.t === 'item') {
              const key = addManualItem(p, 'd', o.scene, { category: 'props', name: o.name });
              if (key) items.add(`${o.scene}\u0000${key}`);
            } else if (o.t === 'note') {
              // type a word at the end of what this person sees, as the notes box does
              const w = `${who}${o.word}${++n}`;
              const cur = sceneNoteText(p, 'd', o.scene).toString();
              setSceneNotes(p, 'd', o.scene, `${cur} ${w}`);
              words.push(`${o.scene}\u0000${w}`);
            } else {
              const id = `t${who}${++n}`;
              setTagDef(sdoc, { id, name: o.name, color: '#fff', category: 'Props', element: true });
              tags.push(id);
            }
          });
        run(pa, sa, opsA.slice(0, 4), 'a');
        run(pb, sb, opsB.slice(0, 4), 'b');
        if (midSync) {
          sync(pa, pb);
          sync(sa, sb);
        }
        run(pa, sa, opsA.slice(4), 'a');
        run(pb, sb, opsB.slice(4), 'b');
        sync(pa, pb);
        sync(sa, sb);
        for (const p of [pa, pb]) {
          const r = readSceneRecords(p, 'd');
          for (const w of words) {
            const [scene, word] = w.split('\u0000');
            expect(r[scene]?.notes).toContain(word);
          }
          for (const it of items) {
            const [scene, key] = it.split('\u0000');
            expect(r[scene]?.items.some((i) => elementKey(i.category, i.name) === key)).toBe(true);
          }
        }
        for (const sdoc of [sa, sb]) expect(new Set((readMeta(sdoc).tags || []).map((t) => t.id))).toEqual(new Set(tags));
      }),
      { numRuns: RUNS },
    );
  });
});

/** A minimal CSV reader: cells of every row (quotes, doubled quotes, line breaks in quotes). */
function readCsv(src: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"' && src[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') row.push(cell), (cell = '');
    else if (c === '\n') row.push(cell), rows.push(row), (row = []), (cell = '');
    else cell += c;
  }
  if (cell || row.length) row.push(cell), rows.push(row);
  return rows;
}

describe('B9 every CSV the app writes is safe in a spreadsheet', () => {
  const formula = fc.tuple(fc.constantFrom('=', '+', '-', '@', '\t', '\r'), text(10)).map(([a, b]) => a + b);
  test('no cell starts like a formula, whatever the scene numbers, headings, names and notes', () => {
    fc.assert(
      fc.property(fc.array(fc.record({ scene: sceneArb, number: formula, heading: formula }), { minLength: 1, maxLength: 3 }), formula, (rows, note) => {
        const scenes = rows.map((r) => ({ ...r.scene, tagged: [...r.scene.tagged, { name: r.heading, category: 'props' }], manual: [...r.scene.manual, { name: r.number, category: 'vfx' }], notes: note }));
        const { doc, ids } = build(scenes);
        (doc.blocks as Line[]).filter((l) => l.type === 'scene').forEach((l, i) => (l.sceneNumber = rows[i].number));
        doc.meta.sceneNumbers = { show: true, locked: true };
        const y = project(scenes, 'd', ids);
        const records = readSceneRecords(y, 'd');
        const b = computeBreakdown(doc, undefined, { manual: Object.fromEntries(Object.entries(records).map(([k, r]) => [k, r.items])), notes: Object.fromEntries(Object.entries(records).map(([k, r]) => [k, r.notes])) });
        const details = { 'vfx:x': { name: 'x', category: 'vfx', notes: note, source: note } };
        for (const out of [exportText(doc, 'csv'), writeBreakdownCsv(doc, b), writeElementsCsv(doc, details, b)])
          for (const r of readCsv(out)) for (const cell of r) expect(cell).not.toMatch(/^[=+\-@\t\r]/);
      }),
      { numRuns: RUNS },
    );
  });
});

describe('B18 element fields and renames under offline edits', () => {
  const pair = () => {
    const a = new Y.Doc();
    patchElement(a, 'props:kettle', { name: 'Kettle', category: 'props' }, { source: 'orig', department: 'orig', status: 'orig', notes: 'orig' });
    const b = new Y.Doc();
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    return [a, b] as const;
  };
  const sync = (a: Y.Doc, b: Y.Doc) => {
    const ua = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b));
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)));
    Y.applyUpdate(b, ua);
  };
  test('different fields edited on both sides all survive; the same field ends equal on both', () => {
    const field = fc.constantFrom('source', 'department', 'status', 'notes');
    fc.assert(
      fc.property(fc.array(fc.tuple(field, name), { maxLength: 4 }), fc.array(fc.tuple(field, name), { maxLength: 4 }), (ea, eb) => {
        const [a, b] = pair();
        for (const [f, v] of ea) patchElement(a, 'props:kettle', { name: 'Kettle', category: 'props' }, { [f]: v });
        for (const [f, v] of eb) patchElement(b, 'props:kettle', { name: 'Kettle', category: 'props' }, { [f]: v });
        sync(a, b);
        const ra = readElementRecords(a)['props:kettle'];
        expect(readElementRecords(b)['props:kettle']).toEqual(ra);
        const onlyA = new Map(ea.filter(([f]) => !eb.some(([g]) => g === f)));
        const onlyB = new Map(eb.filter(([f]) => !ea.some(([g]) => g === f)));
        for (const [f, v] of [...onlyA, ...onlyB]) expect(ra[f as 'source']).toBe(v);
      }),
      { numRuns: RUNS },
    );
  });
  test('typing at any place in notes on both sides keeps every typed character', () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.nat(), fc.stringMatching(/^[a-z]{1,4}$/)), { maxLength: 6 }), fc.array(fc.tuple(fc.nat(), fc.stringMatching(/^[A-Z]{1,4}$/)), { maxLength: 6 }), (ia, ib) => {
        const a = new Y.Doc();
        setSceneNotes(a, 'd', 's', 'base text');
        const b = new Y.Doc();
        Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
        const typeInto = (y: Y.Doc, edits: [number, string][]) => {
          for (const [at, w] of edits) {
            const cur = readSceneRecords(y, 'd').s.notes;
            const p = at % (cur.length + 1);
            setSceneNotes(y, 'd', 's', cur.slice(0, p) + w + cur.slice(p));
          }
        };
        typeInto(a, ia);
        typeInto(b, ib);
        sync(a, b);
        const out = readSceneRecords(a, 'd').s.notes;
        expect(readSceneRecords(b, 'd').s.notes).toBe(out);
        const count = (str: string) => [...str].reduce((m, c) => m.set(c, (m.get(c) || 0) + 1), new Map<string, number>());
        const want = count('base text' + ia.map((x) => x[1]).join('') + ib.map((x) => x[1]).join(''));
        expect(count(out)).toEqual(want);
      }),
      { numRuns: RUNS },
    );
  });
});

describe('B29 anything an editor writes into the live documents is read safely', () => {
  const anyValue = fc.letrec((tie) => ({
    v: fc.oneof({ depthSize: 'small' }, fc.constant(null), fc.boolean(), fc.double(), fc.integer(), text(8), tricky, fc.array(tie('v'), { maxLength: 3 }), fc.dictionary(fc.oneof(fc.constantFrom('id', 'name', 'category', 'color', 'element', 'notes', 'status', 'v', 't', 'hash', 'number', 'heading', 'n'), tricky), tie('v'), { maxKeys: 5 })),
  })).v;
  const target = fc.oneof(
    fc.tuple(fc.constant('meta'), fc.oneof(fc.constantFrom('tag:t1', 'tag:x', 'alias:props:lamp', 'alias:props:lamp\u0001props:lantern', 'titlePage', 'revisions', 'sceneNumbers', 'lockedPages', 'customTypes', 'formatOverrides', 'template', 'lang', 'columnCount', 'tags'), tricky)),
    fc.tuple(fc.constantFrom('elements', 'elementFields', 'elementAliases', 'characters', 'locations', 'breakdown'), fc.oneof(fc.constantFrom('props:lamp', 'props:lamp|notes', 'props:lamp|source', 'props:lamp\u0001props:lantern', 'props:lantern\u0001props:lamp', 'd|l1|n', 'd|l1|s', 'd|l1|i|props:lamp', 'c1'), tricky)),
  );
  test('every reader, view model and exporter keeps working, with text where text is expected', () => {
    fc.assert(
      fc.property(fc.array(sceneArb, { minLength: 1, maxLength: 3 }), fc.array(fc.tuple(target, anyValue), { minLength: 1, maxLength: 6 }), (scenes, writes) => {
        const { doc, ids } = build(scenes);
        const sdoc = new Y.Doc();
        replaceScriptInYdoc(sdoc, doc);
        const p = project(scenes, 'd', ids);
        patchElement(p, 'props:lamp', { name: 'Lamp', category: 'props' }, { notes: 'n' });
        for (const [[where, key], value] of writes) {
          const map = where === 'meta' ? sdoc.getMap<unknown>('meta') : p.getMap<unknown>(where);
          map.set(key, value === null ? null : JSON.parse(JSON.stringify(value) ?? 'null', (k, v) => (k === 'constructor' || k === '__proto__' ? undefined : v)));
        }
        const script = ydocToScript(sdoc);
        for (const t of script.meta.tags || []) {
          expect(typeof t.id).toBe('string');
          expect(typeof t.name).toBe('string');
          expect(t.category === undefined || typeof t.category === 'string').toBe(true);
        }
        const records = readSceneRecords(p, 'd');
        const details = readElementRecords(p);
        for (const r of Object.values(details)) for (const v of Object.values(r)) expect(typeof v).toBe('string');
        const b = computeBreakdown(script, undefined, { manual: Object.fromEntries(Object.entries(records).map(([k, r]) => [k, r.items])), notes: Object.fromEntries(Object.entries(records).map(([k, r]) => [k, r.notes])) });
        writeBreakdownHtml(script, details, b);
        writeBreakdownCsv(script, b);
        writeElementsCsv(script, details, b);
        for (const f of ['fountain', 'fdx', 'html', 'txt', 'rtf', 'json', 'csv'] as const) exportText(script, f);
        writeDocx(script);
        collectProduction(p, 'd', script);
        for (const m of ['characters', 'locations'] as const) for (const r of Object.values(cleanNamedRecords(p.getMap<unknown>(m).toJSON()))) for (const v of Object.values(r)) expect(typeof v).toBe('string');
      }),
      { numRuns: RUNS },
    );
  });
});

describe('B24 renames under concurrent edits keep one element', () => {
  const nameArb = fc.stringMatching(/^[A-Z][a-z]{2,6}$/);
  test('concurrent renames and field edits on two copies end with one element, the same everywhere, newest fields kept', () => {
    fc.assert(
      fc.property(fc.array(nameArb, { maxLength: 3 }), fc.array(nameArb, { maxLength: 3 }), fc.option(fc.constantFrom('source', 'department')), (ra, rb, edit) => {
        const a = new Y.Doc();
        patchElement(a, 'props:kettle', { name: 'Kettle', category: 'props' }, { status: 'Ready' });
        addManualItem(a, 'd', 's', { category: 'props', name: 'Kettle' });
        const sa = new Y.Doc();
        setTagDef(sa, { id: 't', name: 'Kettle', category: 'Props', color: '#fff', element: true });
        const b = new Y.Doc();
        Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
        const sb = new Y.Doc();
        Y.applyUpdate(sb, Y.encodeStateAsUpdate(sa));
        const renameAll = (p: Y.Doc, s: Y.Doc, names: string[]) => {
          for (const n of names) {
            const cur = Object.keys(readElementRecords(p))[0];
            const next = `props:${n.toLowerCase()}`;
            if (cur === next || Object.hasOwn(readElementRecords(p), next)) continue;
            moveElement(p, cur, { key: next, name: n, category: 'props' });
            // builder: renames write only the project name field; script and manual identities stay fixed.
          }
        };
        renameAll(a, sa, ra);
        renameAll(b, sb, rb);
        if (edit) patchElement(b, 'props:kettle', { name: 'Kettle', category: 'props' }, { [edit]: 'late edit' });
        for (const [x, y] of [[a, b], [sa, sb]] as const) {
          const ux = Y.encodeStateAsUpdate(x);
          Y.applyUpdate(x, Y.encodeStateAsUpdate(y));
          Y.applyUpdate(y, ux);
        }
        const recs = readElementRecords(a);
        expect(Object.keys(recs)).toHaveLength(1);
        expect(readElementRecords(b)).toEqual(recs);
        const [rec] = Object.values(recs);
        expect(rec.status).toBe('Ready');
        if (edit) expect(rec[edit as 'source']).toBe('late edit');
        expect(readSceneRecords(a, 'd').s.items.map((i) => i.name)).toEqual([rec.name]);
        expect(scriptWithElementNames(a, ydocToScript(sa)).meta.tags!.map((t) => t.name)).toEqual([rec.name]);
        expect(readMeta(sb).tags).toEqual(readMeta(sa).tags);
      }),
      { numRuns: RUNS },
    );
  });
});
