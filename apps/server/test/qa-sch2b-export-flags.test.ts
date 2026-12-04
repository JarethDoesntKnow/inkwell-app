import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as Y from 'yjs';
import { createSchedule, createShootDay } from '@inkwell/shared/modules/shooting-schedule';

const dataDir = mkdtempSync(join(tmpdir(), 'inkwell-qa-sch2b-export-'));
let app: typeof import('../src/index.js')['app'];
let db: typeof import('../src/db.js')['db'];
let cookie: string;
let scheduleUrl: string;
let scriptUrl: string;

beforeAll(async () => {
  vi.stubEnv('DATA_DIR', dataDir);
  vi.stubEnv('DB_FILE', join(dataDir, 'export.sqlite'));
  vi.stubEnv('BACKUP_ENABLED', '0');
  ({ app } = await import('../src/index.js'));
  ({ db } = await import('../src/db.js'));
  const { saveState } = await import('../src/collab.js');
  const setup = await app.request('/api/setup', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Owner', email: 'owner@qa-sch2b.test', password: 'Testing123!' }),
  });
  expect(setup.status).toBe(200);
  cookie = setup.headers.get('Set-Cookie')!.split(';')[0];
  const created = await app.request('/api/projects', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ name: 'Flag checks' }),
  });
  expect(created.ok).toBe(true);
  const { project } = await created.json() as { project: { id: string; documents: { id: string; kind: string }[] } };
  const scriptId = project.documents.find(doc => doc.kind === 'script')!.id;
  const doc = new Y.Doc();
  try {
    const replica = { writer: 'owner', clock: 0 };
    const schedule = createSchedule(doc, replica, 'Shoot', [scriptId]);
    createShootDay(doc, replica, schedule, 'Stage', 'UTC');
    saveState('project:' + project.id, doc);
    scheduleUrl = '/api/projects/' + project.id + '/schedule/' + schedule + '/';
    scriptUrl = '/api/docs/' + scriptId + '/';
  } finally { doc.destroy(); }
});

afterAll(() => {
  db?.close();
  vi.unstubAllEnvs();
  rmSync(dataDir, { recursive: true, force: true });
});

function request(path: string) {
  return app.request(path, { headers: { Cookie: cookie } });
}

const routes = [
  ...['preview', 'csv', 'summary.csv', 'pdf'].map(route => ({ route, type: 'schedule', flags: ['notes', 'inactive'] })),
  ...['shot-list/csv', 'shot-list/pdf'].map(route => ({ route, type: 'script', flags: ['recovery'] })),
  { route: 'storyboard/pdf', type: 'script', flags: ['recovery', 'placeholders'] },
];

test.each(routes)('$type $route strictly validates both forms of Boolean flags', async ({ route, type, flags }) => {
  const path = (type === 'schedule' ? scheduleUrl : scriptUrl) + route;
  for (const value of ['', '?' + flags.map(flag => flag + '=true').join('&'), '?' + flags.map(flag => flag + '=false').join('&')]) {
    const response = await request(path + value);
    expect(response.status, path + value).toBe(200);
    await response.arrayBuffer();
  }
  for (const flag of flags) {
    for (const query of [
      flag + '=', flag + '=1', flag + '=TRUE', flag + '=false%20', flag + '=null',
      flag + '=true&' + flag + '=true', flag + '=true&' + flag + '=false',
    ]) {
      const response = await request(path + '?' + query);
      expect.soft(response.status, path + '?' + query).toBe(400);
    }
  }
});

test.each([
  ['shot-list/pdf', 'paper=legal'],
  ['shot-list/pdf', 'paper=letter&paper=a4'],
  ['storyboard/pdf', 'paper=letter&paper=a4'],
  ['storyboard/pdf', 'layout=2&layout=6'],
])('%s rejects invalid or ambiguous options %s', async (route, query) => {
  const response = await request(scriptUrl + route + '?' + query);
  expect(response.status).toBe(400);
});
