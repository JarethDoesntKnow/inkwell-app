import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';

const directory = mkdtempSync(join(tmpdir(), 'qa-sb3b-portable-'));
type ExportedScript = {
  document: { meta: { extensions: { modules: Record<string, { value: Record<string, unknown> }> } } };
};

let app: typeof import('../src/index.js')['app'];
let cookie: string;
let projectId: string;
let docId: string;
let exported: ExportedScript;

async function upload(path: string, name: string, contents: string) {
  const body = new FormData();
  body.set('file', new File([contents], name));
  return app.request(path, { method: 'POST', headers: { Cookie: cookie }, body });
}

async function readExport(id = docId) {
  const response = await app.request(`/api/docs/${id}/export/json`, { headers: { Cookie: cookie } });
  expect(response.status).toBe(200);
  return await response.json() as ExportedScript;
}

beforeAll(async () => {
  vi.stubEnv('DATA_DIR', directory);
  vi.stubEnv('DB_FILE', join(directory, 'qa-sb3b.sqlite'));
  vi.stubEnv('BACKUP_ENABLED', '0');
  ({ app } = await import('../src/index.js'));
  const setup = await app.request('/api/setup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Owner', email: 'owner@qa-sb3b.test', password: 'password1234' }),
  });
  expect(setup.status).toBe(200);
  cookie = setup.headers.get('set-cookie')!.split(';')[0];
  const created = await app.request('/api/projects', {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Portable validation' }),
  });
  expect(created.ok).toBe(true);
  projectId = (await created.json() as { project: { id: string } }).project.id;
  const imported = await upload(`/api/projects/${projectId}/import`, 'fixture.fountain', 'INT. ROOM - DAY\n\nA door opens.');
  expect(imported.ok).toBe(true);
  docId = (await imported.json() as { document: { id: string } }).document.id;
  exported = await readExport();

  const modules = exported.document.meta.extensions.modules;
  for (const name of ['storyboard.entries', 'shot-list.entries']) {
    expect(modules[name].value.records).toEqual([]);
  }
  const control = await upload(`/api/projects/${projectId}/import`, 'control.json', JSON.stringify(exported));
  expect(control.ok, await control.text()).toBe(true);
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});

test.each([
  ['storyboard.entries', 'records', [null]],
  ['storyboard.entries', 'records', [{ map: 'frameFields', id: 'frame', fields: [['position', 7]] }]],
  ['storyboard.entries', 'records', [{ map: 'frameFields', id: 'frame', fields: [], caption: {} }]],
  ['storyboard.entries', 'provenance', [null]],
  ['storyboard.entries', 'provenance', [['source', 'frameFields', 'original', {}]]],
  ['shot-list.entries', 'hints', [[null, 0, 0, 'scene', 'line']]],
  ['shot-list.entries', 'records', [{ map: 'shotFields', id: 'shot', fields: [['title', []]] }]],
  ['shot-list.entries', 'provenance', { source: [] }],
  ['shot-list.entries', 'provenance', [['source', 'shotFields', 'original', 4]]],
  ['shot-list.entries', 'lineProvenance', [['original', null]]],
] as const)('%s rejects malformed %s (%j)', async (name, field, value) => {
  const invalid = structuredClone(exported);
  invalid.document.meta.extensions.modules[name].value[field] = value;
  for (const path of [
    `/api/projects/${projectId}/import`,
    `/api/docs/${docId}/import?mode=merge`,
    `/api/docs/${docId}/import?mode=restore`,
  ]) {
    const response = await upload(path, 'invalid.json', JSON.stringify(invalid));
    expect.soft(response.status, `${path}: ${await response.text()}`).toBe(422);
  }
  expect(await readExport()).toEqual(exported);
});

test.each([
  ['storyboard.entries', 'storyboard', 'storyboardFields'],
  ['shot-list.entries', 'shotList', 'shotFields'],
] as const)('%s rejects a malformed module envelope with a nonnumeric version', async (name, legacyKey, map) => {
  const invalid = structuredClone(exported);
  const meta = invalid.document.meta;
  delete (meta as Record<string, unknown>)[legacyKey];
  const entry = meta.extensions.modules[name];
  const title = 'Coverage to preserve';
  entry.value.records = [{ map, id: crypto.randomUUID(), fields: [['exists', true], ['title', title]] }];
  const path = `/api/projects/${projectId}/import`;
  const control = await upload(path, 'valid-envelope.json', JSON.stringify(invalid));
  expect(control.ok).toBe(true);
  const { document } = await control.json() as { document: { id: string } };
  const controlExport = await readExport(document.id);
  expect(JSON.stringify(controlExport.document.meta.extensions.modules[name].value.records)).toContain(title);

  Object.assign(entry, { version: '1' });
  const response = await upload(path, 'invalid-envelope.json', JSON.stringify(invalid));
  let detail = await response.text();
  if (response.ok) {
    const { document: damaged } = JSON.parse(detail) as { document: { id: string } };
    const accepted = await readExport(damaged.id);
    const records = accepted.document.meta.extensions.modules[name].value.records;
    detail = `Import succeeded. Re-exported records: ${JSON.stringify(records)}`;
  }
  expect(response.status, detail).toBe(422);
});
