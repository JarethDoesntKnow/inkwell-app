import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import type { WebRegistries } from '../apps/web/src/core/modules/api.js';

test('production registrations retry the same bundled loader after its chunk fails', async ({ page }) => {
  test.setTimeout(180_000);
  const manifest = JSON.parse(readFileSync(resolve(process.env.WEB_DIST ?? 'apps/web/dist', '.vite/manifest.json'), 'utf8'));
  const entry = '/' + manifest['index.html'].file;
  const main = '/' + manifest['src/MainApp.tsx'].file;
  const fixture = '/__qa-built-retry';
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
      const specs = {
        commands: [...registry.commands.list(), ...registry.commandProviders.list().flatMap(provider => provider.commands(null))],
        actions: registry.actions.list(),
        views: registry.views.list(),
      };
      // Only fail the module fetch, so an eager Vite modulepreload cannot pick
      // a transitive dependency instead of the registration's actual chunk.
      const append = document.head.appendChild.bind(document.head);
      document.head.appendChild = node =>
        node instanceof HTMLLinkElement && node.rel === 'modulepreload' ? node : append(node);

      const loaders = new Map(Object.entries(specs).flatMap(([kind, entries]) =>
        entries.map(spec => [kind + ':' + spec.id, spec.load] as const)));
      Object.assign(window, { __qaLoad: async (id: string) => {
        try {
          const result = await loaders.get(id)!();
          const member = id.startsWith('commands:') ? 'run' : 'default';
          return result && member in result ? typeof (result as Record<string, unknown>)[member] : 'missing ' + member;
        } catch (error) {
          return String(error);
        }
      } });
      return [...loaders.keys()];
    }, entry);
  }

  const ids = await boot();
  const coverage = new Set<string>();
  for (const id of ids) {
    await boot();
    armed = true;
    const load = () => page.evaluate(id => (window as unknown as { __qaLoad(id: string): Promise<string> }).__qaLoad(id), id);
    const first = await load();
    armed = false;
    if (!failed) {
      // The production bundle inlines some registrations.
      expect(first, id).toBe('function');
      continue;
    }
    expect(first, id).toMatch(/fetch|load|import/i);
    expect(await load(), id).toBe('function');
    expect(retried, id).toBe(true);
    coverage.add(id.split(':')[0]);
  }
  expect([...coverage].sort()).toEqual(['actions', 'commands', 'views']);
});
