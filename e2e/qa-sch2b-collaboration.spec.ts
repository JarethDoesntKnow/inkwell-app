import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { shotProject } from './fixtures/shots';
import { newUserContext } from './helpers';

test.use({ serviceWorkers: 'block', actionTimeout: 10_000 });

const schedule = (page: Page) => page.locator('.schedule-view:visible').last();
const button = (page: Page, name: string) => schedule(page).getByRole('button', { name, exact: true });
const modal = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const day = (page: Page, name: string) => schedule(page).locator('.schedule-day').filter({
  has: page.getByRole('heading', { name, exact: true }),
});

async function openSchedule(page: Page) {
  await page.getByRole('button', { name: 'Command palette (Ctrl/Cmd+P)', exact: true }).click();
  const palette = modal(page, 'Command palette');
  await palette.getByRole('combobox').fill('Open Shooting Schedule');
  await palette.getByRole('option').filter({ hasText: 'Open Shooting Schedule' }).first().click();
  await expect(schedule(page).getByRole('heading', { name: 'Shooting Schedule', exact: true })).toBeVisible();
}

async function setup(page: Page, mixedScripts = false) {
  const { projectId, docId } = await shotProject(page);
  if (mixedScripts) {
    expect(await page.request.post('/api/projects/' + projectId + '/import', { multipart: {
      file: {
        name: 'Second Unit.fountain',
        mimeType: 'text/plain',
        buffer: Buffer.from('EXT. BACKLOT - DAY\n\nSecond unit action.'),
      },
    } })).toBeOK();
    await page.reload();
  }
  await openSchedule(page);
  await button(page, 'New schedule').click();
  const form = modal(page, 'New schedule');
  await form.getByLabel('Schedule name').fill('October shoot');
  await form.getByRole('checkbox', { name: 'Coverage', exact: true }).last().check();
  if (mixedScripts) await form.getByRole('checkbox', { name: 'Second Unit', exact: true }).check();
  await form.getByRole('button', { name: 'Create schedule' }).click();
  {
    const name = 'Stage';
    await button(page, 'Add shoot day').click();
    const form = modal(page, 'Add shoot day');
    await form.getByLabel('Day label').fill(name);
    await form.getByLabel('Shoot date').fill('2026-10-31');
    await form.getByLabel('IANA timezone').fill('America/Toronto');
    await form.getByLabel('General call').fill('03:00');
    await form.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(day(page, name)).toBeVisible();
  }
  const id = await schedule(page).getByLabel('Schedule', { exact: true }).inputValue();
  const project = '/api/projects/' + projectId;
  await expect.poll(async () => (await page.request.get(project + '/schedule/' + id + '/preview')).status()).toBe(200);
  return { projectId, docId, id, project, preview: project + '/schedule/' + id + '/preview' };
}

type Fixture = Awaited<ReturnType<typeof setup>>;

async function addPeer(page: Page, browser: Browser, fixture: Fixture) {
  const email = 'schedule-peer-' + crypto.randomUUID() + '@example.com';
  const { ctx, page: peer } = await newUserContext(browser, 'Schedule peer', email);
  try {
    expect(await page.request.post(fixture.project + '/members', { data: { email, role: 'editor' } })).toBeOK();
    await peer.goto('/p/' + fixture.projectId + '/d/' + fixture.docId);
    await openSchedule(peer);
    await expect(day(peer, 'Stage')).toBeVisible();
    return { ctx, peer, email };
  } catch (error) {
    await ctx.close();
    throw error;
  }
}

async function disconnect(page: Page, projectId: string, held: boolean) {
  await page.evaluate(({ projectId, held }) => {
    type Socket = { disconnect(): void; connect(): Promise<void>; originalConnect?: () => Promise<void> };
    const runtime = globalThis as unknown as {
      __inkConns: Map<string, { provider: { configuration: { websocketProvider: Socket } } }>;
    };
    const socket = runtime.__inkConns.get('project:' + projectId)!.provider.configuration.websocketProvider;
    if (held) {
      socket.originalConnect = socket.connect;
      socket.connect = async () => {};
      socket.disconnect();
    } else if (socket.originalConnect) {
      socket.connect = socket.originalConnect;
      delete socket.originalConnect;
      void socket.connect();
    }
  }, { projectId, held });
}

