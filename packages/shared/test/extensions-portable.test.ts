import { expect, it } from 'vitest';
import * as Y from 'yjs';
import { createRegistry, collectPortable, extractPortable, restorePortable, type PortableCodec } from '../src/extensions/index.js';
import { collectCarried, extractCarried, restoreCarried } from '@inkwell/shared/kernel';
import { parseFountain, writeJson } from '@inkwell/shared/modules/transfer';
import { importFile, writeFdx } from '@inkwell/shared/modules/transfer';
import { collectProduction, withProduction, takeProduction, restoreProduction, replaceProduction, addManualItem, setSceneNotes, readSceneRecords, scriptWithElementNames } from '@inkwell/shared/modules/breakdown';

it('calls portable adapters in registry order and leaves unavailable versions opaque', () => {
  const codecs = createRegistry<PortableCodec>();
  const calls: string[] = [];
  for (const [id, order] of [['fixture.second', 2], ['fixture.first', 1]] as const) codecs.add('fixture', {
    id, order, version: 1, metaKey: id, xmlKey: id,
    collect: () => { calls.push(id); return {}; }, parse: x => x,
    restore: () => { calls.push(id); },
  });
  codecs.seal();
  const ctx = { project: new Y.Doc(), docId: 'doc', script: parseFountain('INT. ROOM - DAY') };
  const script = collectPortable(codecs, ctx);
  expect(calls).toEqual(['fixture.first', 'fixture.second']);
  const values = extractPortable(codecs, script);
  values['fixture.second'] = { version: 99, value: { future: true } };
  values['unknown.module'] = { version: 1, value: { preserved: true } };
  calls.length = 0;
  restorePortable(codecs, ctx, values);
  expect(calls).toEqual(['fixture.first']);
  expect(collectPortable(codecs, ctx).meta.extensions).toMatchObject({ modules: { 'unknown.module': values['unknown.module'] } });
});

function fixture() {
  const project = new Y.Doc();
  const script = parseFountain('INT. ROOM - DAY\n\nA lamp waits.');
  const scene = script.blocks[0].id;
  addManualItem(project, 'doc', scene, { category: 'props', name: 'Lamp' });
  setSceneNotes(project, 'doc', scene, 'Keep this note.');
  return { project, docId: 'doc', script };
}
for (const format of ['json', 'fdx'] as const) it(`matches legacy ${format} production through the registered codec`, () => {
  const ctx = fixture();
  const old = withProduction(scriptWithElementNames(ctx.project, ctx.script), collectProduction(ctx.project, ctx.docId, ctx.script));
  const next = collectCarried(ctx);
  const write = format === 'json' ? writeJson : writeFdx;
  const read = (script: typeof old) => { let id = 0; return importFile('script.' + format, new TextEncoder().encode(write(script)), { genId: () => 'line' + id++ }); };
  const oldScript = read(old);
  const nextScript = read(next);
  const production = takeProduction(oldScript);
  const values = extractCarried(nextScript);
  expect(values['breakdown.production'].value).toEqual(production);
  const a = new Y.Doc(); const b = new Y.Doc();
  restoreProduction(a, 'restored', oldScript, production);
  restoreCarried({ project: b, docId: 'restored', script: nextScript }, values);
  expect(readSceneRecords(b, 'restored')).toEqual(readSceneRecords(a, 'restored'));
});

it('restores local backups like the legacy path and includes empty replacement data', () => {
  const ctx = fixture();
  const old = withProduction(ctx.script, collectProduction(ctx.project, ctx.docId, ctx.script));
  const next = collectCarried(ctx, true);
  const a = new Y.Doc(); const b = new Y.Doc();
  replaceProduction(a, 'doc', old, takeProduction(old));
  restoreCarried({ project: b, docId: 'doc', script: next }, extractCarried(next), 'replace');
  expect(readSceneRecords(b, 'doc')).toEqual(readSceneRecords(a, 'doc'));
  const empty = collectCarried({ ...ctx, project: new Y.Doc() }, true);
  restoreCarried({ project: b, docId: 'doc', script: empty }, extractCarried(empty), 'replace');
  expect(readSceneRecords(b, 'doc')[ctx.script.blocks[0].id]?.items ?? []).toEqual([]);
});

it('prefers supported envelopes and rejects unknown versions even when a legacy block exists', () => {
  for (const version of [1, 99]) {
    const script = parseFountain('');
    script.meta.production = { version: 1, scenes: [], removed: [{ notes: 'legacy' }] };
    script.meta.extensions = { version: 1, modules: { 'breakdown.production': { version, value: { version: 1, scenes: [], removed: [{ notes: 'new' }] } } } };
    if (version === 1) expect(extractCarried(script)['breakdown.production'].value).toMatchObject({ removed: [{ notes: 'new' }] });
    else expect(() => extractCarried(script)).toThrow('Unsupported portable contributor version');
  }
});

it('rejects oversized and deeply nested unknown envelopes without restoring module state', () => {
  for (const value of ['x'.repeat(1_000_001), Array.from({ length: 100_001 }, () => null)]) {
    const script = parseFountain('');
    script.meta.extensions = { version: 1, modules: { unknown: { version: 1, value } } };
    expect(() => extractCarried(script)).toThrow('Invalid portable contributor envelope');
  }
});

it('keeps the historical absent-field contract for local snapshots', () => {
  const ctx = fixture();
  const local = collectCarried(ctx, true);
  delete local.meta.production;
  delete local.meta.shotList;
  delete local.meta.storyboard;
  delete local.meta.schedule;
  const values = extractCarried(local);
  expect(values).toEqual({});
  restoreCarried(ctx, values, 'replace');
  expect(readSceneRecords(ctx.project, 'doc')[ctx.script.blocks[0].id].notes).toBe('Keep this note.');
});

it('isolates failing codecs when onError is provided so healthy codecs still export', () => {
  const codecs = createRegistry<PortableCodec>();
  codecs.add('healthy', {
    id: 'healthy.codec', order: 1, version: 1, metaKey: 'healthy', xmlKey: 'healthy',
    collect: () => ({ ok: true }), parse: x => x, restore: () => {},
  });
  codecs.add('corrupt', {
    id: 'corrupt.codec', order: 2, version: 1, metaKey: 'corrupt', xmlKey: 'corrupt',
    collect: () => { throw new Error('Repair invalid shot data before exporting.'); },
    parse: x => x, restore: () => {},
  });
  codecs.seal();
  const ctx = { project: new Y.Doc(), docId: 'doc', script: parseFountain('INT. ROOM - DAY') };
  expect(() => collectPortable(codecs, ctx)).toThrow('Repair invalid shot data');
  const warnings: string[] = [];
  const exported = collectPortable(codecs, ctx, false, (codec, err) => {
    warnings.push(`${codec.id}: ${err instanceof Error ? err.message : String(err)}`);
  });
  expect(warnings).toEqual(['corrupt.codec: Repair invalid shot data before exporting.']);
  expect(exported.meta.extensions?.modules['healthy.codec']).toEqual({ version: 1, value: { ok: true } });
  expect(exported.meta.extensions?.modules['corrupt.codec']).toBeUndefined();
});
