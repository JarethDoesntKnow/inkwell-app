import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import * as Y from 'yjs';
import { tupleKey } from '@inkwell/shared/kernel';
import { addSheetRow, createCallSheet, daySource, draftDigest, editCallSheet, projectCallSheets, sheetText } from '@inkwell/shared/modules/call-sheets';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { addScheduleScene, createSchedule, createShootDay, editSchedule, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';
import { callSheetGuard } from '../src/modules/call-sheets/guard.js';
import { createWeather, forecastCacheKey } from '../src/modules/call-sheets/weather.js';
import type { ServerServices } from '../src/core/modules/api.js';

vi.mock('node:crypto', async importOriginal => {
  const crypto = await importOriginal<typeof import('node:crypto')>();
  return { ...crypto, randomBytes: vi.fn(crypto.randomBytes) };
});

const location = mkdtempSync(join(tmpdir(), 'inkwell-callsheets-'));
let app: typeof import('../src/index.js')['app'];
let db: typeof import('../src/db.js')['db'];
let services: ServerServices;
let owner: string, viewer: string, foreign: string, project: string, releaseId: string;
let publishedRequest: Awaited<ReturnType<typeof body>>;
const writer = { writer: 'owner-replica', clock: 0 };
const document = new Y.Doc();
const schedule = createSchedule(document, writer, 'Shoot', []);
const dayId = createShootDay(document, writer, schedule, 'Stage', 'America/Toronto', undefined, {
  date: '2026-11-26', generalCall: { minute: 390, dayOffset: 0, fold: null },
});
const day = () => projectSchedule(document).days[0];
const sheetId = createCallSheet(document, writer, day());
const alice = addSheetRow(document, writer, sheetId, 'csRecipients', {
  displayName: 'Alice Crew', department: 'Camera', phone: 'ALICE-PHONE', email: 'ALICE-EMAIL', contactId: 'ALICE-CONTACT',
});
const bob = addSheetRow(document, writer, sheetId, 'csRecipients', { displayName: 'Bob Crew', phone: 'BOB-PHONE' });
document.getText(sheetText(alice, 'instructions')).insert(0, 'ALICE-GATE');
document.getText(sheetText(bob, 'instructions')).insert(0, 'BOB-GATE');
document.getText(sheetText(sheetId, 'privateNotes')).insert(0, 'PRIVATE-NOTES');
document.getText(sheetText(sheetId, 'notices')).insert(0, '<img src=x onerror=alert(1)>');
const path = () => '/api/projects/' + project + '/callsheets';
const json = (data: unknown, cookie: string, method = 'POST') => ({
  method, headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(data),
});
const member = (url: string, cookie = owner) => app.request(url, { headers: { Cookie: cookie } });
const body = async () => ({ key: crypto.randomUUID(), draftHash: await draftDigest(projectCallSheets(document).sheets[0]),
  dayHash: daySource(day()).sourceHash, acknowledge: true });

beforeAll(async () => {
  vi.stubEnv('DATA_DIR', location);
  vi.stubEnv('DB_FILE', join(location, 'data.sqlite'));
  vi.stubEnv('BACKUP_ENABLED', '0');
  vi.stubEnv('CALL_SHEET_WEATHER_URL', '');
  ({ app } = await import('../src/index.js'));
  ({ db } = await import('../src/db.js'));
  ({ services } = await import('../src/core/modules/services.js'));
  const { saveState } = await import('../src/collab.js');
  const sign = async (route: string, name: string) => {
    const response = await app.request(route, json({ name, email: name + '@example.test', password: 'safe-password' }, ''));
    expect(response.status).toBe(200);
    return { cookie: response.headers.get('set-cookie')!.split(';')[0], user: (await response.json() as { user: { id: string } }).user.id };
  };
  owner = (await sign('/api/setup', 'owner')).cookie;
  const collaborator = await sign('/api/auth/signup', 'viewer');
  viewer = collaborator.cookie;
  foreign = (await sign('/api/auth/signup', 'foreign')).cookie;
  const response = await app.request('/api/projects', json({ name: 'Production' }, owner));
  project = (await response.json() as { project: { id: string } }).project.id;
  db.prepare('INSERT INTO project_members (project_id, user_id, role, added_at) VALUES (?, ?, ?, ?)').run(project, collaborator.user, 'viewer', Date.now());
  saveState('project:' + project, document);
});

afterAll(() => { document.destroy(); db?.close(); vi.unstubAllEnvs(); rmSync(location, { recursive: true, force: true }); });

test('real HTTP ACL, body limits, strict export flags, stale digests and idempotent publication', async () => {
  const url = path() + '/' + sheetId + '/publish';
  const request = await body();
  expect((await app.request(url, json(request, viewer))).status).toBe(403);
  expect((await app.request(url, json(request, foreign))).status).toBe(403);
  expect((await app.request(url, json(null, owner))).status).toBe(400);
  expect((await app.request(url, json('x'.repeat(20_000), owner))).status).toBe(413);
  expect((await app.request(url, json({ ...request, acknowledge: false }, owner))).status).toBe(422);
  expect((await app.request(url, json({ ...request, dayHash: 'old' }, owner))).status).toBe(409);
  expect((await app.request(url, json({ ...request, draftHash: '0'.repeat(64) }, owner))).status).toBe(409);
  const responses = await Promise.all([app.request(url, json(request, owner)), app.request(url, json(request, owner))]);
  expect(responses.map(response => response.status)).toEqual([200, 200]);
  const [first, retry] = await Promise.all(responses.map(response => response.json() as Promise<{ release: { id: string; revision: number } }>));
  expect(first).toEqual(retry);
  expect(first.release.revision).toBe(1);
  releaseId = first.release.id;
  publishedRequest = request;
  const csv = path() + '/' + sheetId + '/export/recipients.csv';
  expect(await (await member(csv, viewer)).text()).not.toContain('ALICE-PHONE');
  expect(await (await member(csv + '?personal=true', viewer)).text()).toContain('ALICE-PHONE');
  for (const query of ['?personal=true&personal=false', '?personal=1', '?unknown=true']) expect((await member(csv + query)).status).toBe(400);
  expect((await app.request(path() + '/weather', json({}, viewer))).status).toBe(403);
  expect(await (await app.request(path() + '/weather', json({}, owner))).json()).toMatchObject({ snapshot: null });
});

test('generated duplicate publication requests replay the same release or reject a different digest', async () => {
  const request = path() + '/' + sheetId + '/publish';
  await fc.assert(fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 4 }), fc.uuid(), async (retried, variant) => {
    const responses = await Promise.all(retried.map(same => app.request(request, json(same ? publishedRequest : {
      ...publishedRequest, draftHash: variant.replaceAll('-', '').repeat(2),
    }, owner))));
    for (const [index, response] of responses.entries()) {
      expect(response.status).toBe(retried[index] ? 200 : 409);
      if (retried[index]) expect(await response.json()).toMatchObject({ release: { id: releaseId, revision: 1 } });
    }
  }), { numRuns: Number(process.env.FUZZ_RUNS || 150), ...(process.env.FUZZ_SEED ? { seed: Number(process.env.FUZZ_SEED) } : {}) });
  expect(db.prepare('SELECT COUNT(*) AS total FROM call_sheet_releases WHERE projectId = ? AND sheetId = ?').get(project, sheetId))
    .toEqual({ total: 1 });
});

