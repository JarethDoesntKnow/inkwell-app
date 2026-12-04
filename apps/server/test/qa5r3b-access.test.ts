import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import * as Y from 'yjs';
import { addSheetRow, createCallSheet, daySource, draftDigest, projectCallSheets } from '@inkwell/shared/modules/call-sheets';
import { createSchedule, createShootDay, editSchedule, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';

vi.mock('node:crypto', async importOriginal => {
  const crypto = await importOriginal<typeof import('node:crypto')>();
  return { ...crypto, randomBytes: vi.fn(crypto.randomBytes) };
});

const parent = join(homedir(), '.cache', 'inkwell-qa', 'tmp');
mkdirSync(parent, { recursive: true });
const directory = mkdtempSync(join(parent, 'qa5r3b-unit-'));
let app: typeof import('../src/index.js')['app'];
let db: typeof import('../src/db.js')['db'];
let owner: string;
let editor: { cookie: string; id: string };

async function sign(route: string, name: string) {
  const response = await app.request(route, json('', { name, email: name + '@example.test', password: 'safe-password' }));
  expect(response.status).toBe(200);
  return { cookie: response.headers.get('set-cookie')!.split(';')[0], id: (await response.json()).user.id as string };
}

const json = (cookie: string, value: unknown, method = 'POST') => ({
  method, headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(value),
});

beforeAll(async () => {
  vi.stubEnv('DATA_DIR', directory);
  vi.stubEnv('DB_FILE', join(directory, 'data.sqlite'));
  vi.stubEnv('BACKUP_ENABLED', '0');
  vi.stubEnv('CALL_SHEET_WEATHER_URL', '');
  ({ app } = await import('../src/index.js'));
  ({ db } = await import('../src/db.js'));
  owner = (await sign('/api/setup', 'qa5r3b-owner')).cookie;
  editor = await sign('/api/auth/signup', 'qa5r3b-editor');
});

afterAll(() => {
  db?.close();
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});

async function fixture(doc: Y.Doc) {
  const { saveState } = await import('../src/collab.js');
  const response = await app.request('/api/projects', json(owner, { name: 'qa5r3b production' }));
  expect(response.status).toBe(200);
  const project = '/api/projects/' + (await response.json()).project.id;
  const projectId = project.split('/').at(-1)!;
  const writer = { writer: 'qa5r3b-writer', clock: 0 };
  const schedule = createSchedule(doc, writer, 'Shoot', []);
  const dayId = createShootDay(doc, writer, schedule, 'Stage', 'America/Toronto', undefined, { date: '2026-11-26' });
  const day = projectSchedule(doc).days[0];
  const sheet = createCallSheet(doc, writer, day);
  const recipient = addSheetRow(doc, writer, sheet, 'csRecipients', { displayName: 'qa5r3b recipient' });
  const persist = () => saveState('project:' + projectId, doc);
  persist();
  const root = project + '/callsheets';
  const publish = root + '/' + sheet + '/publish';
  const draft = {
    key: crypto.randomUUID(),
    draftHash: await draftDigest(projectCallSheets(doc).sheets[0]),
    dayHash: daySource(day).sourceHash, acknowledge: true,
  };
  const published = await app.request(publish, json(owner, draft));
  expect(published.status).toBe(200);
  const release = root + '/releases/' + (await published.json()).release.id;
  async function grant() {
    const response = await app.request(release + '/grants', json(owner, {}));
    expect(response.status).toBe(200);
    return (await response.json()).grant as { id: string; url: string };
  }
  return { project, projectId, writer, dayId, sheet, recipient, persist, root, publish, draft, release, grant };
}

test('CS6: all indexed denials skip collaborative documents and release payload reads', async () => {
  const doc = new Y.Doc();
  try {
    const f = await fixture(doc);
    const [live, revoked, expired, archived] = await Promise.all([f.grant(), f.grant(), f.grant(), f.grant()]);
    const archive = await (await app.request(f.root + '/archive', { headers: { Cookie: owner } })).json();
    expect((await app.request(f.root + '/grants/' + revoked.id, { method: 'DELETE', headers: { Cookie: owner } })).status).toBe(200);
    db.prepare('UPDATE call_sheet_grants SET expiresAt = ? WHERE id = ?').run(Date.now() - 1, expired.id);

    const { publicRoutes } = await import('../src/modules/call-sheets/routes.js');
    const { services } = await import('../src/core/modules/services.js');
    const { installProjectResources } = await import('../src/kernel/sync/projectResources.js');
    const { defaultServerModules } = await import('../src/bootstrap/modules.js');
    const rebuildIndex = () => installProjectResources(services, defaultServerModules().projectResources.list());
    const readDoc = vi.fn(() => { throw new Error('Public request loaded a Y.Doc'); });
    const publicApp = publicRoutes({ ...services, readDoc });
    const endpoint = (url: string, format: string) => '/callsheets/' + url.split('/').at(-1)! + '/' + format;

    const formats = ['view', 'pdf'];
    const baseline = new Map<string, unknown>();
    const timings: Record<string, Record<string, number[]>> = {};

    async function deny(state: string, url: string) {
      timings[state] = { view: [], pdf: [] };
      const prepare = vi.spyOn(db, 'prepare');
      try {
        for (let round = 0; round < 12; round++) {
          for (const format of formats) {
            const start = performance.now();
            const response = await publicApp.request(endpoint(url, format));
            const body = await response.text();
            timings[state][format].push(performance.now() - start);
            const headers = Object.fromEntries(response.headers);
            const signature = { status: response.status, headers, body };
            expect(signature.status, state).toBe(404);
            expect(JSON.parse(body)).toEqual({ error: 'This call sheet link is unavailable.' });
            expect(headers).toMatchObject({
              'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex, nofollow',
            });
            if (!baseline.has(format)) baseline.set(format, signature);
            expect(signature, `${state} ${format}`).toEqual(baseline.get(format));
          }
        }
        expect(prepare).toHaveBeenCalledTimes(12 * formats.length);
        for (const [sql] of prepare.mock.calls) expect(sql).toContain('JOIN public_project_resources');
        expect(readDoc).not.toHaveBeenCalled();
      } finally {
        prepare.mockRestore();
      }
    }

    await deny('unknown', '/call-sheet/' + 'x'.repeat(43));
    await deny('revoked', revoked.url);
    await deny('expired', expired.url);
    expect((await publicApp.request(endpoint(live.url, 'view'))).status).toBe(200);
    editSchedule(doc, f.writer, [['scDays', f.dayId, 'exists', false]]);
    f.persist();
    await deny('deletedDay', live.url);

    editSchedule(doc, f.writer, [['scDays', f.dayId, 'exists', true]]);
    f.persist();
    expect((await publicApp.request(endpoint(live.url, 'view'))).status).toBe(200);
    expect((await app.request(f.project, { method: 'DELETE', headers: { Cookie: owner } })).status).toBe(200);
    rebuildIndex();
    await deny('deletedProject', live.url);
    // There is no public project undelete endpoint. Model the soft-delete flag used at startup.
    const restoreProject = () => db.prepare('UPDATE projects SET deleted = 0 WHERE id = ?').run(f.projectId);
    restoreProject();
    expect((await publicApp.request(endpoint(live.url, 'view'))).status).toBe(200);

    editSchedule(doc, f.writer, [['scDays', f.dayId, 'exists', false]]);
    f.persist();
    expect((await app.request(f.project, { method: 'DELETE', headers: { Cookie: owner } })).status).toBe(200);
    rebuildIndex();
    restoreProject();
    await deny('softRestoredProjectWithDeletedDay', live.url);
    editSchedule(doc, f.writer, [['scDays', f.dayId, 'exists', true]]);
    f.persist();
    expect((await app.request(f.root + '/archive', json(owner, archive))).status).toBe(200);
    await deny('archiveRestoredProject', archived.url);
    await deny('archiveRestoredProjectSecondGrant', live.url);
    writeFileSync(join(parent, 'qa5r3b-indexed-denial-timing.json'), JSON.stringify(timings, null, 2));
  } finally {
    doc.destroy();
  }
});

for (const action of ['grant', 'publish'] as const) {
  test('CS4 CS6: a demoted editor cannot finish a pending ' + action + ' request', async () => {
    const doc = new Y.Doc();
    try {
      const f = await fixture(doc);
      const invited = await app.request(f.project + '/members', json(owner, { userId: editor.id, role: 'editor' }));
      expect(invited.status).toBe(200);

      let entered!: () => void;
      const reading = new Promise<void>(resolve => { entered = resolve; });
      let resume!: () => void;
      const canFinish = new Promise<void>(resolve => { resume = resolve; });
      const payload = action === 'grant' ? {} : { ...f.draft, key: crypto.randomUUID() };
      const endpoint = action === 'grant' ? f.release + '/grants' : f.publish;
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          entered();
          await canFinish;
          controller.enqueue(new TextEncoder().encode(JSON.stringify(payload)));
          controller.close();
        },
      }, { highWaterMark: 0 });
      const pending = app.request(new Request('http://localhost' + endpoint, {
        method: 'POST', duplex: 'half', headers: {
          Cookie: editor.cookie, 'Content-Type': 'application/json',
        }, body: stream,
      } as RequestInit));
      try {
        await reading;
        const demoted = await app.request(f.project + '/members/' + editor.id, json(owner, { role: 'viewer' }, 'PATCH'));
        expect(demoted.status).toBe(200);
        expect((await app.request(endpoint, json(editor.cookie, payload))).status).toBe(403);
      } finally {
        resume();
        await pending;
      }
      const result = await pending;
      const history = await app.request(
        action === 'grant' ? endpoint : f.root + '/' + f.sheet + '/releases', { headers: { Cookie: owner } },
      );
      const items = await history.json();
      expect.soft(result.status).toBe(403);
      expect(action === 'grant' ? items.grants : items.releases).toHaveLength(action === 'grant' ? 0 : 1);
    } finally {
      doc.destroy();
    }
  });
}

