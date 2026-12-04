import { describe, it, expect } from 'vitest';
import { createRegistry, createAliases, bootModules, orderModules, type ModuleDescriptor } from '../src/extensions/index.js';
import { fixture } from './fixtures/module.js';
describe('extension registries', () => {
  it('rejects duplicate IDs and invalid ownership', () => {
    const r = createRegistry(); r.add('a', { id: 'a.view' });
    expect(() => r.add('a', { id: 'a.view' })).toThrow('duplicate');
    expect(() => r.add('b', { id: 'a.other' })).toThrow('ownership');
  });
  it('sorts by order then ID', () => {
    const r = createRegistry();
    r.add('a', { id: 'a.z' }); r.add('a', { id: 'a.b', order: -1 }); r.add('a', { id: 'a.a' });
    expect(r.list().map(v => v.id)).toEqual(['a.b', 'a.a', 'a.z']);
  });
  it('rejects cycles and missing dependencies before registration', () => {
    const register = () => {};
    expect(() => orderModules([{ id: 'a', requires: ['b'], register }])).toThrow('missing dependency b');
    expect(() => orderModules([{ id: 'a', requires: ['b'], register }, { id: 'b', requires: ['a'], register }])).toThrow('cycle');
    expect(() => orderModules([{ id: 'a', register }, { id: 'a', register }])).toThrow('duplicate module');
  });
  it('does not publish a failed boot and allows a clean retry', () => {
    const boot = (fail: boolean) => bootModules([fixture, { id: 'bad', requires: ['fixture'], register(api: ReturnType<typeof createRegistry<ModuleDescriptor>>) { api.add('bad', { id: 'bad.first', label: 'Bad' }); if (fail) throw new Error('failure'); } }], () => createRegistry<ModuleDescriptor>(), r => r, r => r.seal());
    let published;
    expect(() => { published = boot(true); }).toThrow('bad: registration failed');
    expect(published).toBeUndefined(); expect(boot(false).list()).toHaveLength(2);
  });
  it('seals and isolates instances', () => {
    const a = createRegistry(), b = createRegistry(); a.add('a', { id: 'a' }); a.seal();
    expect(() => a.add('a', { id: 'a.more' })).toThrow('sealed'); expect(b.list()).toEqual([]);
  });
  it('rejects alias and canonical collisions in either registration order', () => {
    const r = createRegistry(); r.add('a', { id: 'a.view' }); const aliases = createAliases(r);
    aliases.add('a', 'legacy', 'a.view'); expect(aliases.get('legacy')?.id).toBe('a.view');
    expect(() => aliases.add('a', 'legacy', 'a.view')).toThrow('collision');
    expect(() => aliases.add('a', 'a.view', 'a.view')).toThrow('collision');
    r.add('legacy', { id: 'legacy' }); expect(() => aliases.seal()).toThrow('collision');
  });
});