async function scheduleRoom(page: Page, heading = 'TEST ROOM') {
  if (await button(page, 'Unscheduled').isVisible()) await button(page, 'Unscheduled').click();
  const room = schedule(page).locator('.schedule-list > li').filter({ hasText: heading });
  await room.getByRole('button', { name: /Schedule scene/ }).click();
  const form = modal(page, 'Schedule scene');
  await form.getByLabel('Destination').selectOption({ label: 'Stage · 2026-10-31' });
  await form.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(day(page, 'Stage')).toContainText(heading);
}

async function editDay(page: Page) {
  await day(page, 'Stage').getByRole('button', { name: 'Edit day' }).click();
  return modal(page, 'Edit shoot day');
}

test('SC8: reconnect delivers a peer note after the creator has undone strip creation', async ({ page, browser }, info) => {
  const fixture = await setup(page);
  const { ctx, peer } = await addPeer(page, browser, fixture);
  try {
    await scheduleRoom(page);
    await day(peer, 'Stage').locator('.schedule-select').filter({ hasText: 'TEST ROOM' }).click();
    await disconnect(peer, fixture.projectId, true);
    await peer.getByLabel('Strip notes', { exact: true }).fill('Late offline note');
    await button(page, 'Undo schedule edit').click();
    await expect(day(page, 'Stage')).not.toContainText('TEST ROOM');
    await expect.poll(async () => (await (await page.request.get(fixture.preview)).json()).days[0].strips).toEqual([]);
    await disconnect(peer, fixture.projectId, false);
    const recovery = schedule(page).locator('section').filter({ has: page.getByRole('heading', { name: 'Recovery', exact: true }) });
    await recovery.locator('.schedule-select').filter({ hasText: 'TEST ROOM' }).click();
    await expect(page.getByLabel('Strip notes', { exact: true })).toHaveValue('Late offline note');
    await page.screenshot({ path: info.outputPath('late-note-recovery.png') });
    await button(page, 'Redo schedule edit').click();
    await day(page, 'Stage').locator('.schedule-select').filter({ hasText: 'TEST ROOM' }).click();
    await expect(page.getByLabel('Strip notes', { exact: true })).toHaveValue('Late offline note');
  } finally { await ctx.close(); }
});

test('SC3: independently valid offline day edits converge across the spring DST gap', async ({ page, browser }, info) => {
  const fixture = await setup(page);
  const { ctx, peer } = await addPeer(page, browser, fixture);
  try {
    await disconnect(peer, fixture.projectId, true);
    const peerForm = await editDay(peer);
    await peerForm.getByLabel('General call').fill('02:30');
    await peerForm.getByLabel('Unit').fill('Offline unit');
    await peerForm.getByRole('button', { name: 'Save' }).click();
    await expect(day(peer, 'Stage')).toContainText('Offline unit');
    const ownerForm = await editDay(page);
    await ownerForm.getByLabel('Shoot date').fill('2026-03-08');
    await ownerForm.getByRole('button', { name: 'Save' }).click();
    await expect.poll(async () => (await (await page.request.get(fixture.preview)).json()).days[0].date).toBe('2026-03-08');
    await disconnect(peer, fixture.projectId, false);
    await expect(day(page, 'Stage')).toContainText('Offline unit', { timeout: 7000 });
    await expect(day(page, 'Stage').getByRole('status')).toContainText('clock change gap');
    await expect(day(peer, 'Stage').getByRole('status')).toContainText('clock change gap');
    await page.screenshot({ path: info.outputPath('dst-gap.png') });
    const form = await editDay(peer);
    await expect(form.getByLabel('Shoot date')).toHaveValue('2026-03-08');
    await expect(form.getByLabel('General call')).toHaveValue('02:30');
    await form.getByLabel('General call').fill('03:30');
    await form.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(async () => (await (await page.request.get(fixture.preview)).json()).days[0], { timeout: 15_000 })
      .toMatchObject({ unit: 'Offline unit', generalCall: { minute: 210, fold: null } });
  } finally { await ctx.close(); }
});

