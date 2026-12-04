import { it, expect, vi, afterAll } from 'vitest';
import { Hono } from 'hono';
import type { ServerServices } from '../src/core/modules/api.js';
vi.hoisted(() => { process.env.DB_FILE = ':memory:'; });
vi.mock('../src/collab.js', () => ({ readDoc: vi.fn(), withDoc: vi.fn() }));
vi.mock('../src/core/modules/services.js', () => ({ services: {} }));
import { bootServerModules } from '../src/bootstrap/modules.js';
import { mountModules } from '../src/core/modules/lifecycle.js';
import { createServerModules } from '../src/core/modules/registry.js';
it('boots built-ins once per container and rejects duplicate modules and mounting', () => {
  const r = bootServerModules();
  expect(r.modules.list().map(v => v.id)).toEqual(['breakdown', 'callsheets', 'contacts', 'entities', 'moodboards', 'production-media', 'schedule', 'share', 'shot-list', 'storyboard']);
  expect(r.routes.list().map(v => v.id)).toEqual(['callsheets.routes', 'contacts.routes', 'moodboards.routes', 'share.routes', 'breakdown.routes', 'production-media.routes', 'schedule.exports', 'shot-list.exports', 'storyboard.exports']);
  const app = new Hono(); mountModules(app, r);
  const keys = app.routes.map(route => `${route.method} ${route.path}`);
  expect(keys.length).toBeGreaterThan(2);
  expect(new Set(keys).size).toBe(keys.length);
  expect(keys).toContain('GET /api/public/share/:token');
  expect(keys).toContain('GET /api/public/callsheets/:token/:format');
  expect(keys).toContain('GET /api/public/moodboards/:token/view');
  expect(() => mountModules(app, r)).toThrow('already mounted');
  const entry = { id: 'fixture', register() {} };
  expect(() => createServerModules([entry, entry], {} as ServerServices)).toThrow('duplicate module');
});

it('reports the owner and contribution on registration failure', () => {
  expect(() => createServerModules([{ id: 'fixture', register(api) {
    api.modules.add({ id: 'fixture', label: 'Fixture' });
    api.modules.add({ id: 'fixture', label: 'Duplicate' });
  } }], {} as ServerServices)).toThrow('fixture/fixture: duplicate contribution');
});

import { db } from '../src/db.js';
afterAll(() => db.close());
