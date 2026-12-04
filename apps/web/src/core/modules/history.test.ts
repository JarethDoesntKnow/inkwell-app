import { beforeEach, expect, it, vi } from 'vitest';
import { createWebModules } from './registry.js';
const fixture = vi.hoisted(() => ({ state: {} as any, connection: { readOnly: false }, focus: null as any }));
vi.mock('../../lib/store.js', () => ({ useStore: { getState: () => fixture.state }, allLeaves: (l: any) => [l] }));
vi.mock('../../kernel/sync/connections.js', () => ({ peek: () => fixture.connection }));
import { runViewHistory } from './history.js';
beforeEach(() => {
 fixture.connection = { readOnly: false };
 fixture.state = { projectId: 'p', activeLeaf: 'l', projects: [{ id: 'p', role: 'editor' }], layout: { id: 'l', active: 't', tabs: [{ id: 't', kind: 'fixture.page', payload: {}, version: 1 }] }, toast: vi.fn() };
 vi.stubGlobal('document', { activeElement: null });
});
function setup(target: any, load?: () => Promise<any>) {
 return createWebModules([{ id: 'fixture', register(api) { api.views.add({ id: 'fixture.page', label: 'Fixture', icon: '', scope: 'project', version: 1, parse: x => x, defaultPayload: () => undefined, title: () => '', load: async () => ({ default: () => null }), loadHistory: load || (async () => ({ target: () => target })) }); } }]);
}
it('routes to the active leaf provider', async () => {
 const undo = vi.fn(); expect(runViewHistory(setup({ undo }), 'undo')).toBe(true); await Promise.resolve(); expect(undo).toHaveBeenCalledOnce();
});
it('does not fall through when the provider is disabled', async () => {
 expect(runViewHistory(setup(null), 'undo')).toBe(true); await Promise.resolve();
});
it('leaves native fields alone', async () => {
 const undo = vi.fn(); vi.stubGlobal('document', { activeElement: { matches: () => true, closest: () => null } });
 expect(runViewHistory(setup({ undo }), 'undo')).toBe(true); await Promise.resolve(); expect(undo).not.toHaveBeenCalled();
});
it('drops an undo after focus changes during loading', async () => {
 const undo = vi.fn(); let resolve!: (x: any) => void;
 const r = setup(null, () => new Promise(r => { resolve = r; })); runViewHistory(r, 'undo'); fixture.state.layout.active = 'other'; resolve({ target: () => ({ undo }) }); await Promise.resolve(); expect(undo).not.toHaveBeenCalled();
});
it('rechecks read-only access after loading', async () => {
 const undo = vi.fn(); const r = setup({ undo }); runViewHistory(r, 'undo'); fixture.connection.readOnly = true; await Promise.resolve(); expect(undo).not.toHaveBeenCalled();
});
it('rechecks role after loading', async () => {
 const undo = vi.fn(); runViewHistory(setup({ undo }), 'undo'); fixture.state.projects[0].role = 'viewer'; await Promise.resolve(); expect(undo).not.toHaveBeenCalled();
});
it('drops an undo after the focused DOM control changes', async () => {
 const undo = vi.fn(); runViewHistory(setup({ undo }), 'undo');
 vi.stubGlobal('document', { activeElement: { matches: () => true, closest: () => null } });
 await Promise.resolve(); expect(undo).not.toHaveBeenCalled();
});
it('does not reuse a provider across registry instances', async () => {
 const first = vi.fn(), second = vi.fn();
 runViewHistory(setup({ undo: first }), 'undo'); await Promise.resolve();
 runViewHistory(setup({ undo: second }), 'undo'); await Promise.resolve();
 expect(first).toHaveBeenCalledOnce(); expect(second).toHaveBeenCalledOnce();
});
