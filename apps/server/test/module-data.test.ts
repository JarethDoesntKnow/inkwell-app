import { expect, it, vi, afterAll } from 'vitest';
import * as Y from 'yjs';
vi.hoisted(() => { process.env.DB_FILE = ':memory:'; });
vi.mock('../src/collab.js', () => ({ readDoc: vi.fn(), withDoc: vi.fn() }));
vi.mock('../src/core/modules/services.js', () => ({ services: {} }));
import { createRegistry } from '@inkwell/shared/extensions';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { addManualItem, setSceneNotes, computeBreakdown, scriptWithElementNames, manualItemsOf, notesOf, readSceneRecords, readElementRecords, readAllSceneRecords, writeBreakdownCsv, writeElementsCsv } from '@inkwell/shared/modules/breakdown';
import { backupFields, backupFiles, duplicateData, createIdRemapper } from '../src/core/modules/data.js';
import '../src/bootstrap/modules.js';
import type { BackupContribution, DuplicateContribution } from '../src/core/modules/dataContracts.js';
import { db } from '../src/db.js';
afterAll(() => db.close());

it('matches legacy server backup fields and CSV bytes from the same fixture', () => {
  const project = new Y.Doc();
  const script = parseFountain('INT. ROOM - DAY\n\nA lamp waits.');
  const docId = 'doc';
  addManualItem(project, docId, script.blocks[0].id, { category: 'props', name: 'Lamp' });
  setSceneNotes(project, docId, script.blocks[0].id, 'Sheet notes');
  const records = readSceneRecords(project, docId);
  const bd = computeBreakdown(scriptWithElementNames(project, script), undefined, { manual: manualItemsOf(records), notes: notesOf(records) });
  expect(backupFields({ project })).toEqual({ elements: readElementRecords(project), breakdown: readAllSceneRecords(project) });
  const files = backupFiles({ project, docId, script });
  expect(new TextDecoder().decode(files['breakdown.csv'])).toEqual(writeBreakdownCsv(script, bd));
  expect(new TextDecoder().decode(files['elements.csv'])).toEqual(writeElementsCsv(script, readElementRecords(project), bd));
});

it('allocates all contributors before copying in stable order, including absent modules', () => {
  const registry = createRegistry<DuplicateContribution>();
  const calls: string[] = [];
  for (const id of ['fixture.b', 'fixture.a']) registry.add('fixture', { id, allocate: () => { calls.push(id + ':allocate'); }, copy: () => { calls.push(id + ':copy'); } });
  duplicateData(new Y.Doc(), new Map(), registry);
  expect(calls).toEqual(['fixture.a:allocate', 'fixture.b:allocate', 'fixture.a:copy', 'fixture.b:copy']);
  duplicateData(new Y.Doc(), new Map(), createRegistry<DuplicateContribution>());
});

it('rejects archive traversal, collisions and contributor failures', () => {
  const registry = createRegistry<BackupContribution>();
  registry.add('fixture', { id: 'fixture.bad', fields: () => ({}), collect: () => [{ path: '../escape', data: new Uint8Array() }] });
  expect(() => backupFiles({ project: new Y.Doc() }, registry)).toThrow('Invalid backup path');
  const duplicate = createRegistry<BackupContribution>();
  for (const id of ['fixture.a', 'fixture.b']) duplicate.add('fixture', { id, fields: () => ({ same: 1 }), collect: () => [{ path: 'same', data: new Uint8Array() }] });
  expect(() => backupFields({ project: new Y.Doc() }, duplicate)).toThrow('Duplicate backup field');
  expect(() => backupFiles({ project: new Y.Doc() }, duplicate)).toThrow('Invalid backup path');
  const failure = createRegistry<BackupContribution>();
  failure.add('fixture', { id: 'fixture.fail', fields: () => ({}), collect: () => { throw new Error('contributor failed'); } });
  expect(() => backupFiles({ project: new Y.Doc() }, failure)).toThrow('contributor failed');
});


it('requires allocated cross-module IDs and remaps opaque document data', () => {
  const ids = createIdRemapper();
  const allocated = ids.allocate('fixture.resource', 'old');
  expect(ids.allocate('fixture.resource', 'old')).toBe(allocated);
  expect(ids.require('fixture.resource', 'old')).toBe(allocated);
  expect(() => ids.require('missing.resource', 'old')).toThrow('Missing duplicate mapping');
  const target = new Y.Doc();
  target.getMap('extensions').set('old', { unknown: { version: 9, value: { retained: true } } });
  duplicateData(target, new Map([['old', 'copy']]), createRegistry<DuplicateContribution>());
  expect(target.getMap('extensions').has('old')).toBe(false);
  expect(target.getMap('extensions').get('copy')).toEqual({ unknown: { version: 9, value: { retained: true } } });
});
