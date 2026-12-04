import { test, expect } from 'vitest';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { categoryOf, computeBreakdown, writeBreakdownHtml } from '@inkwell/shared/modules/breakdown';
import { exportText, exportBinary, importFile } from '@inkwell/shared/modules/transfer';
import { type Line } from '@inkwell/shared/kernel';

function tagged() {
  const doc = parseFountain('INT. ROOM - DAY\n\nA lamp waits.\n');
  doc.meta.tags = [{id:'lamp',name:'Hero lamp',category:'Props',color:'#a371f7',element:true}];
  const action = (doc.blocks as Line[]).find(l => l.type === 'action')!;
  action.runs = [{text:'A '},{text:'lamp',tags:['lamp']},{text:' waits.'}];
  return doc;
}

for (const format of ['json','fdx','fountain','html','rtf','txt','docx'] as const) {
  test(`QA3 ${format} round trip records whether production tags survive`, () => {
    const doc = tagged();
    const data = format === 'docx' ? exportBinary(doc, format) : new TextEncoder().encode(exportText(doc,format));
    const restored = importFile(`script.${format}`,data);
    // Only JSON and FDX promise production metadata. Record lossy formats explicitly.
    const names = computeBreakdown(restored).elements.map(e => e.name);
    expect(names).toEqual(format === 'json' || format === 'fdx' ? ['Hero lamp'] : []);
  });
}

test('QA3 printable breakdown excludes scenes cut in revision mode', () => {
  const doc = tagged();
  const heading = (doc.blocks as Line[]).find(l => l.type === 'scene')!;
  heading.runs = heading.runs.map(r => ({...r,del:true}));
  const b = computeBreakdown(doc);
  expect(b.scenes[0].scene.cut).toBe(true);
  expect(writeBreakdownHtml(doc,{},b)).not.toContain('<article class="sheet">');
});

for (const category of ['constructor', '__proto__']) {
  test(`QA3 unknown category ${category} falls back to miscellaneous`, () => {
    expect(categoryOf(category)).toBe('other');
    const doc = tagged();
    doc.meta.tags![0].category = category;
    expect(computeBreakdown(doc).scenes[0].items.other[0].name).toBe('Hero lamp');
  });
}