test('SC9 SC11: public share refreshes, keeps both notes private, and revokes access immediately', async ({ page, browser }, info) => {
  const fixture = await setup(page);
  await scheduleRoom(page);
  await day(page, 'Stage').locator('.schedule-select').filter({ hasText: 'TEST ROOM' }).click();
  await page.getByLabel('Strip notes', { exact: true }).fill('Private strip sentinel');
  await day(page, 'Stage').getByRole('button', { name: 'Stage', exact: true }).click();
  await page.getByLabel('Day notes', { exact: true }).fill('Private day sentinel');
  const output = fixture.preview.replace(/preview$/, '');
  await expect.poll(async () => (await page.request.get(output + 'csv?notes=true')).text()).toContain('Private strip sentinel');
  await expect.poll(async () => (await page.request.get(output + 'summary.csv?notes=true')).text()).toContain('Private day sentinel');

  await button(page, 'Manage share links').click();
  await page.getByRole('button', { name: 'Create view-only link' }).click();
  const href = (await page.getByRole('link', { name: 'Open link', exact: true }).getAttribute('href'))!;
  const guest = await browser.newContext();
  try {
    const publicPage = await guest.newPage();
    const response = await guest.request.get('/api/public' + href);
    expect(response.status()).toBe(200);
    expect(response.headers()['cache-control']).toBe('no-store');
    const { data } = await response.json();
    expect(Object.keys(data).sort()).toEqual(['days', 'live', 'name']);
    // builder: the public day allowlist now includes the shared call display and warnings.
    expect(Object.keys(data.days[0]).sort()).toEqual([
      'call', 'date', 'generalCall', 'id', 'label', 'strips', 'summary', 'timezone', 'totals', 'unit', 'warnings',
    ]);
    expect(Object.keys(data.days[0].strips[0]).sort()).toEqual([
      'cast', 'changes', 'eighths', 'id', 'kind', 'minutes', 'name', 'script',
    ]);
    expect(data.days[0].generalCall.minute).toBe(180);
    expect(data.days[0].date).toBe('2026-10-31');
    expect(data.days[0].strips[0].name).toContain('TEST ROOM');
    expect(JSON.stringify(data)).not.toMatch(/Private (strip|day) sentinel|private action|primaryLocation|sceneRef|docId/);
    await publicPage.goto(href);
    await expect(publicPage.getByText('TEST ROOM', { exact: false })).toBeVisible();
    await expect(publicPage.locator('body')).not.toContainText(/Private (strip|day) sentinel|private action/);
    expect((await guest.request.get(fixture.preview)).status()).toBe(401);
    await publicPage.screenshot({ path: info.outputPath('public-share.png') });
    await expect(publicPage.locator('body')).toContainText('03:00');

    await page.keyboard.press('Escape');
    const dayForm = await editDay(page);
    await dayForm.getByLabel('Day label').fill('Revised stage');
    await dayForm.getByRole('button', { name: 'Save' }).click();
    await expect.poll(async () => (await (await guest.request.get('/api/public' + href)).json()).data.days[0].label).toBe('Revised stage');
    await publicPage.reload();
    await expect(publicPage.getByRole('heading', { name: 'Revised stage' })).toBeVisible();

    await button(page, 'Manage share links').click();
    await page.getByRole('button', { name: 'Turn off link' }).click();
    await expect(page.getByRole('link', { name: 'Open link' })).toHaveCount(0);
    const revoked = await guest.request.get('/api/public' + href);
    expect(revoked.status()).toBe(404);
    expect(await revoked.text()).toBe(await (await guest.request.get('/api/public/share/' + 'x'.repeat(32))).text());
    await publicPage.reload();
    await expect(publicPage.getByRole('heading', { name: 'Revised stage' })).toHaveCount(0);
  } finally { await guest.close(); }
});

test('SC9: an open schedule follows editor demotion to viewer', async ({ page, browser }, info) => {
  const fixture = await setup(page);
  const { ctx, peer, email } = await addPeer(page, browser, fixture);
  const links = fixture.project + '/share-links';
  const entry = { kind: 'schedule', resourceId: fixture.id };
  try {
    const created = await peer.request.post(links, { data: entry });
    expect(created).toBeOK();
    const { link: { token } } = await created.json();
    expect(typeof token).toBe('string');
    const form = await editDay(peer);
    await form.getByLabel('Day label').fill('Pending peer label');

    expect(await page.request.post(fixture.project + '/members', { data: { email, role: 'viewer' } })).toBeOK();
    expect((await peer.request.post(links, { data: entry })).status()).toBe(403);
    expect((await peer.request.delete(links + '/' + token)).status()).toBe(403);
    expect(await peer.request.get(fixture.preview.replace(/preview$/, 'csv'))).toBeOK();
    const save = form.getByRole('button', { name: 'Save', exact: true });
    if (await save.isVisible()) await save.click();
    await expect(day(peer, 'Stage')).toBeVisible();
    await expect(button(peer, 'Add shoot day')).toHaveCount(0);
    await expect(button(peer, 'Manage share links')).toHaveCount(0);
    expect((await (await page.request.get(fixture.preview)).json()).days[0].label).toBe('Stage');
    await peer.screenshot({ path: info.outputPath('demoted-viewer.png') });
  } finally { await ctx.close(); }
});