test('CS6: tokens come from the crypto RNG and the public route looks up only their SHA-256 digest', async () => {
  const doc = new Y.Doc();
  try {
    const f = await fixture(doc);
    const rng = vi.mocked(randomBytes);
    rng.mockClear();
    const grant = await f.grant();
    const token = grant.url.split('/').at(-1)!;
    const decoded = Buffer.from(token, 'base64url');
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decoded.toString('base64url')).toBe(token);
    expect(decoded.length * 8).toBeGreaterThanOrEqual(128);
    expect(rng.mock.results.some(({ type, value }, index) => type === 'return' &&
      rng.mock.calls[index][0] >= 16 && Buffer.isBuffer(value) && value.equals(decoded))).toBe(true);

    const row = db.prepare('SELECT * FROM call_sheet_grants WHERE id = ?').get(grant.id);
    expect(row).toMatchObject({ tokenHash: createHash('sha256').update(token).digest('hex') });
    expect(JSON.stringify(row)).not.toContain(token);
    const url = '/api/public/callsheets/' + token + '/view';
    expect((await app.request(url)).status).toBe(200);
    db.prepare('UPDATE call_sheet_grants SET tokenHash = ? WHERE id = ?').run(token, grant.id);
    expect((await app.request(url)).status).toBe(404);
  } finally {
    doc.destroy();
  }
});