test('public grant tokens use at least 128 bits from the crypto RNG and resolve only by digest', async () => {
  const rng = vi.mocked(randomBytes);
  rng.mockClear();
  const response = await app.request(path() + '/releases/' + releaseId + '/grants', json({ recipientId: null }, owner));
  expect(response.status).toBe(200);
  const { grant } = await response.json() as { grant: { id: string; url: string } };
  const token = grant.url.split('/').at(-1)!;
  const bytes = Buffer.from(token, 'base64url');
  expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
  expect(bytes.length * 8).toBeGreaterThanOrEqual(128);
  expect(rng.mock.results.some(({ type, value }, i) => type === 'return' &&
    rng.mock.calls[i][0] >= 16 && Buffer.isBuffer(value) && value.toString('base64url') === token)).toBe(true);

  const digest = createHash('sha256').update(token).digest('hex');
  const lookup = '/api/public/callsheets/' + token + '/view';
  expect(db.prepare('SELECT tokenHash FROM call_sheet_grants WHERE id = ?').get(grant.id)).toEqual({ tokenHash: digest });
  expect((await app.request(lookup)).status).toBe(200);
  db.prepare('UPDATE call_sheet_grants SET tokenHash = ? WHERE id = ?').run(token, grant.id);
  expect((await app.request(lookup)).status).toBe(404);
  db.prepare('DELETE FROM call_sheet_grants WHERE id = ?').run(grant.id);
});

