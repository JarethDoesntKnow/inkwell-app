import { test, expect } from 'vitest';
import { parseFountain, writeJson, parseJson } from '@inkwell/shared/modules/transfer';
import { writeFdx, parseFdx } from '@inkwell/shared/modules/transfer';
import { computeBreakdown } from '@inkwell/shared/modules/breakdown';
import { type Line } from '@inkwell/shared/kernel';

for (const format of ['json', 'fdx'] as const) {
  test(`QA2 ${format} round trip preserves tagged production elements`, () => {
    const doc = parseFountain('INT. ROOM - DAY\n\nA lamp waits.\n');
    doc.meta.tags = [{ id: 'prop', name: 'Hero lamp', category: 'Props', color: '#a371f7', element: true }];
    const action = (doc.blocks as Line[]).find(l => l.type === 'action')!;
    action.runs = [{ text: 'A ' }, { text: 'lamp', tags: ['prop'] }, { text: ' waits.' }];
    const restored = format === 'json' ? parseJson(writeJson(doc)) : parseFdx(writeFdx(doc));
    expect(computeBreakdown(restored).elements.map(e => ({name:e.name,category:e.category,occurrences:e.occurrences})))
      .toEqual(computeBreakdown(doc).elements.map(e => ({name:e.name,category:e.category,occurrences:e.occurrences})));
  });
}