test.each(['viewer', 'commenter', 'editor', 'owner'] as const)('Call Sheets route matrix for %s', async role => {
  const doc = new Y.Doc();
  try {
    const f = await fixture(doc);
    let cookie = owner;
    if (role !== 'owner') {
      const member = await sign('/api/auth/signup', 'qa5r3b-matrix-' + role);
      expect((await app.request(f.project + '/members', json(owner, { userId: member.id, role }))).status).toBe(200);
      cookie = member.cookie;
    }

    const grant = await f.grant();
    const archive = await (await app.request(f.root + '/archive', { headers: { Cookie: owner } })).json();
    const draftPath = f.root + '/' + f.sheet;
    const weather = { latitude: 43.65, longitude: -79.38, date: '2026-11-26', timezone: 'America/Toronto' };
    const editorStatus = role === 'editor' || role === 'owner' ? 200 : 403;
    const ownerStatus = role === 'owner' ? 200 : 403;
    const checks: Array<[string, string, number, unknown?]> = [
      ['GET', f.root + '/archive', 200],
      ['GET', f.root + '/weather/configuration', editorStatus],
      ['POST', f.root + '/weather', editorStatus, weather],
      ['GET', draftPath + '/releases', 200],
      ['POST', f.publish, editorStatus, f.draft],
      ['GET', f.release + '/grants', editorStatus],
      ['POST', f.release + '/grants', editorStatus, { recipientId: f.recipient }],
      ...['pdf', 'recipients.csv', 'locations.csv', 'recipients.csv?personal=true'].map(
        (format): [string, string, number] => ['GET', draftPath + '/export/' + format, 200],
      ),
      ...['snapshot', 'pdf', 'general.pdf', 'recipient/' + f.recipient + '/pdf'].map(
        (format): [string, string, number] => ['GET', f.release + '/' + format, 200],
      ),
      ['DELETE', f.root + '/grants/' + grant.id, editorStatus],
      ['DELETE', f.release, editorStatus],
      ['POST', f.root + '/archive', ownerStatus, archive],
    ];
    for (const [method, path, status, data] of checks) {
      const init = data === undefined ? { method, headers: { Cookie: cookie } } : json(cookie, data, method);
      const response = await app.request(path, init);
      expect.soft(response.status, method + ' ' + path).toBe(status);
      if (path === f.publish && response.ok) {
        expect(await response.json()).toMatchObject({ release: { id: f.release.split('/').at(-1), revision: 1 } });
      }
    }
  } finally {
    doc.destroy();
  }
});