test('release links expose the approved projection across JSON and PDFs and deny uniformly', async () => {
  const endpoint = path() + '/releases/' + releaseId;
  const grant = async (recipientId: string | null) => {
    const response = await app.request(endpoint + '/grants', json({ recipientId }, owner));
    expect(response.status).toBe(200);
    return (await response.json() as { grant: { id: string; url: string } }).grant;
  };
  expect((await app.request(endpoint + '/grants', json({ recipientId: alice }, viewer))).status).toBe(403);
  expect((await app.request(endpoint + '/grants', json({ recipientId: '__proto__' }, owner))).status).toBe(422);
  const grants = await Promise.all([grant(null), grant(alice), grant(bob)]);
  for (const [index, entry] of grants.entries()) {
    const token = entry.url.split('/').at(-1)!;
    const publicPath = '/api/public/callsheets/' + token;
    const response = await app.request(publicPath + '/view');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    const raw = await response.text();
    expect(raw).not.toMatch(/PRIVATE-NOTES|PHONE|EMAIL|CONTACT/);
    expect(raw.includes('ALICE-GATE')).toBe(index === 1);
    expect(raw.includes('BOB-GATE')).toBe(index === 2);
    expect((await app.request(publicPath + '/view?recipientId=' + alice)).status).toBe(400);
    expect(JSON.stringify(db.prepare('SELECT * FROM call_sheet_grants WHERE id = ?').get(entry.id))).not.toContain(token);
    const result = await app.request(publicPath + '/pdf');
    expect(result.status).toBe(200);
    const file = join(location, 'release-' + index + '.pdf');
    writeFileSync(file, Buffer.from(await result.arrayBuffer()));
    const text = execFileSync('pdftotext', [file, '-'], { encoding: 'utf8' });
    expect(text).not.toMatch(/PRIVATE-NOTES|PHONE|EMAIL|CONTACT/);
    expect(text.includes('ALICE-GATE')).toBe(index === 1);
    expect(text.includes('BOB-GATE')).toBe(index === 2);
  }
  const url = (entry: typeof grants[number]) => '/api/public/callsheets/' + entry.url.split('/').at(-1) + '/view';
  const unknown = await app.request('/api/public/callsheets/' + 'x'.repeat(43) + '/view');
  expect(unknown.status).toBe(404);
  const expected = await unknown.text();
  expect((await app.request(path() + '/grants/' + grants[0].id, { method: 'DELETE', headers: { Cookie: owner } })).status).toBe(200);
  expect(await (await app.request(url(grants[0]))).text()).toBe(expected);
  db.prepare('UPDATE call_sheet_grants SET expiresAt = ? WHERE id = ?').run(Date.now() - 1, grants[1].id);
  expect(await (await app.request(url(grants[1]))).text()).toBe(expected);
  const { saveState } = await import('../src/collab.js');
  editCallSheet(document, writer, [['csRecipients', bob, 'displayName', 'Changed name']]);
  saveState('project:' + project, document);
  expect(await (await app.request(url(grants[2]))).text()).toContain('Bob Crew');
  const second = await app.request(path() + '/' + sheetId + '/publish', json(await body(), owner));
  expect(await second.json()).toMatchObject({ release: { revision: 2 } });
  const duplication = await app.request('/api/projects/' + project + '/duplicate', json({}, owner));
  expect(duplication.status).toBe(200);
  const copied = (await duplication.json() as { project: { id: string } }).project.id;
  expect(db.prepare('SELECT copied FROM call_sheet_releases WHERE projectId = ?').all(copied)).toEqual([{ copied: 1 }, { copied: 1 }]);
  const copiedRelease = db.prepare('SELECT id, sourceHash, payloadJson FROM call_sheet_releases WHERE projectId = ? AND revision = 1').get(copied) as
    { id: string; sourceHash: string; payloadJson: string };
  const originalRelease = db.prepare('SELECT sourceHash, dayId FROM call_sheet_releases WHERE id = ?').get(releaseId) as
    { sourceHash: string; dayId: string };
  expect(JSON.parse(copiedRelease.payloadJson).source.dayId).not.toBe(originalRelease.dayId);
  expect(copiedRelease.sourceHash).toBe(originalRelease.sourceHash);
  expect(JSON.parse(copiedRelease.payloadJson).source.sourceHash).toBe(copiedRelease.sourceHash);
  const copiedSnapshot = await member('/api/projects/' + copied + '/callsheets/releases/' + copiedRelease.id + '/snapshot', owner);
  expect(copiedSnapshot.status).toBe(200);
  expect(db.prepare('SELECT id FROM call_sheet_grants WHERE projectId = ?').all(copied)).toEqual([]);
  const readDoc = vi.fn(() => { throw new Error('A public grant lookup loaded a collaborative document'); });
  const { publicRoutes } = await import('../src/modules/call-sheets/routes.js');
  const publicApp = publicRoutes({ ...services, readDoc });
  const route = (entry: typeof grants[number], format: string) => '/callsheets/' + entry.url.split('/').at(-1) + '/' + format;
  expect((await publicApp.request(route(grants[2], 'view'))).status).toBe(200);
  const { installProjectResources } = await import('../src/kernel/sync/projectResources.js');
  const { defaultServerModules } = await import('../src/bootstrap/modules.js');
  db.prepare('UPDATE projects SET deleted = 1 WHERE id = ?').run(project);
  installProjectResources(services, defaultServerModules().projectResources.list());
  expect((await publicApp.request(route(grants[2], 'view'))).status).toBe(404);
  db.prepare('UPDATE projects SET deleted = 0 WHERE id = ?').run(project);
  expect((await publicApp.request(route(grants[2], 'view'))).status).toBe(200);
  for (const [map, id, field, value] of [
    ['csSheets', sheetId, 'status', 'archived'],
    ['scDays', dayId, 'exists', false],
    ['scSchedules', schedule, 'exists', false],
  ] as const) {
    const probe = new Y.Doc();
    Y.applyUpdate(probe, Y.encodeStateAsUpdate(document));
    if (map === 'csSheets') editCallSheet(probe, writer, [[map, id, field, value]]);
    else editSchedule(probe, writer, [[map, id, field, value]]);
    saveState('project:' + project, probe);
    for (const format of ['view', 'pdf']) {
      for (const grant of grants) {
        const response = await publicApp.request(route(grant, format));
        expect(response.status).toBe(404);
        expect(await response.text()).toBe(expected);
      }
    }
    probe.destroy();
  }
  expect(readDoc).not.toHaveBeenCalled();
  editSchedule(document, writer, [['scDays', dayId, 'exists', false]]);
  saveState('project:' + project, document);
  expect(await (await app.request(url(grants[2]))).text()).toBe(expected);
});

