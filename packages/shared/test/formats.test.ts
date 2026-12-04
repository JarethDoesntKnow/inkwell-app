import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { strFromU8, unzipSync, zipSync, strToU8 } from 'fflate';
import { type Block, type ScriptDoc, diffDocs, diffSummary, seqIds, lineText, allLines } from '@inkwell/shared/kernel';
import { acceptRevisions, rejectRevisions } from '@inkwell/shared/modules/revisions';
import { exportText, importFile, parseFdx, writeFdx } from '@inkwell/shared/modules/transfer';
import { paginate } from '@inkwell/shared/modules/pagination';
import { parseCeltx, parseFountain, parseHtml, parseJson, parsePlainText, parseRtf, parseDocx, writeDocx, writeFountain, writeHtml, writeJson, writeRtf, writeText } from '@inkwell/shared/modules/transfer';
import { writeCsv } from '@inkwell/shared/modules/pagination';
import { pdfItemsToDoc } from '@inkwell/shared/modules/pdf';
import { withFormatCase } from '@inkwell/shared/modules/formatting';
import { exportPdf } from '@inkwell/shared/modules/pdf';
import { extractPdfItems } from '../../../apps/server/src/modules/pdf/public.js';

const fx = (n: string) => readFileSync(join(__dirname, 'fixtures', n), 'utf8');
const fontDir = join(__dirname, '..', 'fonts');
const fonts = {
  regular: readFileSync(join(fontDir, 'CourierPrime-Regular.ttf')),
  bold: readFileSync(join(fontDir, 'CourierPrime-Bold.ttf')),
  italic: readFileSync(join(fontDir, 'CourierPrime-Italic.ttf')),
  boldItalic: readFileSync(join(fontDir, 'CourierPrime-BoldItalic.ttf')),
};

function full(): ScriptDoc {
  const doc = parseFountain(fx('full.fountain'), { genId: seqIds() });
  // add revision data and a custom type so FDX/JSON round-trips cover them
  doc.meta.revisions = { drafts: [{ id: 'blue', name: 'Blue Rev.', color: '#9ec5fe', date: '2026-11-04' }], current: 'blue', mark: '*' };
  const action = doc.blocks.find((b) => b.kind === 'line' && b.type === 'action' && lineText(b).startsWith('Ships'))!;
  if (action.kind === 'line') action.runs = [{ text: 'Ships. ' }, { text: 'Fog. ', rev: 'blue' }, { text: 'Old fog. ', rev: 'blue', del: true }, { text: 'A foghorn. Characters like é, ü and “curly quotes” survive.' }];
  doc.meta.customTypes = [{ id: 'sfx', label: 'SFX', marginLeft: 1.5, width: 6, uppercase: true, spaceBefore: 1 }];
  doc.blocks.push({ kind: 'line', id: 'sfx1', type: 'sfx', runs: [{ text: 'boom' }] });
  return doc;
}

/** Comparable shape: element types + text (+ formatting) for every line. */
function shape(doc: ScriptDoc, opts: { runs?: boolean } = {}) {
  const out: unknown[] = [];
  const line = (l: Block & { kind: 'line' }) => (opts.runs ? { t: l.type, r: l.runs.map((r) => ({ ...r })), n: l.sceneNumber, o: l.omitted || undefined } : { t: l.type, x: lineText(l).replace(/\s+/g, ' ').trim() });
  for (const b of doc.blocks) {
    if (b.kind === 'line') out.push(line(b));
    else out.push({ cols: b.variant, c: b.columns.map((c) => c.map((l) => line(l as Block & { kind: 'line' }))) });
  }
  return JSON.parse(JSON.stringify(out));
}

const golden = (name: string, content: string) => expect(content).toMatchFileSnapshot(`./golden/formats/${name}`);

