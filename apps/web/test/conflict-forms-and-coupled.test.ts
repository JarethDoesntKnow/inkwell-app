import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import * as Y from 'yjs';
import type { FieldVersion } from '@inkwell/shared/kernel';
import { FieldHistory as CallSheetFieldHistory } from '../src/modules/call-sheets/FieldHistory.js';
import { FieldHistory as ScheduleFieldHistory } from '../src/modules/shooting-schedule/FieldHistory.js';
import { FieldConflicts } from '../src/kernel/ui/ConflictResolution.js';

const heads = (a: unknown, b: unknown): FieldVersion[] => [
  { operationId: 'op-a', t: 2, writer: 'w-a', v: a, supersedes: [] },
  { operationId: 'op-b', t: 2, writer: 'w-b', v: b, supersedes: [] },
];

test('Call Sheets FieldHistory never exposes Keep/Use buttons for coupled weather, source, approval, contact, or placement fields', () => {
  const doc = new Y.Doc();
  try {
    const fields = new Map<string, FieldVersion[]>([
      ['title', heads('Day 1', 'Day 1 Alt')],
      ['weather', heads({ summary: 'Sunny' }, { summary: 'Rain' })],
      ['weatherMode', heads('manual', 'unavailable')],
      ['weatherSite', heads('Stage 1', 'Stage 2')],
      ['sourceWarnings', heads(['Warn A'], ['Warn B'])],
      ['contactSnapshotHash', heads('h1', 'h2')],
      ['contactId', heads('c1', 'c2')],
      ['placement', heads({ parentId: 's1', rank: 'a' }, { parentId: 's1', rank: 'b' })],
    ]);
    const html = renderToStaticMarkup(createElement(CallSheetFieldHistory, {
      doc, map: 'csSheets', id: 's1', fields, resolve: () => {},
    }));
    // Safe single field stays resolvable
    expect(html).toContain('Keep current title:');
    // Coupled and placement fields show conflicts without Keep/Use buttons
    expect(html).not.toContain('Keep current weather');
    expect(html).not.toContain('Use weather');
    expect(html).not.toContain('Keep current weather mode');
    expect(html).not.toContain('Keep current weather location');
    expect(html).not.toContain('Keep current source warnings');
    expect(html).not.toContain('Keep current contact');
    expect(html).not.toContain('Keep current order');
    expect(html).not.toContain('Use order:');
  } finally { doc.destroy(); }
});

test('Schedule FieldHistory guards placement, review, sceneRef, exists, scheduleId, kind, duplicateOrder while allowing safe fields', () => {
  const fields = new Map<string, FieldVersion[]>([
    ['label', heads('Day 1', 'Day 2')],
    ['placement', heads({ parentId: 'd1', rank: 'a' }, { parentId: 'd2', rank: 'b' })],
    ['scheduleId', heads('sch-1', 'sch-2')],
    ['kind', heads('scene', 'banner')],
    ['duplicateOrder', heads('o1', 'o2')],
  ]);
  const html = renderToStaticMarkup(createElement(ScheduleFieldHistory, {
    fields, receipt: new Map(), resolve: () => {},
  }));
  expect(html).toContain('Keep current label:');
  expect(html).not.toContain('Keep current order');
  expect(html).not.toContain('Use order:');
  expect(html).not.toContain('Keep current schedule id');
  expect(html).not.toContain('Keep current role');
  expect(html).not.toContain('Keep current duplicate order');
});

test('Contacts FieldConflicts with placement guard keeps departmentId resolvable without exposing raw order buttons', () => {
  const fields = new Map<string, FieldVersion[]>([
    ['departmentId', heads('dept-a', 'dept-b')],
    ['placement', heads({ parentId: 'dept-a', rank: 'a' }, { parentId: 'dept-b', rank: 'b' })],
  ]);
  const html = renderToStaticMarkup(createElement(FieldConflicts, {
    fields,
    canResolve: field => field !== 'placement',
    resolve: () => {},
  }));
  expect(html).toContain('Keep current department:');
  expect(html).toContain('Use department:');
  expect(html).toContain('Conflicting order');
  expect(html).not.toContain('Keep current order:');
  expect(html).not.toContain('Use order:');
});