test('private archive restores draft identities and history, revokes grants, and keeps other project data', async () => {
  const { readDoc } = await import('../src/collab.js');
  const archivePath = path() + '/archive';
  const archive = await (await member(archivePath, viewer)).json() as Record<string, unknown>;
  expect(archive).toMatchObject({ projectId: project, releases: [{ revision: 1 }, { revision: 2 }] });
  expect(JSON.stringify(archive)).not.toMatch(/tokenHash|requestKey|CALL_SHEET_WEATHER_SECRET/);
  expect((await app.request(archivePath, json(archive, viewer))).status).toBe(403);
  expect((await app.request(archivePath, json({ ...archive, releases: [null] }, owner))).status).toBe(422);
  const restored = await app.request(archivePath, json(archive, owner));
  expect(restored.status, await restored.text()).toBe(200);
  const stored = readDoc('project:' + project);
  try {
    expect(projectCallSheets(stored).sheets[0].recipients.map(row => row.id)).toEqual([alice, bob]);
    expect(projectSchedule(stored).days[0].live).toBe(false);
  } finally { stored.destroy(); }
  const generation = db.prepare('SELECT scope_doc_id FROM ydoc_replacements WHERE name = ? ORDER BY seq DESC').get('project:' + project);
  expect(generation).toMatchObject({ scope_doc_id: 'callsheets:private-project-archive' });
});