describe('Fountain', () => {
  test('parses every element type', () => {
    const d = parseFountain(fx('full.fountain'), { genId: seqIds() });
    const types = new Set([...allLines(d)].map((l) => l.type));
    for (const t of ['scene', 'action', 'character', 'parenthetical', 'dialogue', 'transition', 'centered', 'note', 'lyrics', 'section', 'synopsis', 'pagebreak']) expect(types, t).toContain(t);
    expect(d.blocks.some((b) => b.kind === 'columns' && b.variant === 'dual')).toBe(true);
    expect(d.meta.titlePage?.authors).toBe('Grace Hopper\nand Alan Turing');
    expect(d.meta.sceneNumbers?.locked).toBe(true);
  });
  test('emphasis to runs', () => {
    const d = parseFountain('A *b* **c** ***d*** _e_ \\*f\\*.\n', { genId: seqIds() });
    const l = d.blocks[0];
    expect(l.kind === 'line' && l.runs).toEqual([
      { text: 'A ' },
      { text: 'b', italic: true },
      { text: ' ' },
      { text: 'c', bold: true },
      { text: ' ' },
      { text: 'd', bold: true, italic: true },
      { text: ' ' },
      { text: 'e', underline: true },
      { text: ' *f*.' },
    ]);
  });
  test('golden + idempotent round trip', async () => {
    const d = full();
    const out = writeFountain(d);
    await golden('full.fountain', out);
    const back = parseFountain(out, { genId: seqIds() });
    expect(writeFountain(back)).toBe(out);
    const noRev = withFormatCase(acceptRevisions(d));
    expect(shape(back)).toEqual(shape({ ...noRev, blocks: noRev.blocks.map((b) => (b.kind === 'line' && b.type === 'sfx' ? { ...b, type: 'action' } : b)) }));
  });
});

