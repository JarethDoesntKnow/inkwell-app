import { expect, test } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import AxeBuilder from '@axe-core/playwright';
import { asAdmin, newProject, newUserContext } from './helpers';

test.describe.configure({ mode: 'serial' });

interface Hit { method: string; url: string; headers: Record<string, string | string[] | undefined>; body: Buffer }
const hits: Hit[] = [];
let mock: Server;
let MOCK = '';

test.beforeAll(async () => {
  mock = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      hits.push({ method: req.method!, url: req.url!, headers: req.headers, body });
      if (req.url === '/translate') {
        const j = JSON.parse(body.toString());
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ translatedText: (j.q as string[]).map((q) => `${q} [${j.target}]`) }));
      }
      if (req.url === '/v1/chat/completions') {
        const j = JSON.parse(body.toString());
        const arr = JSON.parse(j.messages[1].content) as string[];
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(arr.map((x) => `${x} <llm>`)) } }] }));
      }
      if (req.url === '/v1/audio/speech') {
        res.setHeader('content-type', 'audio/mpeg');
        return res.end(Buffer.from([0xff, 0xfb, 0x90, 0x00, 1, 2, 3, 4]));
      }
      if (req.method === 'PUT') {
        res.statusCode = 201;
        return res.end();
      }
      res.statusCode = 404;
      res.end();
    });
  });
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => r()));
  const addr = mock.address() as { port: number };
  MOCK = `http://127.0.0.1:${addr.port}`;
});
test.afterAll(() => mock?.close());

const SCRIPT = 'Title: Bonjour\n\nINT. CAFE - NIGHT\n\nMaya sits down.\n\nMAYA (V.O.)\nWhere is everyone?\n\nCUT TO:\n\nEXT. STREET - DAY\n\nRain.\n';

async function setup(page: import('@playwright/test').Page, name: string) {
  await asAdmin(page);
  await newProject(page, name);
  const projects = (await (await page.request.get('/api/projects')).json()).projects;
  const pid = projects.find((p: { name: string }) => p.name === name).id;
  const doc = (await (await page.request.post(`/api/projects/${pid}/import`, { multipart: { file: { name: 's.fountain', mimeType: 'text/plain', buffer: Buffer.from(SCRIPT) } } })).json()).document;
  return { pid, docId: doc.id as string };
}

test('AutoTranslate via LibreTranslate and via an OpenAI-compatible LLM keeps screenplay structure', async ({ page }) => {
  const { pid, docId } = await setup(page, 'Translate');
  // unconfigured: clear error
  const none = await page.request.post(`/api/docs/${docId}/translate`, { data: { target: 'fr' } });
  expect(none.status()).toBe(502);
  expect((await none.json()).error).toMatch(/translation server/i);
  await page.request.patch('/api/admin/settings', { data: { translate: { kind: 'libretranslate', url: MOCK } } });
  const r = await (await page.request.post(`/api/docs/${docId}/translate`, { data: { target: 'fr' } })).json();
  const t = (await (await page.request.get(`/api/docs/${r.document.id}/script`)).json()).script;
  const lines = t.blocks.map((b: { type: string; runs: { text: string }[] }) => `${b.type}: ${b.runs.map((x) => x.text).join('')}`);
  expect(lines).toEqual(['scene: INT. CAFE [FR] - NUIT', 'action: Maya sits down. [fr]', 'character: MAYA (V.O. [fr])', 'dialogue: Where is everyone? [fr]', 'transition: COUPE À :', 'scene: EXT. STREET [FR] - JOUR', 'action: Rain. [fr]']);
  expect(t.meta.lang).toBe('fr');
  await page.request.patch('/api/admin/settings', { data: { translate: { kind: 'openai', url: `${MOCK}/v1`, model: 'local' } } });
  const r2 = await (await page.request.post(`/api/docs/${docId}/translate`, { data: { target: 'de' } })).json();
  const t2 = (await (await page.request.get(`/api/docs/${r2.document.id}/script`)).json()).script;
  expect(t2.blocks[1].runs[0].text).toBe('Maya sits down. <llm>');
  expect(t2.blocks[0].runs[0].text).toMatch(/^INNEN /);
  void pid;
});