test('SC3 SC10 SC14: restoring one script preserves the offline note for another script in the same schedule', async ({ page, browser }, info) => {
  const fixture = await setup(page, true);
  await scheduleRoom(page);
  await scheduleRoom(page, 'BACKLOT');
  const currentDay = async () => (await (await page.request.get(fixture.preview)).json()).days[0];
  await expect.poll(async () => (await currentDay()).strips.length).toBe(2);
  const original = await currentDay();
  const archive = await page.request.get('/api/docs/' + fixture.docId + '/export/json');
  expect(archive).toBeOK();
  const file = { name: 'coverage.json', mimeType: 'application/json', buffer: await archive.body() };
  const { ctx, peer } = await addPeer(page, browser, fixture);
  try {
    await day(peer, 'Stage').locator('.schedule-select').filter({ hasText: 'BACKLOT' }).click();
    await disconnect(peer, fixture.projectId, true);
    const note = peer.getByLabel('Strip notes', { exact: true });
    await note.fill('Keep the second unit note');
    await expect(note).toHaveValue('Keep the second unit note');
    const restore = await page.request.post('/api/docs/' + fixture.docId + '/import?mode=restore', { multipart: { file } });
    expect(restore.ok(), await restore.text()).toBe(true);
    await disconnect(peer, fixture.projectId, false);

    await expect.poll(async () => (await currentDay()).id).toBe(original.id);
    expect((await currentDay()).strips.map((strip: { id: string }) => strip.id)).toEqual(
      original.strips.map((strip: { id: string }) => strip.id),
    );
    await expect(schedule(page).getByLabel('Schedule', { exact: true }).locator('option')).toHaveCount(1);
    const csv = fixture.preview.replace(/preview$/, 'csv?notes=true');
    await expect.poll(async () => (await page.request.get(csv)).text(), { timeout: 15_000 }).toContain('Keep the second unit note');
    await day(page, 'Stage').locator('.schedule-select').filter({ hasText: 'BACKLOT' }).click();
    await expect(page.getByLabel('Strip notes', { exact: true })).toHaveValue('Keep the second unit note');
    await page.screenshot({ path: info.outputPath('mixed-script-restore.png') });
  } finally { await ctx.close(); }
});

