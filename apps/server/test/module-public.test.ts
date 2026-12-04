import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { Hono } from 'hono';
import * as Y from 'yjs';
import { bootServerModules } from '../src/bootstrap/modules.js';
import { db } from '../src/db.js';
import { mountPublicPages } from '../src/core/modules/publicPages.js';
import { mountModules } from '../src/core/modules/lifecycle.js';
import { migrateModules } from '../src/core/modules/migrations.js';
import { createServerModules } from '../src/core/modules/registry.js';
import { createShareService } from '../src/core/modules/shares.js';
import { validateDocument } from '../src/docValidators.js';
import type { Env, ServerServices } from '../src/core/modules/api.js';

vi.hoisted(() => { process.env.DB_FILE = ':memory:'; });
afterAll(() => db.close());
beforeEach(() => {
  db.exec(`
    DROP TABLE IF EXISTS mood_board_grants;
    DROP TABLE IF EXISTS mood_board_release_assets;
    DROP TABLE IF EXISTS mood_board_releases;
    DROP TABLE IF EXISTS share_links;
    DROP TABLE IF EXISTS production_media;
    DROP TABLE IF EXISTS module_migrations;
    DELETE FROM projects;
    DELETE FROM users;
    INSERT INTO users (id, email, name, password_hash, created_at) VALUES ('u', 'u@example.test', 'User', '', 0);
    INSERT INTO projects (id, name, owner_id, created_at, updated_at) VALUES ('p', 'Project', 'u', 0, 0);
  `);
});

const readDoc = (name: string) => new Y.Doc({ guid: name });
const services = { db, readDoc } as ServerServices;
const table = (name: string) => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);

it('discovers sorted server entries without running migrations on import or registration', () => {
  const registry = bootServerModules();
  execFileSync(process.execPath, ['scripts/generate-module-manifests.mjs', '--check']);
  expect(registry.shares.get('breakdown')?.label).toBe('Breakdown sheets');
  expect(table('share_links')).toBeUndefined();
});

it('adopts the legacy share table and rolls back a failed migration batch', () => {
  const migration = bootServerModules().migrations.get('share.links')!;
  migration.up(db);
  const token = 'fixture';
  db.prepare("INSERT INTO share_links (token, project_id, kind, created_at) VALUES (?, 'p', 'fixture', 0)").run(token);
  const migrations = bootServerModules().migrations;
  migrateModules(db, migrations);
  migrateModules(db, migrations);
  const applied = migrations.list().map(({ id, version }) => ({ id, version }));
  expect(db.prepare('SELECT id, version FROM module_migrations ORDER BY id').all()).toEqual(applied);
  expect(db.prepare('SELECT token FROM share_links').get()).toEqual({ token });

  const failing = createServerModules([{ id: 'fixture', register(api) {
    api.migrations.add({ id: 'fixture.first', version: 1, up: database => database.exec('CREATE TABLE test_migration (id TEXT)') });
    api.migrations.add({ id: 'fixture.second', version: 2, up: () => { throw new Error('migration failed'); } });
  } }], services);
  expect(() => migrateModules(db, failing.migrations)).toThrow('migration failed');
  expect(table('test_migration')).toBeUndefined();
  expect(db.prepare('SELECT id, version FROM module_migrations ORDER BY id').all()).toEqual(applied);
});

it('checks resource ownership on creation and on each public read', async () => {
  migrateModules(db, bootServerModules().migrations);
  let active = true;
  const registry = createServerModules([{ id: 'fixture', register(api) {
    api.shares.add({
      id: 'fixture', label: 'Fixture', needsDoc: false,
      validateResource: ({ projectId }, resourceId) => active && projectId === 'p' && resourceId === 'resource',
      resolve: ({ readProject, readDocument }) => ({ id: readProject().guid, doc: readDocument() }),
      allowsMedia: (_data, assetId) => assetId === 'known',
    });
  } }], services);
  const load = vi.fn(readDoc);
  const shares = createShareService({ db, readDoc: load }, registry.shares);
  const input = { kind: 'fixture', resourceId: 'resource' };
  expect(() => shares.create('p', '', { ...input, resourceId: 'missing' })).toThrow('Resource not found');
  const link = shares.create('p', 'u', input);
  await expect(shares.mediaProject(link.token, 'missing', () => false)).rejects.toMatchObject({ status: 404 });
  expect(load).not.toHaveBeenCalled();
  await expect(shares.resolve(link.token)).resolves.toMatchObject({ project: { name: 'Project' }, data: { id: 'project:p', doc: null } });
  active = false;
  await expect(shares.resolve(link.token)).rejects.toMatchObject({ status: 404 });
  expect(shares.list('p').find(row => row.token === link.token)?.views).toBe(1);
  active = true;
  shares.revoke('p', link.token);
  await expect(shares.resolve(link.token)).rejects.toMatchObject({ status: 404 });
});

it('enforces route access centrally and rejects collisions and wildcards before mounting', async () => {
  const modules = (path: string) => createServerModules([{ id: 'fixture', register(api) {
    api.routes.add({
      id: 'fixture.routes',
      groups: [
        { base: '/api', access: 'authenticated', routes: () => new Hono<Env>().get(path, c => c.text('private')) },
        { base: '/api/public', access: 'public', routes: shares => new Hono().get('/fixture', c => {
          expect(Object.keys(shares)).toEqual(['resolve', 'mediaProject']);
          return c.text('public');
        }) },
      ],
    });
  } }], services);
  const app = new Hono<Env>();
  const reserved = new Hono<Env>().get('/api/fixture/:other', c => c.text('reserved'));
  expect(() => mountModules(app, modules('/fixture/:id'), services, reserved)).toThrow('duplicate route');
  expect(() => mountModules(app, modules('/fixture/*'), services)).toThrow('invalid module route');
  expect(app.routes).toHaveLength(0);
  mountModules(app, modules('/fixture/:id'), services);
  expect((await app.request('/api/fixture/one')).status).toBe(401);
  expect(await (await app.request('/api/public/fixture')).text()).toBe('public');
});

it('runs registered document repairs on the existing validation pass', () => {
  const registry = createServerModules([{ id: 'fixture', register(api) {
    api.validators.add({
      id: 'fixture.project', kind: 'project',
      repair(doc, roots) {
        if (!roots || roots.has('fixture')) doc.getMap('fixture').delete('bad');
      },
    });
  } }], services);
  const doc = new Y.Doc();
  doc.getMap('fixture').set('bad', 'bad');
  validateDocument(doc, 'project', new Set(['other']), registry.validators);
  expect(doc.getMap('fixture').has('bad')).toBe(true);
  validateDocument(doc, 'project', new Set(['fixture']), registry.validators);
  expect(doc.getMap('fixture').has('bad')).toBe(false);
  doc.destroy();
});

it('sets privacy headers on tokenized HTML before the public page loads', async () => {
  const app = new Hono<Env>();
  mountPublicPages(app, bootServerModules().publicPages.list(), () => '<main>SPA shell</main>');
  app.get('*', c => c.html('<main>SPA shell</main>'));

  for (const path of ['/share/test-token', '/call-sheet/test-token', '/mood-board/test-token', '/share//test-token', '/call-sheet//test-token', '/mood-board//test-token']) {
    for (const suffix of ['', '/', '///', '?view=print']) {
      const response = await app.request(path + suffix);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe('<main>SPA shell</main>');
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('referrer-policy')).toBe('no-referrer');
      expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow');
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    }
  }
  expect((await app.request('/')).headers.get('x-robots-tag')).toBeNull();
});
