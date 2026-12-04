import { it, expect } from 'vitest';
import { createWebModules } from './registry.js';
import { module as breakdown } from '../../modules/breakdown/index.js';
import { module as entities } from '../../modules/entities/index.js';
import { module as share } from '../../modules/share/index.js';
it('registers built-ins, seals them and creates isolated containers', () => {
  const a = createWebModules([breakdown, entities, share]);
  const b = createWebModules([]);
  expect(a.modules.list().map(v => v.id)).toEqual(['breakdown', 'entities', 'share']);
  expect(b.modules.list()).toEqual([]);
  expect(() => a.modules.add('fixture', { id: 'fixture', label: 'Fixture' })).toThrow('sealed');
  expect(() => createWebModules([share, share])).toThrow('duplicate module');
});

import { migratePreferences, migrateTab } from './persistence.js';
const builtins = () => createWebModules([breakdown, entities, share]);
it('migrates old tabs and keeps compatibility names', () => {
 expect(migrateTab(builtins(), { id: 't', kind: 'breakdown', docId: 'd' })).toEqual({ id: 't', kind: 'breakdown', docId: 'd', version: 1, payload: { docId: 'd' } });
 expect(migrateTab(builtins(), { kind: 'entity', ref: 'element:props:x' }).payload).toEqual({ ref: 'element:props:x' });
});
it('preserves unavailable kinds and resets invalid payloads', () => {
 const unknown = { id: 't', kind: 'missing.page', version: 7, payload: { nested: [1, 2] } };
 expect(migrateTab(builtins(), unknown)).toBe(unknown);
 const invalid = { kind: 'breakdown', docId: 'd', payload: { docId: 42 } };
 expect(migrateTab(builtins(), invalid)).toEqual({ ...invalid, version: 1, payload: { docId: 'd' } });
 expect(migrateTab(builtins(), { kind: 'entity', payload: { ref: 42 } }).payload).toEqual({ ref: '' });
});
it('migrates the old mode and validates preferences', () => {
 expect(migratePreferences(builtins(), { breakdownMode: true })).toEqual({ extensions: { 'breakdown.mode': { version: 1, value: true } } });
 expect(migratePreferences(builtins(), { breakdownMode: 'true' }).extensions['breakdown.mode'].value).toBe(false);
 expect(migratePreferences(builtins(), { breakdownMode: true, extensions: { 'breakdown.mode': { version: 1, value: false }, 'missing.value': { version: 9, value: 'keep' } } }).extensions).toEqual({ 'breakdown.mode': { version: 1, value: false }, 'missing.value': { version: 9, value: 'keep' } });
});
it('validates modal and panel payloads through their descriptors', () => {
 const r = builtins();
 expect(r.modals.get('share.links')!.parse({ resource: { kind: 'breakdown', title: 'Sheets', docId: 'd' } }, 0)).toEqual({ resource: { kind: 'breakdown', title: 'Sheets', docId: 'd', resourceId: undefined } });
 expect(() => r.modals.get('share.links')!.parse({ resource: { kind: 7 } }, 1)).toThrow();
 expect(r.panels.get('entities.links')!.parse({}, 0)).toEqual({});
 expect(() => r.panels.get('entities.links')!.parse(null, 1)).toThrow();
});
it('rejects colliding compatibility aliases', () => {
 expect(() => createWebModules([{ id: 'fixture', register(api) {
  for (const id of ['fixture.a', 'fixture.b']) api.commands.add({ id, alias: 'old.command', name: id, category: 'Fixture', load: async () => ({ run() {} }) });
 } }])).toThrow('alias collision');
});
import { mergePreferences } from './persistence.js';
it('merges account preferences without erasing device values when absent remotely', () => {
 const local = { extensions: { 'breakdown.mode': { version: 1, value: true } } };
 expect(mergePreferences(builtins(), local, {}).extensions['breakdown.mode'].value).toBe(true);
 expect(mergePreferences(builtins(), local, { breakdownMode: false }).extensions['breakdown.mode'].value).toBe(false);
});
