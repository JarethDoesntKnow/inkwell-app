import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import type { FieldVersion } from '@inkwell/shared/kernel';
import {
  distinctConflictHeads, FieldConflicts, formatConflictValue, formatConflictWarning, formatOrdinalPosition, humanFieldLabel,
} from './ConflictResolution.js';

test('humanFieldLabel and formatConflictWarning turn raw schema keys into human labels', () => {
  expect(formatConflictWarning('Conflicting workPhone')).toBe('Conflicting work phone');
  expect(formatConflictWarning('Conflicting characterId')).toBe('Conflicting character');
  expect(formatConflictWarning('Conflicting placement')).toBe('Conflicting order');
  expect(formatConflictWarning('Conflicting exists')).toBe('Conflicting removal status');
  expect(formatConflictWarning('Conflicting allowPublicPhone')).toBe('Conflicting public phone permission');
  expect(formatConflictWarning('Conflicting job')).toBe('Conflicting job');
  expect(formatConflictWarning('Missing character')).toBe('Missing character');
  expect(humanFieldLabel('customFutureField')).toBe('custom future field');
  expect(humanFieldLabel('kind', { kind: 'cast role' })).toBe('cast role');
});

test('humanFieldLabel and formatConflictWarning ignore Object.prototype keys', () => {
  for (const key of ['constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty']) {
    const label = humanFieldLabel(key, { kind: 'cast role' });
    expect(typeof label).toBe('string');
    expect(label).not.toContain('function');
    expect(formatConflictWarning('Conflicting ' + key, { kind: 'cast role' })).toBe('Conflicting ' + label);
  }
});

test('distinctConflictHeads returns distinct concurrent heads and suppresses identical or superseded heads', () => {
  const op1: FieldVersion = { v: 'Sound A', t: 2, writer: 'a', operationId: '00000000-0000-4000-8000-000000000001', supersedes: [] };
  const op2: FieldVersion = { v: 'Sound B', t: 2, writer: 'b', operationId: '00000000-0000-4000-8000-000000000002', supersedes: [] };
  const op3: FieldVersion = { v: 'Sound A', t: 2, writer: 'c', operationId: '00000000-0000-4000-8000-000000000003', supersedes: [] };
  const resolved: FieldVersion = {
    v: 'Sound B', t: 3, writer: 'a', operationId: '00000000-0000-4000-8000-000000000004',
    supersedes: [op1.operationId, op2.operationId, op3.operationId],
  };

  // Deduplicates identical values while keeping distinct concurrent heads
  expect(distinctConflictHeads([op2, op3, op1]).map(h => h.v)).toEqual(['Sound B', 'Sound A']);
  // Identical concurrent values are not a conflict
  expect(distinctConflictHeads([op3, op1])).toEqual([]);
  // Superseded heads are no longer a conflict
  expect(distinctConflictHeads([resolved, op2, op3, op1])).toEqual([]);
  // Distinct legacy groups (e.g. merged aliases) also surface as conflicting heads
  const legacyA: FieldVersion = { v: 'Legacy A', t: 1, writer: 'a', operationId: '00000000-0000-4000-8000-000000000005', legacyGroup: 'a' };
  const legacyB: FieldVersion = { v: 'Legacy B', t: 2, writer: 'b', operationId: '00000000-0000-4000-8000-000000000006', legacyGroup: 'b' };
  expect(distinctConflictHeads([legacyB, legacyA]).map(h => h.v)).toEqual(['Legacy B', 'Legacy A']);

  expect(formatConflictValue('')).toBe('Blank');
  expect(formatConflictValue(null)).toBe('Blank');
  expect(formatConflictValue(true)).toBe('Yes');
  expect(formatConflictValue({ minute: 450, dayOffset: 0, fold: null })).toBe('07:30');
});

test('formatConflictValue formats object-valued conflicts without raw JSON dumps or raw placement ranks', () => {
  expect(formatConflictValue({ number: '1A', heading: 'INT. STAGE - DAY', hash: 'h0' })).toBe('Scene 1A · INT. STAGE - DAY');
  expect(formatConflictValue({ number: '2', heading: 'EXT. LOT - NIGHT', omitted: true })).toBe('Scene 2 · EXT. LOT - NIGHT · Omitted');
  expect(formatConflictValue({ summary: 'Clear', forecastDate: '2026-12-10', stale: true })).toBe('Clear · 2026-12-10 · Stale');
  expect(formatConflictValue({ latitude: 43.65, longitude: -79.38 })).toBe('43.65, -79.38');
  expect(formatConflictValue({ dayLabel: 'Day 1', date: '2026-12-10', timezone: 'America/Toronto', scenes: [] }))
    .toBe('Day 1 · 2026-12-10 · America/Toronto');
  expect(formatConflictValue({ parentId: 'dept-1', rank: 'a0V9xSecretRank' })).toBe('Order updated');
  expect(formatConflictValue([])).toBe('None');
  expect(formatConflictValue(['A', 'B'])).toBe('A, B');
  expect(formatConflictValue({ label: 'Unit 1', count: 2 })).toBe('label: Unit 1, count: 2');
});

test('formatOrdinalPosition and FieldConflicts never expose raw placement ranks', () => {
  expect(formatOrdinalPosition(0, 5, 'Sound')).toBe('1st of 5 in Sound');
  expect(formatOrdinalPosition(1, 5, 'Sound')).toBe('2nd of 5 in Sound');
  expect(formatOrdinalPosition(2, 5, 'Sound')).toBe('3rd of 5 in Sound');
  expect(formatOrdinalPosition(3, 5)).toBe('4th of 5');
  expect(formatOrdinalPosition(10, 15)).toBe('11th of 15');
  expect(formatOrdinalPosition(11, 15)).toBe('12th of 15');
  expect(formatOrdinalPosition(12, 15)).toBe('13th of 15');
  expect(formatOrdinalPosition(20, 25)).toBe('21st of 25');
  expect(formatOrdinalPosition(-1, 5)).toBeUndefined();

  const fields = new Map<string, FieldVersion[]>([
    ['placement', [
      { v: { parentId: 'd1', rank: 'a0RankSentinelOne' }, t: 2, writer: 'a', operationId: '00000000-0000-4000-8000-000000000010', supersedes: [] },
      { v: { parentId: 'd1', rank: 'a0RankSentinelTwo' }, t: 2, writer: 'b', operationId: '00000000-0000-4000-8000-000000000011', supersedes: [] },
    ]],
  ]);

  const withSummary = renderToStaticMarkup(createElement(FieldConflicts, {
    fields,
    orderSummary: formatOrdinalPosition(2, 5, 'Sound'),
    resolve: () => {},
  }));
  expect(withSummary).toContain('Conflicting order');
  expect(withSummary).toContain('Order changed by two people · Currently 3rd of 5 in Sound.');
  expect(withSummary).not.toContain('a0RankSentinelOne');
  expect(withSummary).not.toContain('a0RankSentinelTwo');
  expect(withSummary).not.toContain('<button');

  const withoutSummary = renderToStaticMarkup(createElement(FieldConflicts, { fields }));
  expect(withoutSummary).toContain('Order changed by two people.');
  expect(withoutSummary).not.toContain('a0RankSentinelOne');
  expect(withoutSummary).not.toContain('a0RankSentinelTwo');
});