test('TTS server proxy and ReadAloud engine choice; browser voices when unset', async ({ page }) => {
  const { pid, docId } = await setup(page, 'Voices');
  const unset = await page.request.post('/api/tts', { data: { text: 'hi' } });
  expect(unset.status()).toBe(502);
  await page.request.patch('/api/admin/settings', { data: { tts: { kind: 'openai', url: MOCK, model: 'kokoro', voices: 'af_heart,am_adam' } } });
  const ok = await page.request.post('/api/tts', { data: { text: 'Hello there', voice: 'af_heart' } });
  expect(ok.status()).toBe(200);
  expect(ok.headers()['content-type']).toBe('audio/mpeg');
  const req = hits.filter((h) => h.url === '/v1/audio/speech').pop()!;
  expect(JSON.parse(req.body.toString())).toMatchObject({ model: 'kokoro', input: 'Hello there', voice: 'af_heart' });
  await page.goto(`/p/${pid}/d/${docId}`);
  await page.locator('.pm-script:visible').waitFor();
  await page.waitForTimeout(800);
  await page.keyboard.press('Control+Alt+r');
  await expect(page.getByLabel('Voice engine')).toHaveValue('server');
  await expect(page.getByRole('dialog', { name: 'ReadAloud' })).toContainText('MAYA');
});

