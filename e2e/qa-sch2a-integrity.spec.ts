import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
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

async function command(page: Page, name: string) {
  await page.getByRole('button', { name: 'Command palette (Ctrl/Cmd+P)', exact: true }).click();
  const palette = modal(page, 'Command palette');
  await palette.getByRole('combobox').fill(name);
  await palette.getByRole('option').filter({ hasText: name }).first().click();
  await expect(palette).toHaveCount(0);
}

async function openSchedule(page: Page) {
  await command(page, 'Open Shooting Schedule');
  await expect(schedule(page).getByRole('heading', { name: 'Shooting Schedule', exact: true })).toBeVisible();
}

async function setup(page: Page, mixedScripts = false) {
  const { projectId, docId } = await shotProject(page);
  const otherScripts: string[] = [];
  if (mixedScripts) {
    for (const [name, heading] of [['Second Unit', 'BACKLOT'], ['Third Unit', 'RIVER']]) {
      const response = await page.request.post('/api/projects/' + projectId + '/import', { multipart: {
        file: {
          name: name + '.fountain', mimeType: 'text/plain',
          buffer: Buffer.from('EXT. ' + heading + ' - DAY\n\nAction.'),
        },
      } });
      await expect(response).toBeOK();
      otherScripts.push((await response.json()).document.id);
    }
    await page.reload();
  }
  await openSchedule(page);
  await button(page, 'New schedule').click();
  const form = modal(page, 'New schedule');
  await form.getByLabel('Schedule name').fill('October shoot');
  await form.getByRole('checkbox', { name: 'Coverage', exact: true }).last().check();
  if (mixedScripts) for (const name of ['Second Unit', 'Third Unit']) await form.getByRole('checkbox', { name, exact: true }).check();
  await form.getByRole('button', { name: 'Create schedule' }).click();
  for (const name of ['Stage', 'Street']) {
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
  return { projectId, docId, id, project, otherScripts, preview: project + '/schedule/' + id + '/preview' };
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

async function revealBoard(page: Page) {
  const toggle = button(page, 'Stripboard');
  if (await toggle.isVisible()) await toggle.click();
}

async function editDay(page: Page) {
  await revealBoard(page);
  await day(page, 'Stage').getByRole('button', { name: 'Edit day' }).click();
  return modal(page, 'Edit shoot day');
}

async function backup(page: Page, docId: string, expected: string) {
  const route = '/api/docs/' + docId + '/export/json';
  await expect.poll(async () => (await page.request.get(route)).text()).toContain(expected);
  return { name: 'saved.json', mimeType: 'application/json', buffer: await (await page.request.get(route)).body() };
}

test('SC3 SC10 SC14: restore, repeat merge, and alternate restore while a peer edits the shared day offline', async ({ page, browser }, info) => {
  const fixture = await setup(page, true);
  const { docId, otherScripts: [, third] } = fixture;
  for (const heading of ['TEST ROOM', 'BACKLOT', 'RIVER']) await scheduleRoom(page, heading);
  const original = async () => (await (await page.request.get(fixture.preview)).json()).days[0];
  await expect.poll(async () => (await original()).strips.length).toBe(3);
  const saved = await original();
  const scheduleOptions = schedule(page).getByLabel('Schedule', { exact: true }).locator('option');
  await expect(scheduleOptions).toHaveCount(1);
  const a = await backup(page, docId, 'TEST ROOM');
  const c = await backup(page, third, 'RIVER');
  const { ctx, peer } = await addPeer(page, browser, fixture);
  try {
    await day(peer, 'Stage').locator('.schedule-select').filter({ hasText: 'BACKLOT' }).click();
    await disconnect(peer, fixture.projectId, true);
    await peer.getByLabel('Strip notes', { exact: true }).fill('Offline B strip note');
    await revealBoard(peer);
    await day(peer, 'Stage').locator('header .schedule-select').click();
    await peer.getByLabel('Day notes', { exact: true }).fill('Offline mixed day note');
    await (await editDay(peer)).getByLabel('Unit').fill('Offline unit');
    await modal(peer, 'Edit shoot day').getByRole('button', { name: 'Save', exact: true }).click();

    for (const [id, file, mode] of [
      [docId, a, 'restore'], [docId, a, 'merge'], [docId, a, 'merge'],
      [third, c, 'restore'], [docId, a, 'restore'],
    ] as const) {
      const response = await page.request.post(`/api/docs/${id}/import?mode=${mode}`, { multipart: { file } });
      expect(response.ok(), await response.text()).toBe(true);
      expect((await original()).strips).toEqual(saved.strips);
      expect((await original()).id).toBe(saved.id);
    }

    await disconnect(peer, fixture.projectId, false);
    const csv = fixture.preview.replace(/preview$/, 'csv?notes=true');
    const summary = fixture.preview.replace(/preview$/, 'summary.csv?notes=true');
    await expect.poll(async () => (await page.request.get(csv)).text(), { timeout: 15000 }).toContain('Offline B strip note');
    await expect.poll(async () => (await page.request.get(summary)).text()).toContain('Offline mixed day note');
    await expect.poll(async () => (await original()).unit).toBe('Offline unit');
    await revealBoard(page);
    await expect(day(page, 'Stage')).toContainText('Offline unit');
    await page.screenshot({ path: info.outputPath('three-scripts-restored.png') });
    await expect(scheduleOptions).toHaveCount(1, { timeout: 1500 });
  } finally { await ctx.close(); }
});

test.describe('Toronto shoot viewed from Auckland', () => {
  test.use({ timezoneId: 'Pacific/Auckland' });
  test('SC6 SC13: offline fold is flagged in exports, round-trips through JSON and resolves in the editor', async ({ page, browser }, info) => {
    const fixture = await setup(page);
    await scheduleRoom(page);
    const { ctx, peer } = await addPeer(page, browser, fixture);
    try {
      await disconnect(peer, fixture.projectId, true);
      const peerForm = await editDay(peer);
      await peerForm.getByLabel('General call').fill('01:30');
      await peerForm.getByLabel('Unit').fill('Night unit');
      await peerForm.getByRole('button', { name: 'Save', exact: true }).click();
      const ownerForm = await editDay(page);
      await ownerForm.getByLabel('Shoot date').fill('2026-11-01');
      await ownerForm.getByRole('button', { name: 'Save', exact: true }).click();
      const preview = async () => (await (await page.request.get(fixture.preview)).json()).days[0];
      await expect.poll(async () => (await preview()).date).toBe('2026-11-01');
      await disconnect(peer, fixture.projectId, false);
      const warning = 'Choose the earlier or later occurrence of this local time.';
      for (const editor of [page, peer]) {
        await expect(day(editor, 'Stage')).toContainText(warning);
        await expect(day(editor, 'Stage')).toContainText('2026-11-01 · Night unit · America/Toronto');
      }
      await page.screenshot({ path: info.outputPath('toronto-fold-flag.png') });

      const pdfText = async () => {
        const pdf = info.outputPath('toronto.pdf');
        const response = await page.request.get(fixture.preview.replace(/preview$/, 'pdf'));
        await expect(response).toBeOK();
        writeFileSync(pdf, await response.body());
        return execFileSync('pdftotext', [pdf, '-'], { encoding: 'utf8' });
      };
      expect.soft(await pdfText(), 'PDF should disclose an unresolved call time').toContain(warning);
      const csv = await (await page.request.get(fixture.preview.replace(/preview$/, 'summary.csv'))).text();
      expect(csv).toContain('2026-11-01,Night unit,America/Toronto');
      expect.soft(csv, 'Day CSV should disclose an unresolved call time').toContain(warning);

      const file = await backup(page, fixture.docId, '"minute": 90');
      const target = await page.request.post('/api/projects', { data: { name: 'Fold round trip' } });
      await expect(target).toBeOK();
      const imported = await page.request.post(`/api/projects/${(await target.json()).project.id}/import`, { multipart: { file } });
      await expect(imported).toBeOK();
      const importedId = (await imported.json()).document.id;
      const roundTrip = await backup(page, importedId, '"minute": 90');
      const block = JSON.parse(roundTrip.buffer.toString()).document.meta.extensions.modules['schedule.entries'].value;
      expect(block.rows.map(([, , op]: [string, string, { v: unknown }]) => op.v)).toContainEqual({ minute: 90, dayOffset: 0, fold: null });

      await command(page, 'Open graph view');
      const stage = page.locator(`g[data-node-id="shoot-day:${(await preview()).id}"]`);
      await expect(stage).toBeVisible();
      await stage.focus();
      await page.keyboard.press('Space');
      const details = page.getByRole('complementary', { name: 'Node details' });
      await expect(details).toContainText('2026-11-01');
      await expect(details).toContainText('TEST ROOM');
      await page.screenshot({ path: info.outputPath('toronto-graph.png') });
      await details.getByRole('button', { name: 'Open', exact: true }).click();
      await expect(day(page, 'Stage')).toContainText(warning);

      await button(page, 'Manage share links').click();
      await page.getByRole('button', { name: 'Create view-only link' }).click();
      const link = await page.getByRole('link', { name: 'Open link' }).getAttribute('href');
      const shareCtx = await browser.newContext({ timezoneId: 'America/Los_Angeles' });
      try {
        const guest = await shareCtx.newPage();
        await guest.goto(new URL(link!, page.url()).href);
        const publicDay = guest.locator('.schedule-shared section').first();
        await expect(publicDay).toContainText('2026-11-01 · Night unit · America/Toronto');
        await expect(publicDay).toContainText('TEST ROOM');
        await expect.soft(publicDay).toContainText(warning, { timeout: 1000 });

        const fix = await editDay(peer);
        await fix.getByLabel('Repeated local time').selectOption('later');
        await fix.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(day(page, 'Stage')).not.toContainText(warning);
        await expect.poll(async () => (await preview()).generalCall).toEqual({ minute: 90, dayOffset: 0, fold: 'later' });
        await guest.reload();
        await expect(publicDay).toContainText('01:30');
        await expect(publicDay).toContainText('later');
        await guest.screenshot({ path: info.outputPath('toronto-resolved-share.png') });
        const resolvedPdf = await pdfText();
        expect(resolvedPdf).toMatch(/Stage.*2026-11-01.*America\/Toronto/);
        expect.soft(resolvedPdf, 'PDF should agree with share on the resolved call').toContain('01:30');
        const resolvedCsv = await (await page.request.get(fixture.preview.replace(/preview$/, 'summary.csv'))).text();
        expect.soft(resolvedCsv, 'Day CSV should include the resolved call').toContain('01:30');
        const confirmed = await editDay(peer);
        await expect(confirmed.getByLabel('General call')).toHaveValue('01:30');
        await expect(confirmed.getByLabel('Repeated local time')).toHaveValue('later');
      } finally { await shareCtx.close(); }
    } finally { await ctx.close(); }
  });
});

test('SC3: an open estimate form preserves another editor’s independently saved page estimate', async ({ page, browser }, info) => {
  const fixture = await setup(page);
  await scheduleRoom(page);
  const { ctx, peer } = await addPeer(page, browser, fixture);
  const estimates = async (editor: Page) => {
    await day(editor, 'Stage').locator('.schedule-select').filter({ hasText: 'TEST ROOM' }).click();
    await button(editor, 'Edit estimates').click();
    return modal(editor, 'Strip estimates');
  };
  try {
    const stale = await estimates(peer);
    const current = await estimates(page);
    await current.getByLabel('Allocated page eighths').fill('7');
    await current.getByRole('button', { name: 'Save', exact: true }).click();
    const strip = async () => (await (await page.request.get(fixture.preview)).json()).days[0].strips[0];
    await expect.poll(async () => (await strip()).eighths).toBe(7);
    await stale.getByLabel('Estimated minutes').fill('45');
    await stale.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(async () => (await strip()).minutes).toBe(45);
    await page.screenshot({ path: info.outputPath('estimate-overwrite.png') });
    expect(await strip()).toMatchObject({ eighths: 7, minutes: 45 });
  } finally { await ctx.close(); }
});

test('SC6 SC7 SC13: independently valid offline page allocations sync, flag and resolve', async ({ page, browser }, info) => {
  const fixture = await setup(page);
  await scheduleRoom(page);
  const warning = 'Allocations exceed scene pages';
  const allocate = async (editor: Page, strip: string, eighths: string) => {
    await revealBoard(editor);
    await day(editor, 'Stage').locator('.schedule-select').filter({ hasText: strip }).first().click();
    await button(editor, 'Edit estimates').click();
    const form = modal(editor, 'Strip estimates');
    await form.getByLabel('Allocated page eighths').fill(eighths);
    await form.getByRole('button', { name: 'Save', exact: true }).click();
  };
  await allocate(page, 'TEST ROOM', '0');
  await button(page, 'Additional shooting segment').click();
  const form = modal(page, 'Additional shooting segment');
  await form.getByLabel('Segment label').fill('Inserts');
  await form.getByLabel('Allocated page eighths').fill('0');
  await form.getByLabel('Destination').selectOption({ label: 'Stage · 2026-10-31' });
  await form.getByRole('button', { name: 'Save', exact: true }).click();
  const allocations = async () => (await (await page.request.get(fixture.preview)).json()).days[0].strips
    .map((strip: { eighths: number }) => strip.eighths);
  await expect.poll(allocations).toEqual([0, 0]);

  const { ctx, peer } = await addPeer(page, browser, fixture);
  try {
    await expect(day(peer, 'Stage')).toContainText('Inserts');
    await disconnect(peer, fixture.projectId, true);
    await allocate(peer, 'Inserts', '1');
    await allocate(page, 'TEST ROOM', '1');
    for (const editor of [page, peer]) {
      await revealBoard(editor);
      await expect(day(editor, 'Stage')).not.toContainText(warning);
    }
    await expect.poll(allocations).toEqual([1, 0]);
    await disconnect(peer, fixture.projectId, false);
    await expect.poll(allocations).toEqual([1, 1]);
    for (const editor of [page, peer]) await expect(day(editor, 'Stage')).toContainText(warning);
    await page.screenshot({ path: info.outputPath('merged-allocations.png') });

    const response = await page.request.get(fixture.preview.replace(/preview$/, 'pdf'));
    await expect(response).toBeOK();
    const pdf = info.outputPath('overallocated.pdf');
    writeFileSync(pdf, await response.body());
    const text = execFileSync('pdftotext', [pdf, '-'], { encoding: 'utf8' });
    expect(text).toContain('Inserts');
    expect.soft(text, 'PDF should disclose the allocation conflict').toContain(warning);

    await allocate(peer, 'Inserts', '0');
    await expect.poll(allocations).toEqual([1, 0]);
    await revealBoard(peer);
    for (const editor of [page, peer]) await expect(day(editor, 'Stage')).not.toContainText(warning);

    await page.setViewportSize({ width: 390, height: 844 });
    await button(page, 'Stripboard').click();
    const strip = schedule(page).locator('.schedule-day .schedule-select').filter({ hasText: 'Inserts' });
    await expect(strip).toBeVisible();
    await strip.focus();
    await page.keyboard.press('Enter');
    const details = schedule(page).locator('.schedule-details');
    await expect(details).toBeVisible();
    await expect(details.locator(':focus')).toHaveCount(1);
    await details.getByRole('button', { name: 'Back', exact: true }).press('Enter');
    await expect(strip).toBeFocused();
  } finally { await ctx.close(); }
});