test('SC12: recovery actions fit the inspector and narrow Details returns focus', async ({ page }, info) => {
  await setup(page);
  await scheduleRoom(page);
  const row = day(page, 'Stage').locator('.schedule-select').filter({ hasText: 'TEST ROOM' });
  await row.click();
  const details = schedule(page).locator('.schedule-details');
  const segment = details.getByRole('button', { name: 'Additional shooting segment' });
  const rightOverflow = await segment.evaluate(node =>
    node.getBoundingClientRect().right - node.closest('.schedule-details')!.getBoundingClientRect().right,
  );
  await page.screenshot({ path: info.outputPath('details-desktop.png') });
  expect.soft(rightOverflow, 'pixels past the inspector boundary').toBeLessThanOrEqual(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await button(page, 'Stripboard').click();
  await row.press('Enter');
  await expect(details).toBeVisible();
  await expect(details.locator(':focus')).toHaveCount(1);
  await details.getByRole('button', { name: 'Back', exact: true }).press('Enter');
  await expect(row).toBeFocused();
  await page.screenshot({ path: info.outputPath('details-focus-return.png') });
});

test('SC9: share disclosure names project and time-estimate metadata exposed to the guest', async ({ page, browser }) => {
  const fixture = await setup(page);
  await scheduleRoom(page);
  await day(page, 'Stage').locator('.schedule-select').filter({ hasText: 'TEST ROOM' }).click();
  await button(page, 'Edit estimates').click();
  const estimates = page.getByRole('dialog');
  await estimates.getByLabel('Estimated minutes').fill('47');
  await estimates.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(async () => (await (await page.request.get(fixture.preview)).json()).days[0].strips[0].minutes).toBe(47);
  await button(page, 'Manage share links').click();
  const disclosure = await page.getByText(/^The live link shows/).innerText();
  await page.getByRole('button', { name: 'Create view-only link' }).click();
  const href = (await page.getByRole('link', { name: 'Open link', exact: true }).getAttribute('href'))!;
  const guest = await browser.newContext();
  try {
    const publicPage = await guest.newPage();
    const response = await guest.request.get('/api/public' + href);
    const { project, data } = await response.json();
    expect(project.name).toBe('Coverage');
    expect(data.days[0].strips[0].minutes).toBe(47);
    await publicPage.goto(href);
    await expect(publicPage.getByRole('heading', { name: 'Coverage', exact: true })).toBeVisible();
    await expect(publicPage.locator('.schedule-shared')).toContainText('47 min');
    expect.soft(disclosure).toMatch(/project name/i);
    expect.soft(disclosure).toMatch(/estimated minutes|time estimates|duration/i);
  } finally { await guest.close(); }
});

test('SC15: editor readiness on document and split open, and recovery after a share chunk fails', async ({ page }, info) => {
  const { projectId, docId } = await setup(page);
  const path = '/p/' + projectId + '/d/' + docId;
  const editor = page.locator('.pm-script:visible');
  const ready = page.locator('.pm-script[contenteditable="true"]:not([inert]):visible');
  const tick = () => performance.now();
  await page.addInitScript(() => {
    const samples: { time: number; editors: number; locked: number }[] = [];
    Object.defineProperty(window, '__qaEditorTiming', { value: samples });
    const observer = new MutationObserver(() => {
      const editors = [...document.querySelectorAll('.pm-script')].filter(node => node.getClientRects().length);
      const locked = editors.filter(node => node.hasAttribute('inert') || node.getAttribute('contenteditable') !== 'true').length;
      const last = samples.at(-1);
      if (last?.editors !== editors.length || last.locked !== locked) {
        samples.push({ time: Math.round(performance.now()), editors: editors.length, locked });
      }
    });
    observer.observe(document, { attributes: true, attributeFilter: ['inert', 'contenteditable', 'class'], childList: true, subtree: true });
  });

  let start = tick();
  await page.goto(path, { waitUntil: 'commit' });
  await expect(ready).toHaveCount(1);
  const documentOpen = Math.round(tick() - start);
  start = tick();
  await page.getByRole('button', { name: 'Split right', exact: true }).click();
  await expect(ready).toHaveCount(2);
  const splitOpen = Math.round(tick() - start);
  start = tick();
  await openSchedule(page);
  await expect(ready).toHaveCount(1);
  const scheduleOpen = Math.round(tick() - start);
  const editorTransitions = await page.evaluate(() =>
    (window as unknown as { __qaEditorTiming: unknown }).__qaEditorTiming,
  );
  console.log({ documentOpen, splitOpen, scheduleOpen, editorTransitions });

  const assets = resolve(process.env.WEB_DIST ?? 'apps/web/dist', 'assets');
  const chunks = readdirSync(assets).filter(name => /^ModalEntry-.*\.js$/.test(name) &&
    readFileSync(resolve(assets, name), 'utf8').includes('Create view-only link'));
  expect(chunks).toHaveLength(1);
  let release!: () => void;
  const held = new Promise<void>(done => { release = done; });
  let hits = 0;
  await page.route('**/assets/' + chunks[0], async route => {
    if (++hits === 1) {
      await held;
      await route.abort('failed');
    } else await route.continue();
  });
  const original = await editor.innerHTML();
  try {
    await button(page, 'Manage share links').click();
    await expect.poll(() => hits).toBe(1);
    await expect(editor).toHaveAttribute('inert');
    await expect(editor).toHaveAttribute('contenteditable', 'false');
    await page.keyboard.type('Share loading sentinel');
    await page.keyboard.press('Tab');
    await expect(editor).toHaveJSProperty('innerHTML', original);
  } finally { release(); }
  const retry = page.getByRole('button', { name: 'Retry', exact: true });
  await expect(retry).toBeVisible();
  await retry.click();
  await expect(page.getByRole('button', { name: 'Create view-only link' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(ready).toHaveCount(1);
  await expect(editor).toHaveJSProperty('innerHTML', original);
  await page.screenshot({ path: info.outputPath('share-retry-released.png') });
});
