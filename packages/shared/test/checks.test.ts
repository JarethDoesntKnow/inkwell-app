import { expect, test } from 'vitest';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { seqIds, type Line } from '@inkwell/shared/kernel';
import { checkFormat, checkTense } from '@inkwell/shared/modules/reports';
const parse = (s: string) => parseFountain(s, { genId: seqIds() });
test('notes between a cue and dialogue do not create false format errors', () => {
  const doc = parse('INT. ROOM - DAY\n\nMAYA\n[[A production note]]\nHello.');
  expect(checkFormat(doc).filter((i) => ['cue-without-dialogue', 'orphan-dialogue'].includes(i.code))).toEqual([]);
});
test('a blank trailing drafting line is not an error and every finding targets a line', () => {
  const doc = parse('INT. ROOM - DAY\n\nAction.');
  doc.blocks.push({ kind: 'line', id: 'draft', type: 'action', runs: [] });
  const issues = checkFormat(doc);
  expect(issues.some((i) => i.lineId === 'draft')).toBe(false);
  expect(issues.every((i) => doc.blocks.some((b) => b.id === i.lineId))).toBe(true);
});
test('tense suggestions avoid adjective and future constructions and respect document language', () => {
  const doc = parse('INT. ROOM - DAY\n\nThe view is stunning. She is going to leave. He is running.');
  const issues = checkTense(doc);
  expect(issues.map((i) => i.original)).toEqual(['is running']);
  doc.meta.lang = 'fr';
  expect(checkTense(doc)).toEqual([]);
});
test('each dual dialogue column is checked in its own context', () => {
  const doc = parse('INT. ROOM - DAY\n\nMAYA\nHello.\n\nJONAS ^\nGoodbye.');
  expect(checkFormat(doc).filter((i) => ['cue-without-dialogue', 'orphan-dialogue'].includes(i.code))).toEqual([]);
});
