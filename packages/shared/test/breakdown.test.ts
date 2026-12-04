import { describe, expect, test } from 'vitest';
import { categoryOf, computeBreakdown, writeBreakdownCsv, writeBreakdownHtml, writeElementsCsv } from '@inkwell/shared/modules/breakdown';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { seqIds, type Line } from '@inkwell/shared/kernel';

function doc() {
  const d = parseFountain(`INT. KITCHEN - NIGHT

Maya grabs a red umbrella and her leather jacket.

MAYA
Where are the keys?

JONAS
(holding them up)
Here.

EXT. STREET - CONTINUOUS

Maya opens the red umbrella. A police car speeds past.
`, { genId: seqIds() });
  d.meta.tags = [
    { id: 't1', name: 'Red umbrella', color: '#a371f7', category: 'Props' },
    { id: 't2', name: 'Leather jacket', color: '#39c5cf', category: 'Wardrobe' },
    { id: 't3', name: 'Police car', color: '#db61a2', category: 'Vehicles' },
    { id: 't4', name: 'Keys', color: '#a371f7', category: 'Props' },
  ];
  const tag = (l: Line, phrase: string, id: string) => {
    const t = l.runs.map((r) => r.text).join('');
    const i = t.indexOf(phrase);
    l.runs = [{ text: t.slice(0, i) }, { text: phrase, tags: [id] }, { text: t.slice(i + phrase.length) }].filter((r) => r.text);
  };
  const lines = d.blocks as Line[];
  tag(lines[1], 'red umbrella', 't1');
  const l1 = lines[1];
  // second tag on same line
  const t = l1.runs.map((r) => r.text).join('');
  const i = t.indexOf('leather jacket');
  l1.runs = [{ text: t.slice(0, t.indexOf('red umbrella')) }, { text: 'red umbrella', tags: ['t1'] }, { text: t.slice(t.indexOf('red umbrella') + 12, i) }, { text: 'leather jacket', tags: ['t2'] }, { text: t.slice(i + 14) }];
  tag(lines[3], 'keys', 't4');
  const last = lines[lines.length - 1];
  tag(last, 'red umbrella', 't1');
  const t2 = last.runs.map((r) => r.text).join('');
  const j = t2.indexOf('police car');
  last.runs = [...last.runs.slice(0, 2), { text: t2.slice(t2.indexOf('red umbrella') + 12, j) }, { text: 'police car', tags: ['t3'] }, { text: t2.slice(j + 10) }];
  return d;
}

describe('breakdown', () => {
  test('category aliases', () => {
    expect(categoryOf('Props')).toBe('props');
    expect(categoryOf('Costume')).toBe('wardrobe');
    expect(categoryOf('VFX')).toBe('vfx');
    expect(categoryOf('Nope')).toBe('other');
  });
  test('per-scene items and cast', () => {
    const b = computeBreakdown(doc());
    expect(b.scenes).toHaveLength(2);
    const s1 = b.scenes[0].items;
    expect(s1.cast.map((c) => c.name)).toEqual(['JONAS', 'MAYA']);
    expect(s1.props.map((p) => p.name)).toEqual(['Keys', 'Red umbrella']);
    expect(s1.wardrobe.map((p) => p.name)).toEqual(['Leather jacket']);
    const s2 = b.scenes[1].items;
    expect(s2.vehicles.map((p) => p.name)).toEqual(['Police car']);
    expect(s2.cast).toBeUndefined();
  });
  test('element list across scenes', () => {
    const b = computeBreakdown(doc());
    const umbrella = b.elements.find((e) => e.name === 'Red umbrella')!;
    expect(umbrella.scenes).toEqual(['1', '2']);
    expect(umbrella.occurrences).toBe(2);
    expect(b.elements[0].category).toBe('cast');
  });
  test('exports', async () => {
    const d = doc();
    const csv = writeBreakdownCsv(d);
    expect(csv.split('\n')[0]).toContain('Props');
    expect(csv).toContain('Keys; Red umbrella');
    const el = writeElementsCsv(d, { 'props:red umbrella': { status: 'Sourced', notes: 'Two needed' } });
    expect(el).toContain('Props,Red umbrella,1 2,2');
    expect(el).toContain('Sourced');
    const html = writeBreakdownHtml(d);
    expect(html).toContain('Scene 1');
    expect(html).toContain('Leather jacket');
    await expect(csv).toMatchFileSnapshot('./golden/formats/breakdown.csv');
  });
});