test('backups go to the server directory, WebDAV and S3 (signed)', async ({ page }) => {
  await setup(page, 'Backups');
  await page.request.patch('/api/admin/settings', { data: { backup: { webdav: { url: `${MOCK}/dav/`, user: 'u', pass: 'p' }, s3: { endpoint: MOCK, bucket: 'bk', region: 'us-east-1', accessKey: 'AK', secretKey: 'SK', prefix: 'ink/' } } } });
  const r = await (await page.request.post('/api/admin/backups', { data: {} })).json();
  expect(r.targets).toEqual([{ target: 'directory', ok: true }, { target: 'webdav', ok: true }, { target: 's3', ok: true }]);
  const dav = hits.find((h) => h.method === 'PUT' && h.url.startsWith('/dav/'))!;
  expect(dav.headers.authorization).toBe('Basic ' + Buffer.from('u:p').toString('base64'));
  expect(dav.body.subarray(0, 2).toString()).toBe('PK');
  const s3 = hits.find((h) => h.method === 'PUT' && h.url.startsWith('/bk/ink/'))!;
  expect(String(s3.headers.authorization)).toMatch(/^AWS4-HMAC-SHA256 Credential=AK\//);
  const list = (await (await page.request.get('/api/admin/backups')).json()).backups;
  expect(list[0].file).toBe(r.file);
  const dl = await page.request.get(`/api/admin/backups/${r.file}`);
  expect((await dl.body()).subarray(0, 2).toString()).toBe('PK');
});

test('video calls embed the configured Jitsi room and explain when unset', async ({ page }) => {
  const { pid } = await setup(page, 'Calls');
  await page.request.patch('/api/admin/settings', { data: { video: { kind: 'none', url: '' } } });
  await page.reload();
  await page.getByRole('tab', { name: 'Call', exact: true }).click();
  await expect(page.locator('.sidebar.right')).toContainText('not configured');
  await page.request.patch('/api/admin/settings', { data: { video: { kind: 'jitsi', url: 'https://meet.example.com' } } });
  await page.reload();
  await page.getByRole('tab', { name: 'Call', exact: true }).click();
  await page.getByRole('button', { name: 'Join call' }).click();
  await expect(page.locator('iframe[title="Video call"]')).toHaveAttribute('src', new RegExp(`^https://meet\\.example\\.com/inkwell-${pid}`));
});

test('roles: commenter can comment but not edit; editor without revision-admin cannot accept revisions', async ({ page, browser }) => {
  const { pid, docId } = await setup(page, 'Roles');
  const c = await newUserContext(browser, 'Cam Commenter', 'cam@example.com');
  const e = await newUserContext(browser, 'Eve Editor', 'eve@example.com');
  await page.request.post(`/api/projects/${pid}/members`, { data: { email: 'cam@example.com', role: 'commenter' } });
  await page.request.post(`/api/projects/${pid}/members`, { data: { email: 'eve@example.com', role: 'editor' } });
  await c.page.goto(`/p/${pid}/d/${docId}`);
  await expect(c.page.locator('.readonly-banner')).toContainText('comment on');
  await expect(c.page.locator('.pm-script:visible')).toHaveAttribute('contenteditable', 'false');
  await c.page.getByRole('tab', { name: 'Comments', exact: true }).click();
  await expect(c.page.getByRole('button', { name: 'Comment on selection' })).toBeVisible();
  expect((await e.page.request.post(`/api/docs/${docId}/revisions/decide`, { data: { mode: 'accept' } })).status()).toBe(403);
  expect((await c.page.request.patch(`/api/docs/${docId}`, { data: { name: 'hacked' } })).status()).toBe(403);
  await page.request.patch(`/api/projects/${pid}/members/${(await (await e.page.request.get('/api/me')).json()).user.id}`, { data: { revisionAdmin: true } });
  expect((await e.page.request.post(`/api/docs/${docId}/revisions/decide`, { data: { mode: 'accept' } })).status()).toBe(200);
  await c.ctx.close();
  await e.ctx.close();
});

test('accessibility: no serious axe violations (incl. colour contrast) on main views, dark and light', async ({ page }) => {
  const { docId } = await setup(page, 'A11y');
  for (const theme of ['dark', 'light']) {
    await page.evaluate((t) => {
      const p = JSON.parse(localStorage.getItem('inkwell:prefs') || '{}');
      localStorage.setItem('inkwell:prefs', JSON.stringify({ ...p, theme: t }));
    }, theme);
    await page.reload();
    await page.locator('.pm-script:visible').waitFor();
    await page.waitForTimeout(800);
    const res = await new AxeBuilder({ page }).disableRules(['region']).analyze();
    const serious = res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(serious.map((v) => `${theme}: ${v.id} ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
  }
  // other main surfaces (dark)
  await page.evaluate(() => {
    const p = JSON.parse(localStorage.getItem('inkwell:prefs') || '{}');
    localStorage.setItem('inkwell:prefs', JSON.stringify({ ...p, theme: 'dark' }));
  });
  await page.reload();
  await page.locator('.pm-script:visible').waitFor();
  const check = async (label: string) => {
    await page.waitForTimeout(700);
    const res = await new AxeBuilder({ page }).disableRules(['region']).analyze();
    const serious = res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(serious.map((v) => `${label}: ${v.id} ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
  };
  const run = async (q: string) => {
    await page.keyboard.press('Control+p');
    await page.keyboard.type(q);
    await page.waitForTimeout(200);
    await page.keyboard.press('Enter');
  };
  await page.keyboard.press('Control+p');
  await check('palette');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+,');
  await check('settings');
  await page.keyboard.press('Escape');
  await run('Open index cards');
  await check('cards');
  await run('Open reports');
  await check('reports');
  await run('Open production breakdown');
  await check('breakdown');
  await run('Browse history');
  await check('history');
  void docId;
});

test('reduced motion is respected', async ({ browser }) => {
  const ctx = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await asAdmin(page);
  await page.keyboard.press('Control+p');
  const d = await page.locator('.modal').evaluate((e) => getComputedStyle(e).animationDuration);
  expect(parseFloat(d)).toBeLessThan(0.01);
  await ctx.close();
});
