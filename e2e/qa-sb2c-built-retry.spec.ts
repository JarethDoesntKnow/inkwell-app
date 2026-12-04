import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import type { WebRegistries } from '../apps/web/src/core/modules/api.js';

test('production registrations retry the same bundled loader after its chunk fails', async ({ page }) => {
  test.setTimeout(300_000);
  const manifest = JSON.parse(readFileSync(resolve(process.env.WEB_DIST ?? 'apps/web/dist', '.vite/manifest.json'), 'utf8'));
  const entry = '/' + manifest['index.html'].file;
  const main = '/' + manifest['src/MainApp.tsx'].file;
  const fixture = '/__qa-sb2c-built-retry';
  let armed = false;
  let failed: string | undefined;
  let retried = false;

  await page.route('**' + fixture, route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><div id="root"></div>',
  }));
  await page.route('**/assets/*.js*', async route => {
    const url = new URL(route.request().url());
    // Keep app startup out of the registry probe.
    if (url.pathname === main) return route.abort();
    if (armed && !failed) failed = url.pathname;
    if (url.pathname === failed) {
      if (!url.searchParams.has('retry')) return route.abort();
      retried = true;
    }
    return route.continue();
  });

  async function boot() {
    armed = false;
    failed = undefined;
    retried = false;
    await page.goto(fixture);
    return page.evaluate(async entry => {
      // The entry exports the registry for the application chunk. Find it by
      // shape so the test is independent of Rolldown's generated export names.
      const namespace = await import(entry);
      const registry = Object.values(namespace).find((value): value is WebRegistries =>
        !!value && typeof value === 'object' && 'commands' in value && 'views' in value && 'actions' in value);
      if (!registry) throw new Error('The built entry does not export the registries');

      const entries: { id: string; member: string; load: () => Promise<unknown> }[] = [
        ...[...registry.commands.list(), ...registry.commandProviders.list().flatMap(p => p.commands(null))]
          .map(s => ({ id: 'commands:' + s.id, member: 'run', load: s.load })),
        ...registry.actions.list().map(s => ({ id: 'actions:' + s.id, member: 'default', load: s.load })),
        ...registry.views.list().map(s => ({ id: 'views:' + s.id, member: 'default', load: s.load })),
        ...registry.views.list().filter(s => typeof s.loadHistory === 'function')
          .map(s => ({ id: 'viewHistories:' + s.id, member: 'target', load: s.loadHistory! })),
        ...registry.panels.list().map(s => ({ id: 'panels:' + s.id, member: 'default', load: s.load })),
        ...registry.modals.list().map(s => ({ id: 'modals:' + s.id, member: 'default', load: s.load })),
        ...registry.shellSlots.list().map(s => ({ id: 'shellSlots:' + s.id, member: 'default', load: s.load })),
        ...registry.editorOverlays.list().map(s => ({ id: 'editorOverlays:' + s.id, member: 'default', load: s.load })),
        ...registry.status.list().map(s => ({ id: 'status:' + s.id, member: 'default', load: s.load })),
        ...registry.projectEffects.list().map(s => ({ id: 'projectEffects:' + s.id, member: 'default', load: s.load })),
        ...registry.databaseTabs.list().map(s => ({ id: 'databaseTabs:' + s.id, member: 'default', load: s.load })),
        ...registry.taggerSections.list().map(s => ({ id: 'taggerSections:' + s.id, member: 'default', load: s.load })),
        ...registry.entities.list().filter(s => typeof s.load === 'function')
          .map(s => ({ id: 'entities:' + s.id, member: 'default', load: s.load! })),
        ...registry.appPages.list().map(s => ({ id: 'appPages:' + s.id, member: 'default', load: s.load })),
        ...registry.publicPages.list().map(s => ({ id: 'publicPages:' + s.id, member: 'default', load: s.load })),
        ...registry.shareRenderers.list().map(s => ({ id: 'shareRenderers:' + s.id, member: 'default', load: s.load })),
        ...registry.graphContributors.list().map(s => ({ id: 'graphContributors:' + s.id, member: 'graphContributor', load: s.load })),
      ];

      // Only fail the module fetch, so an eager Vite modulepreload cannot pick
      // a transitive dependency instead of the registration's actual chunk.
      const append = document.head.appendChild.bind(document.head);
      document.head.appendChild = node =>
        node instanceof HTMLLinkElement && node.rel === 'modulepreload' ? node : append(node);

      const loaders = new Map(entries.map(item => [item.id, item] as const));
      Object.assign(window, { __qaLoad: async (id: string) => {
        try {
          const item = loaders.get(id)!;
          const result = await item.load();
          const rec = result as Record<string, unknown> | null;
          if (!rec) return 'missing ' + item.member;
          if (item.member === 'graphContributor') {
            const found = ['build', 'projectRecords', 'projectDocuments', 'finalize', 'subscribe'].find(k => typeof rec[k] === 'function');
            return found ? 'function' : 'missing graphContributor hook';
          }
          return item.member in rec ? typeof rec[item.member] : 'missing ' + item.member;
        } catch (error) {
          return String(error);
        }
      } });
      return [...loaders.keys()];
    }, entry);
  }

  const ids = await boot();
  const coverage = new Map<string, number>();
  const inlined: string[] = [];
  for (const id of ids) {
    await boot();
    armed = true;
    const load = () => page.evaluate(id => (window as unknown as { __qaLoad(id: string): Promise<string> }).__qaLoad(id), id);
    const first = await load();
    armed = false;
    if (!failed) {
      // The production bundle inlines some registrations.
      expect.soft(first, id).toBe('function');
      inlined.push(id);
      continue;
    }
    expect.soft(first, id).toMatch(/fetch|load|import/i);
    expect.soft(await load(), id).toBe('function');
    expect.soft(retried, id).toBe(true);
    const kind = id.split(':')[0];
    coverage.set(kind, (coverage.get(kind) ?? 0) + 1);
  }
  console.log(JSON.stringify({ total: ids.length, injected: Object.fromEntries(coverage), inlinedCount: inlined.length }));
  for (const required of ['actions', 'commands', 'entities', 'graphContributors', 'modals', 'panels', 'shareRenderers', 'viewHistories', 'views']) {
    expect(coverage.get(required) ?? 0, `expected built chunk retry coverage for ${required}`).toBeGreaterThan(0);
  }
});