describe('Final Draft FDX', () => {
  test('golden', async () => {
    await golden('full.fdx', writeFdx(full()));
  });
  test('round trip keeps types, runs, dual dialogue, title page, scene numbers and revisions', () => {
    const d = full();
    const back = parseFdx(writeFdx(d), { genId: seqIds() });
    expect(shape(back, { runs: true })).toEqual(shape(withFormatCase(d), { runs: true }));
    expect(back.meta.titlePage).toEqual(d.meta.titlePage);
    expect(back.meta.revisions?.drafts).toEqual(d.meta.revisions?.drafts);
    expect(back.meta.revisions?.current).toBe('blue');
    expect(back.meta.customTypes?.[0].id).toBe('sfx');
    expect(back.meta.sceneNumbers?.locked).toBe(true);
    // second pass is stable
    expect(writeFdx(back)).toBe(writeFdx(parseFdx(writeFdx(back), { genId: seqIds() })));
  });
  test('reads a Final Draft-authored file', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<FinalDraft DocumentType="Script" Template="No" Version="4">
<Content>
<Paragraph Number="1" Type="Scene Heading"><SceneProperties Length="1/8" Page="1" Title=""><Summary><Paragraph Alignment="Left" Type="General"><Text>Summary text.</Text></Paragraph></Summary></SceneProperties><Text>INT. OFFICE - DAY</Text></Paragraph>
<Paragraph Type="Action"><Text>Normal </Text><Text Style="Bold+Underline">bold under</Text></Paragraph>
<Paragraph><DualDialogue><Paragraph Type="Character"><Text>A</Text></Paragraph><Paragraph Type="Dialogue"><Text>One.</Text></Paragraph><Paragraph Type="Character"><Text>B</Text></Paragraph><Paragraph Type="Dialogue"><Text>Two.</Text></Paragraph></DualDialogue></Paragraph>
<Paragraph Type="Transition"><Text>CUT TO:</Text></Paragraph>
</Content>
<TitlePage><Content><Paragraph Alignment="Center"><Text>MY TITLE</Text></Paragraph><Paragraph Alignment="Center"><Text>Written by</Text></Paragraph><Paragraph Alignment="Center"><Text>Jo Writer</Text></Paragraph><Paragraph Alignment="Left"><Text>jo@example.com</Text></Paragraph></Content></TitlePage>
</FinalDraft>`;
    const d = parseFdx(xml, { genId: seqIds() });
    expect(shape(d)).toEqual([
      { t: 'scene', x: 'INT. OFFICE - DAY' },
      { t: 'synopsis', x: 'Summary text.' },
      { t: 'action', x: 'Normal bold under' },
      { cols: 'dual', c: [[{ t: 'character', x: 'A' }, { t: 'dialogue', x: 'One.' }], [{ t: 'character', x: 'B' }, { t: 'dialogue', x: 'Two.' }]] },
      { t: 'transition', x: 'CUT TO:' },
    ]);
    expect(d.meta.titlePage).toEqual({ title: 'MY TITLE', credit: 'Written by', authors: 'Jo Writer', contact: 'jo@example.com' });
  });
});

describe('JSON', () => {
  test('lossless round trip', async () => {
    const d = full();
    const s = writeJson(d);
    await golden('full.json', s);
    expect(parseJson(s)).toEqual(d);
  });
});

describe('HTML', () => {
  test('golden + round trip', async () => {
    const d = full();
    const html = writeHtml(d);
    await golden('full.html', html);
    const back = parseHtml(html, { genId: seqIds() });
    // non-printing elements (sections, synopses, notes) survive the round trip too
    expect(shape(back)).toEqual(shape(acceptRevisions(d)));
    expect(back.meta.titlePage?.title).toBe('Full Featured');
  });
});

describe('Plain text', () => {
  test('golden + best-effort round trip', async () => {
    const d = parseFountain(fx('sampler.fountain'), { genId: seqIds() });
    const txt = writeText(d);
    await golden('sampler.txt', txt);
    const back = parsePlainText(txt, { genId: seqIds() });
    const types = shape(back).map((x: { t: string }) => x.t);
    expect(types).toContain('scene');
    expect(types).toContain('character');
    expect(types).toContain('dialogue');
    expect(types).toContain('parenthetical');
    expect(types).toContain('transition');
  });
});

describe('CSV scene list', () => {
  test('golden', async () => {
    const csv = writeCsv(full());
    await golden('full.csv', csv);
    expect(csv.split('\n')[0]).toMatch(/^Scene,Heading,Int\/Ext,Location,Time,Page/);
    expect(csv).toContain('NAVAL LAB');
  });
});

describe('RTF', () => {
  test('golden + round trip', async () => {
    const d = full();
    const rtf = writeRtf(d);
    await golden('full.rtf', rtf);
    const back = parseRtf(rtf, { genId: seqIds() });
    const want = shape(acceptRevisions(d)).filter((x: { t?: string; cols?: string }) => !x.cols);
    const got = shape(back).map((x: { t: string; x: string }) => (x.t === 'character' ? { ...x, x: x.x.replace(/ \(CONT'D\)$/, '') } : x));
    // dual dialogue columns flatten in RTF; compare the rest
    const flatWant = want.map((x: { t: string; x: string }) => (x.t === 'scene' ? { ...x, x: x.x.toUpperCase() } : x)).map((x: { t: string; x: string }) => (['character', 'transition', 'scene', 'sfx', 'section'].includes(x.t) ? { ...x, x: x.x.toUpperCase() } : x));
    for (const w of flatWant) if (w.t !== 'pagebreak') expect(got).toContainEqual(w.t === 'centered' ? { t: 'centered', x: w.x } : w);
    expect(back.meta.titlePage?.title).toBe('Full Featured');
  });
});

describe('DOCX', () => {
  test('golden document.xml + round trip', async () => {
    const d = full();
    const bin = writeDocx(d);
    const files = unzipSync(bin);
    expect(Object.keys(files).sort()).toEqual(['[Content_Types].xml', '_rels/.rels', 'docProps/core.xml', 'word/_rels/document.xml.rels', 'word/document.xml', 'word/header1.xml', 'word/styles.xml']);
    await golden('full.docx.document.xml', strFromU8(files['word/document.xml']).replace(/></g, '>\n<'));
    await golden('full.docx.styles.xml', strFromU8(files['word/styles.xml']).replace(/></g, '>\n<'));
    // deterministic bytes
    expect(Buffer.from(writeDocx(d)).equals(Buffer.from(bin))).toBe(true);
    const back = parseDocx(bin, { genId: seqIds() });
    const types = shape(back).map((x: { t: string }) => x.t);
    for (const t of ['scene', 'action', 'character', 'parenthetical', 'dialogue', 'transition', 'centered', 'lyrics', 'pagebreak']) expect(types, t).toContain(t);
    expect(back.meta.titlePage?.title).toBe('Full Featured');
  });
});

describe('Celtx', () => {
  test('imports a classic .celtx archive', () => {
    const html = `<html><head><title>Celtx Test</title></head><body>
<p class="sceneheading">INT. CABIN - NIGHT</p>
<p class="action">Snow falls <b>hard</b>.</p>
<p class="character">MAE</p>
<p class="parenthetical">(cold)</p>
<p class="dialog">Close the door.</p>
<p class="transition">CUT TO:</p>
</body></html>`;
    const zip = zipSync({ 'project.rdf': strToU8('<rdf/>'), 'script-1234.html': strToU8(html) });
    const d = parseCeltx(zip, { genId: seqIds() });
    expect(shape(d)).toEqual([
      { t: 'scene', x: 'INT. CABIN - NIGHT' },
      { t: 'action', x: 'Snow falls hard.' },
      { t: 'character', x: 'MAE' },
      { t: 'parenthetical', x: '(cold)' },
      { t: 'dialogue', x: 'Close the door.' },
      { t: 'transition', x: 'CUT TO:' },
    ]);
    expect(d.meta.titlePage?.title).toBe('Celtx Test');
  });
});

describe('PDF', () => {
  test('export embeds Courier Prime, prints every page, and re-imports', async () => {
    const d = parseFountain(fx('long-dialogue.fountain'), { genId: seqIds() });
    const layout = paginate(d);
    const bytes = await exportPdf(d, { fonts, date: new Date('2026-01-01T00:00:00Z') });
    expect(Buffer.from(bytes.slice(0, 5)).toString()).toBe('%PDF-');
    const { items, pages, pageHeight } = await extractPdfItems(bytes);
    expect(pages).toBe(layout.pages.length + 1); // + title page
    const txt = items.map((i) => i.str).join(' ');
    expect(txt).toContain("KEEPER (CONT'D)");
    expect(txt).toContain('(MORE)');
    expect(txt).toContain('2.');
    const back = pdfItemsToDoc(items, pageHeight, { genId: seqIds() });
    const sh = shape(back);
    const types = sh.map((x: { t: string }) => x.t);
    expect(types.filter((t: string) => t === 'scene').length).toBe(2);
    expect(types).toContain('character');
    expect(types).toContain('parenthetical');
    expect(types).toContain('dialogue');
    // the split speech is re-joined into a single dialogue element
    const keeperIdx = sh.findIndex((x: { t: string; x: string }) => x.t === 'character' && x.x === 'KEEPER');
    expect(sh[keeperIdx + 2].t).toBe('dialogue');
    expect(back.meta.titlePage?.title).toBe('LONG DIALOGUE');
  });
  test('watermark, notes appendix and password protection', async () => {
    const d = full();
    const plain = await exportPdf(d, { fonts, date: new Date('2026-01-01T00:00:00Z') });
    const marked = await exportPdf(d, { fonts, watermark: 'Jane Producer', includeNotes: true, comments: [{ lineId: d.blocks[3].id, author: 'Ann', text: 'Love this.' }], date: new Date('2026-01-01T00:00:00Z') });
    const t = (await extractPdfItems(marked)).items.map((i) => i.str).join(' ');
    expect(t).toContain('JANE PRODUCER');
    expect(t).toContain('NOTES');
    expect(t).toContain('Love this.');
    expect(t).toContain('Production note: find a real moth.');
    expect(t).toContain('Blue Rev.');
    const plainText = (await extractPdfItems(plain)).items.map((i) => i.str).join(' ');
    expect(plainText).not.toContain('Production note');
    const locked = await exportPdf(d, { fonts, password: 'secret' });
    expect(Buffer.from(locked).toString('latin1')).toContain('/Encrypt');
    await expect(extractPdfItems(locked)).rejects.toThrow(/password/i);
  });
});

describe('importFile registry', () => {
  test('detects formats by extension and content', () => {
    const d = full();
    expect(importFile('a.fountain', strToU8(writeFountain(d))).blocks.length).toBeGreaterThan(5);
    expect(importFile('a.fdx', strToU8(writeFdx(d))).blocks.length).toBe(d.blocks.length);
    expect(importFile('a.json', strToU8(writeJson(d)))).toEqual(d);
    expect(importFile('a.unknown', strToU8(writeFdx(d))).blocks.length).toBe(d.blocks.length);
    expect(exportText(d, 'fountain')).toBe(writeFountain(d));
  });
});

describe('revisions', () => {
  test('accept and reject', () => {
    const d = full();
    const acc = acceptRevisions(d);
    const rej = rejectRevisions(d);
    const find = (x: ScriptDoc) => [...allLines(x)].find((l) => lineText(l, { includeDeleted: true }).startsWith('Ships'))!;
    expect(lineText(find(acc), { includeDeleted: true })).toBe('Ships. Fog. A foghorn. Characters like é, ü and “curly quotes” survive.');
    expect(find(acc).runs.some((r) => r.rev)).toBe(false);
    expect(lineText(find(rej), { includeDeleted: true })).toBe('Ships. Old fog. A foghorn. Characters like é, ü and “curly quotes” survive.');
  });
  test('revised lines get margin marks and revision header on the page', () => {
    const d = full();
    const l = paginate(d);
    const marked = l.pages.flatMap((p) => p.lines.filter((x) => x.revised));
    expect(marked.length).toBeGreaterThan(0);
    expect(l.pages.some((p) => p.revisions.includes('blue'))).toBe(true);
  });
  test('compare versions', () => {
    const a = full();
    const b: ScriptDoc = JSON.parse(JSON.stringify(a));
    b.blocks.splice(2, 1);
    const act = b.blocks.find((x) => x.kind === 'line' && x.type === 'action')!;
    if (act.kind === 'line') act.runs = [{ text: 'A room full of tubes.' }];
    b.blocks.push({ kind: 'line', id: 'new', type: 'action', runs: [{ text: 'New ending.' }] });
    const s = diffSummary(diffDocs(a, b));
    expect(s).toEqual({ added: 1, removed: 1, changed: 1 });
  });
});

describe('case of uppercase elements', () => {
  test('lower-case typed headings and cues export in capitals', () => {
    const d = parseFountain('.int. kitchen - night\n\nShe sits.\n\n@maya\nHi.\n', { genId: seqIds() });
    const f = writeFountain(d);
    expect(f).toContain('INT. KITCHEN - NIGHT');
    expect(f).toContain('MAYA\nHi.');
    expect(writeFdx(d)).toContain('<Text>INT. KITCHEN - NIGHT</Text>');
  });
});

describe('PDF import of dialogue-heavy scripts', () => {
  test('cues, parentheticals and dialogue survive export → import', async () => {
    const scenes = Array.from({ length: 12 }, (_, i) => `INT. ROOM ${i + 1} - DAY\n\nThey talk.\n\nANN\n(quietly)\nWe need to leave now, before anyone notices that the door is open and the lights are on.\n\nBEN\nNot yet. ${'I have so much to say about this and none of it is short. '.repeat(3)}\n\nANN\nFine.\n\nBEN\nThank you.\n`).join('\n\n');
    const d = parseFountain(scenes, { genId: seqIds() });
    const bytes = await exportPdf(d, { fonts, titlePage: false, date: new Date('2026-01-01T00:00:00Z') });
    const { items, pageHeight } = await extractPdfItems(bytes);
    const back = pdfItemsToDoc(items, pageHeight, { genId: seqIds() });
    const count = (doc: ScriptDoc, t: string) => doc.blocks.filter((b) => b.kind === 'line' && b.type === t).length;
    for (const t of ['scene', 'character', 'parenthetical', 'dialogue', 'action']) expect(count(back, t), t).toBe(count(d, t));
    expect(back.blocks.filter((b) => b.kind === 'line' && b.type === 'character').map((b) => lineText(b as never))).not.toContainEqual(expect.stringContaining('CONT'));
    expect(paginate(back).pages.length).toBe(paginate(d).pages.length);
  });
});

describe('office formats keep dual dialogue and title page fields', () => {
  const src = 'Title: Lab Night\nAuthor: Sol\n\nINT. LAB - NIGHT\n\nMAYA\nHello there.\n\nJON ^\nGood evening.\n\nThey stare.\n';
  for (const [name, write, read] of [
    ['DOCX', (d: ScriptDoc) => writeDocx(d), (b: unknown) => parseDocx(b as Uint8Array, { genId: seqIds() })],
    ['RTF', (d: ScriptDoc) => writeRtf(d), (b: unknown) => parseRtf(b as string, { genId: seqIds() })],
  ] as const) {
    test(name, () => {
      const d = parseFountain(src, { genId: seqIds() });
      const back = read(write(d));
      const dual = back.blocks.find((b) => b.kind === 'columns');
      expect(dual && dual.kind === 'columns' && dual.variant).toBe('dual');
      if (dual?.kind === 'columns') expect(dual.columns.map((c) => c.map((l) => `${l.type}:${lineText(l)}`))).toEqual([['character:MAYA', 'dialogue:Hello there.'], ['character:JON', 'dialogue:Good evening.']]);
      expect(back.meta.titlePage?.authors).toBe('Sol');
      expect(back.meta.titlePage?.credit).toBeUndefined();
      expect(back.meta.titlePage?.title?.toUpperCase()).toBe('LAB NIGHT');
      expect(back.blocks.filter((b) => b.kind === 'line').map((b) => b.kind === 'line' && b.type)).toEqual(['scene', 'action']);
    });
  }
});

describe('PDF import keeps centered text, lyrics, dual dialogue and title page fields', () => {
  test('export → import', async () => {
    const src = `Title: Night Shift
Credit: Written by
Author: Ann Lee
Contact: ann@example.com
Draft date: May 2026

INT. DINER - NIGHT

The jukebox plays.

>THE NIGHT BEGINS<

ROSA
~Moon over the highway
~Light on my hands

MAYA
Hello there.

JON ^
Good evening.

They stare at each other for a long, long time before anybody says a word.

CUT TO:
`;
    const d = parseFountain(src, { genId: seqIds() });
    const bytes = await exportPdf(d, { fonts, date: new Date('2026-01-01T00:00:00Z') });
    const { items, pageHeight } = await extractPdfItems(bytes);
    const back = pdfItemsToDoc(items, pageHeight, { genId: seqIds() });
    const tp = back.meta.titlePage!;
    expect(tp.title?.toUpperCase()).toBe('NIGHT SHIFT');
    expect(tp.credit).toBe('Written by');
    expect(tp.authors).toBe('Ann Lee');
    expect(tp.contact).toBe('ann@example.com');
    expect(tp.draftDate).toBe('May 2026');
    const lines = back.blocks.filter((b) => b.kind === 'line').map((b) => b.kind === 'line' && `${b.type}:${lineText(b)}`);
    expect(lines).toContain('centered:THE NIGHT BEGINS');
    expect(lines).toContain('lyrics:Moon over the highway');
    expect(lines).toContain('lyrics:Light on my hands');
    expect(lines).toContain('transition:CUT TO:');
    expect(lines).toContain('action:They stare at each other for a long, long time before anybody says a word.');
    const dual = back.blocks.find((b) => b.kind === 'columns');
    expect(dual?.kind === 'columns' && dual.variant).toBe('dual');
    if (dual?.kind === 'columns') expect(dual.columns.map((c) => c.map((l) => `${l.type}:${lineText(l)}`))).toEqual([['character:MAYA', 'dialogue:Hello there.'], ['character:JON', 'dialogue:Good evening.']]);
  });
});

describe('PDF title page without a credit line', () => {
  test('author, contact and draft date stay apart', async () => {
    const d = parseFountain('Title: The Quiet Room\nAuthor: Sol Judge\nDraft date: 2026-11-05\nContact: sol@example.com\n\nINT. ROOM - DAY\n\nMAYA\nHello.\n\nJON ^\nYes.\n', { genId: seqIds() });
    const { items, pageHeight } = await extractPdfItems(await exportPdf(d, { fonts, date: new Date('2026-01-01T00:00:00Z') }));
    const back = pdfItemsToDoc(items, pageHeight, { genId: seqIds() });
    const tp = back.meta.titlePage!;
    expect(tp.authors).toBe('Sol Judge');
    expect(tp.contact).toBe('sol@example.com');
    expect(tp.draftDate).toBe('2026-11-05');
    const dual = back.blocks.find((b) => b.kind === 'columns');
    if (dual?.kind !== 'columns') throw new Error('no dual dialogue');
    expect(dual.columns.map((c) => c.map((l) => `${l.type}:${lineText(l)}`))).toEqual([['character:MAYA', 'dialogue:Hello.'], ['character:JON', 'dialogue:Yes.']]);
  });
});

describe('exports of a revised script match print', () => {
  test('struck lines are left out of Fountain; a struck scene under locked numbers is OMITTED', () => {
    const d = parseFountain('INT. ONE - DAY #1#\n\nAnn types.\n\nINT. TWO - DAY #2#\n\n= A synopsis\n\nBOB\n(quietly)\nBob speaks.\n\nINT. THREE - DAY #3#\n\nCarl acts.\n', { genId: seqIds() });
    d.meta.sceneNumbers = { show: true, locked: true };
    let inTwo = false;
    for (const b of d.blocks) {
      if (b.kind !== 'line') continue;
      if (b.type === 'scene') inTwo = lineText(b).startsWith('INT. TWO');
      if (inTwo) b.runs = b.runs.map((r) => ({ ...r, rev: 'blue', del: true }));
    }
    const f = writeFountain(d);
    expect(f).not.toMatch(/^[.=@]\s*(#\d+#)?\s*$/m);
    expect(f).not.toContain('()');
    expect(f).not.toContain('Bob speaks.');
    expect(f).toContain('Ann types.');
    expect(f).toContain('Carl acts.');
    expect(f).toMatch(/OMITTED/);
    const back = parseFountain(f, { genId: seqIds() });
    expect(back.blocks.filter((b) => b.kind === 'line' && b.type === 'action').map((b) => lineText(b as never))).toEqual(['Ann types.', 'Carl acts.']);
  });
});