test('sync guard accepts independently valid overrides and rejects hostile operations and another owner’s deletes', () => {
  const server = new Y.Doc(), client = new Y.Doc();
  const guard = callSheetGuard(services);
  const sync = (owners?: Parameters<typeof guard>[0]['owners']) => {
    const update = Y.encodeStateAsUpdate(client, Y.encodeStateVector(server));
    guard({ name: 'project:' + project, document: server, structs: Y.decodeUpdate(update).structs, update, owners, userId: 'editor' });
    Y.applyUpdate(server, update);
  };
  try {
    Y.applyUpdate(client, Y.encodeStateAsUpdate(document));
    expect(() => sync()).not.toThrow();
    editCallSheet(client, { writer: 'offline', clock: 0 }, [
      ['csRecipients', alice, 'call', { minute: 90, dayOffset: 0, fold: null }],
      ['csSheets', sheetId, 'source', { ...daySource(day()), date: '2026-11-01' }],
    ]);
    expect(() => sync()).not.toThrow();
    expect(projectCallSheets(server).sheets[0].warnings).toContain('Review individual call times.');
    const keys = document.getMap('csSheets');
    const key = [...keys.keys()][0];
    client.getMap('csSheets').delete(key);
    expect(() => sync(new Map([[document.clientID, { id: 'owner', name: 'Owner' }]]))).toThrow(/someone else/);
    client.getMap('csRecipients').set(tupleKey([alice, 'constructor', crypto.randomUUID()]), { v: { bad: true }, writer: 'new', t: 999 });
    expect(() => sync()).toThrow(/Invalid Call Sheets field/);
  } finally { client.destroy(); server.destroy(); }
});

// Pre-QA stress seeds: 91731, 1028467, 4109473, 8675309.
test('forecast cache keys distinguish dates, timezones and adapter versions', () => {
  fc.assert(fc.property(fc.integer({ min: -90, max: 90 }), fc.integer({ min: -180, max: 180 }), (latitude, longitude) => {
    const config = { endpoint: 'https://weather.invalid', version: '1' };
    const coordinates = { latitude, longitude, date: '2026-11-26', timezone: 'UTC' };
    const key = forecastCacheKey(config, coordinates);
    expect(forecastCacheKey(config, { ...coordinates, timezone: 'America/Toronto' })).not.toBe(key);
    expect(forecastCacheKey(config, { ...coordinates, date: '2026-11-27' })).not.toBe(key);
    expect(forecastCacheKey({ ...config, version: '2' }, coordinates)).not.toBe(key);
  }), { numRuns: Number(process.env.FUZZ_RUNS || 150), ...(process.env.FUZZ_SEED ? { seed: Number(process.env.FUZZ_SEED) } : {}) });
});

test('provider deduplicates, rate limits, times out and offers an eligible stale forecast', async () => {
  let clock = Date.parse('2026-11-26T10:00:00Z');
  const request = { latitude: 43, longitude: -79, date: '2026-11-26', timezone: 'America/Toronto' };
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({
    forecastDate: request.date, timezone: request.timezone, summary: 'Overcast',
  }));
  const weather = createWeather({ endpoint: 'https://weather.invalid', version: '1', attribution: 'Local station', retentionMs: 3_700_000 }, fetcher, () => clock);
  const both = await Promise.all([weather('a', request), weather('b', request)]);
  expect(both[0].snapshot).toMatchObject({ summary: 'Overcast', stale: false });
  expect(both[0]).toEqual(both[1]);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect((await weather('a', { ...request, latitude: 44 })).message).toContain('Too many');
  clock += 3_600_001;
  fetcher.mockRejectedValueOnce(new DOMException('Timeout', 'TimeoutError'));
  expect((await weather('a', request)).snapshot).toMatchObject({ summary: 'Overcast', stale: true });
  clock += 100_000;
  fetcher.mockRejectedValueOnce(new DOMException('Timeout', 'TimeoutError'));
  expect((await weather('a', request)).snapshot).toBeNull();
});


test('project duplication uses the same orphan script ID in Schedule and Call Sheets', async () => {
  const created = await app.request('/api/projects', json({ name: 'Orphaned source', kind: 'empty' }, owner));
  expect(created.status).toBe(200);
  const { project: original } = await created.json() as { project: { id: string } };
  const source = new Y.Doc();
  const replica = { writer: 'orphan-source', clock: 0 };
  const scriptId = 'deleted-script';
  const script = parseFountain('INT. STAGE - DAY\n\nA stand-in takes position.');
  const scripts = new Map([[scriptId, { name: 'Script', script }]]);
  const scheduleId = createSchedule(source, replica, 'Schedule', [scriptId]);
  const dayId = createShootDay(source, replica, scheduleId, 'Stage', 'UTC');
  const [board] = projectSchedule(source, scripts).boards;
  addScheduleScene(source, replica, board, board.available[0], dayId, null);
  createCallSheet(source, replica, projectSchedule(source, scripts).days[0]);
  try {
    const { saveState } = await import('../src/collab.js');
    saveState('project:' + original.id, source);
    const duplicate = await app.request('/api/projects/' + original.id + '/duplicate', json({}, owner));
    expect(duplicate.status, await duplicate.clone().text()).toBe(200);
    const { project: copied } = await duplicate.json() as { project: { id: string } };
    const target = services.readDoc('project:' + copied.id);
    try {
      const [draft] = projectCallSheets(target).sheets;
      const [scene] = draft.source.scenes;
      const strip = projectSchedule(target).days[0].strips.find(strip => strip.id === scene.stripId);
      expect(scene.docId).not.toBe(scriptId);
      expect(strip?.ref?.docId).toBe(scene.docId);
    } finally {
      target.destroy();
    }
  } finally {
    source.destroy();
  }
});

test('malformed live call sheet data returns 422 on archive download and records a warning on account export', async () => {
  const created = await app.request('/api/projects', json({ name: 'Malformed Call Sheet', kind: 'empty' }, owner));
  expect(created.status).toBe(200);
  const { project: broken } = await created.json() as { project: { id: string } };
  const doc = new Y.Doc();
  try {
    doc.getMap('csSheets').set(tupleKey(['sheet-bad', 'title', crypto.randomUUID()]), { v: { notAString: true }, t: 1, writer: 'corrupt' });
    const { saveState } = await import('../src/collab.js');
    saveState('project:' + broken.id, doc);
    const archiveRes = await member('/api/projects/' + broken.id + '/callsheets/archive', owner);
    expect(archiveRes.status).toBe(422);
    const { backupFiles } = await import('../src/core/modules/data.js');
    const warnings: { codec: string; message: string }[] = [];
    backupFiles({ project: doc, projectId: broken.id }, undefined, (codec, error) => {
      warnings.push({ codec, message: (error as Error).message });
    });
    expect(warnings.some(entry => entry.codec === 'callsheets.archive')).toBe(true);
  } finally {
    doc.destroy();
  }
});
