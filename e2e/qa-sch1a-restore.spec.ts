import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { unzipSync } from 'fflate';
import { shotProject } from './fixtures/shots';
import { newUserContext } from './helpers';

test.use({ serviceWorkers: 'block', actionTimeout: 10_000 });
const view = (page: Page) => page.locator('.schedule-view:visible').last();
const day = (page: Page) => view(page).locator('.schedule-day').first();
const rows = (page: Page) => day(page).locator('ol.schedule-list > li');

async function openSchedule(page: Page) {
  await page.keyboard.press('Control+p');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByRole('combobox').fill('Open Shooting Schedule');
  await expect(palette.getByRole('option').filter({ hasText: 'Open Shooting Schedule' })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(view(page).getByRole('heading', { name: 'Shooting Schedule', exact: true })).toBeVisible();
}

async function setup(page: Page, mixed = false) {
  const { projectId, docId } = await shotProject(page);
  if (mixed) {
    const response = await page.request.post('/api/projects/' + projectId + '/import', { multipart: {
      file: { name: 'Second script.fountain', mimeType: 'text/plain', buffer: Buffer.from('INT. PEER OFFICE - DAY\n\nMIA\nHello.') },
    } });
    await expect(response).toBeOK();
    await page.reload();
    await expect(page.locator('.pm-script:visible')).toContainText('TEST ROOM');
  }
  await openSchedule(page);
  await view(page).getByRole('button', { name: 'New schedule' }).click();
  const form = page.getByRole('dialog', { name: 'New schedule' });
  await form.getByLabel('Schedule name').fill('Continuity board');
  await form.getByRole('checkbox', { name: 'Coverage', exact: true }).last().check();
  if (mixed) await form.getByRole('checkbox', { name: 'Second script' }).check();
  await form.getByRole('button', { name: 'Create schedule' }).click();
  const id = await view(page).getByLabel('Schedule', { exact: true }).inputValue();
  return { projectId, docId, id, output: `/api/projects/${projectId}/schedule/${id}/` };
}

async function fillDay(page: Page, date: string, call: string) {
  await view(page).getByRole('button', { name: 'Add shoot day' }).click();
  const form = page.getByRole('dialog', { name: 'Add shoot day' });
  await form.getByLabel('Day label').fill('Main stage');
  await form.getByLabel('Unit').fill('First unit');
  await form.getByLabel('Shoot date').fill(date);
  await form.getByLabel('IANA timezone').fill('America/Toronto');
  await form.getByLabel('General call').fill(call);
  return form;
}

async function addScene(page: Page, name: string) {
  const toggle = view(page).getByRole('button', { name: 'Unscheduled', exact: true });
  if (await toggle.isVisible()) await toggle.click();
  await view(page).locator('.schedule-list > li').filter({ hasText: name }).getByRole('button', { name: /Schedule scene/ }).click();
  const form = page.getByRole('dialog', { name: 'Schedule scene' });
  await form.getByLabel('Destination').selectOption({ label: 'Main stage · First unit' });
  await form.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(rows(page).filter({ hasText: name })).toHaveCount(1);
}

async function holdSocket(page: Page, projectId: string, hold: boolean) {
  await page.evaluate(({ projectId, hold }) => {
    type Socket = { disconnect(): void; connect(): Promise<void>; held?: () => Promise<void> };
    const runtime = globalThis as unknown as { __inkConns: Map<string, { provider: { configuration: { websocketProvider: Socket } } }> };
    const socket = runtime.__inkConns.get('project:' + projectId)!.provider.configuration.websocketProvider;
    if (hold) {
      socket.held = socket.connect;
      socket.connect = async () => {};
      socket.disconnect();
    } else {
      socket.connect = socket.held ?? socket.connect;
      delete socket.held;
      void socket.connect();
    }
  }, { projectId, hold });
}

test('restoring A keeps the original mixed day and B note queued before undo', async ({ page, browser }, info) => {
  const { projectId, docId, id, output } = await setup(page, true);
  const form = await fillDay(page, '2026-11-01', '');
  await form.getByRole('button', { name: 'Save' }).click();
  await addScene(page, 'TEST ROOM');
  await expect.poll(async () => (await page.request.get(output + 'csv')).text()).toContain('TEST ROOM');
  const exported = await page.request.get(`/api/docs/${docId}/export/json`);
  await expect(exported).toBeOK();
  const file = { name: 'before.json', mimeType: 'application/json', buffer: await exported.body() };

  const email = 'qa-sch1a-' + crypto.randomUUID() + '@example.com';
  const { ctx, page: peer } = await newUserContext(browser, 'Peer editor', email);
  try {
    await expect(await page.request.post(`/api/projects/${projectId}/members`, { data: { email, role: 'editor' } })).toBeOK();
    await peer.goto(`/p/${projectId}/d/${docId}`);
    await expect(peer.locator('.pm-script:visible')).toContainText('TEST ROOM');
    await openSchedule(peer);
    await expect(rows(peer)).toContainText('TEST ROOM');
    await addScene(page, 'PEER OFFICE');
    await expect(rows(peer).filter({ hasText: 'PEER OFFICE' })).toHaveCount(1);
    await holdSocket(peer, projectId, true);
    await rows(peer).getByRole('button', { name: /PEER OFFICE/ }).first().click();
    await view(peer).getByLabel('Strip notes', { exact: true }).fill('Keep peer note after undo');
    await view(page).getByRole('button', { name: 'Undo schedule edit' }).click();
    await expect(rows(page).filter({ hasText: 'PEER OFFICE' })).toHaveCount(0);
    const restore = await page.request.post(`/api/docs/${docId}/import?mode=restore`, { multipart: { file } });
    expect(restore.ok(), await restore.text()).toBe(true);
    await holdSocket(peer, projectId, false);
    const current = async () => (await page.request.get(output + 'csv')).text();
    await expect.soft.poll(current, { timeout: 7000 }).toContain('TEST ROOM');
    await expect(view(page).getByRole('heading', { name: 'Recovery', exact: true })).toBeVisible({ timeout: 12000 });
    await view(page).locator('.schedule-list > li').filter({ hasText: /PEER OFFICE.*incomplete/i })
      .getByRole('button', { name: /PEER OFFICE/ }).first().click();
    await expect(view(page).getByLabel('Strip notes', { exact: true })).toHaveValue('Keep peer note after undo');
    await page.screenshot({ path: info.outputPath('restored-mixed-board.png') });
    const boards = view(page).getByLabel('Schedule', { exact: true });
    const copies = (await boards.locator('option').evaluateAll(options => options.map(option => (option as HTMLOptionElement).value)))
      .filter(value => value && value !== id);
    if (copies.length === 1) {
      const copyCsv = await page.request.get(`/api/projects/${projectId}/schedule/${copies[0]}/csv`);
      expect(await copyCsv.text()).toContain('TEST ROOM');
    }
    expect.soft(copies).toHaveLength(0);
  } finally { await ctx.close(); }
});

test('local day and ordered totals agree in a browser in a different timezone, CSV, PDF and share', async ({ browser }, info) => {
  const ctx = await browser.newContext({ timezoneId: 'Pacific/Auckland', serviceWorkers: 'block' });
  try {
    const page = await ctx.newPage();
    const { output } = await setup(page);
    const form = await fillDay(page, '2026-03-08', '02:30');
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(form.getByText(/clock change gap/)).toBeVisible();
    await form.getByLabel('Shoot date').fill('2026-11-01');
    await form.getByLabel('General call').fill('01:30');
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(form.getByText(/earlier or later occurrence/)).toBeVisible();
    await form.getByLabel('Repeated local time').selectOption('later');
    await form.getByRole('button', { name: 'Save' }).click();
    await addScene(page, 'STREET - NIGHT');
    await addScene(page, 'TEST ROOM');
    const label = '2026-11-01 · First unit · America/Toronto';
    await expect(day(page)).toContainText(label);
    await expect.poll(async () => (await page.request.get(output + 'csv')).text()).toContain('TEST ROOM');
    const csv = await (await page.request.get(output + 'csv')).text();
    expect(csv).toMatch(/2026-11-01,First unit,America\/Toronto/);
    expect(csv.indexOf('STREET - NIGHT')).toBeLessThan(csv.indexOf('TEST ROOM'));
    const preview = await (await page.request.get(output + 'preview')).json();
    expect(preview.days[0]).toMatchObject({ date: '2026-11-01', generalCall: { minute: 90, fold: 'later' }, totals: { scenes: 2 } });
    await expect(day(page)).toContainText(preview.days[0].summary);
    const summary = (await (await page.request.get(output + 'summary.csv')).text()).split('\r\n')[1].split(',');
    expect(summary.slice(6, 8)).toEqual(['2', String(preview.days[0].totals.eighths)]);
    const pdf = info.outputPath('dst-schedule.pdf');
    writeFileSync(pdf, await (await page.request.get(output + 'pdf')).body());
    const extracted = execFileSync('pdftotext', [pdf, '-'], { encoding: 'utf8' });
    expect(extracted).toContain(label);
    expect(extracted).toContain(preview.days[0].summary);
    expect(extracted.indexOf('STREET - NIGHT')).toBeLessThan(extracted.indexOf('TEST ROOM'));
    await page.screenshot({ path: info.outputPath('dst-board.png') });
    await view(page).getByRole('button', { name: 'Manage share links' }).click();
    await page.getByRole('button', { name: 'Create view-only link' }).click();
    const href = await page.getByRole('link', { name: 'Open link' }).getAttribute('href');
    const shared = await browser.newContext({ timezoneId: 'America/Los_Angeles' });
    try {
      const guest = await shared.newPage();
      await guest.goto(new URL(href!, page.url()).href);
      const publicDay = guest.locator('.schedule-shared section');
      await expect(publicDay).toContainText(label);
      await expect(publicDay).toContainText(preview.days[0].summary);
      await expect(publicDay.locator('li')).toHaveText([/STREET - NIGHT/, /TEST ROOM/]);
      await guest.screenshot({ path: info.outputPath('dst-share.png') });
      const response = await guest.request.get('/api/public' + new URL(href!, page.url()).pathname);
      await expect(response).toBeOK();
      expect(JSON.stringify(await response.json())).toContain('"fold":"later"');
      await expect(publicDay, 'The share dialog says general calls are visible').toContainText('01:30', { timeout: 1500 });
    } finally { await shared.close(); }
  } finally { await ctx.close(); }
});

test('browser backup, server ZIP and production package preserve an undone strip note', async ({ page, browser }, info) => {
  const { docId, projectId, output } = await setup(page);
  const form = await fillDay(page, '2026-11-01', '');
  await form.getByRole('button', { name: 'Save' }).click();
  await addScene(page, 'TEST ROOM');
  const note = 'Recovery note in every backup';
  // builder: Schedule undo now covers local Strip notes in gesture order, so a peer writes the note before the creator undoes strip creation.
  const email = 'qa-sch1a-note-' + crypto.randomUUID() + '@example.com';
  const { ctx, page: peer } = await newUserContext(browser, 'Note editor', email);
  try {
    await expect(await page.request.post(`/api/projects/${projectId}/members`, { data: { email, role: 'editor' } })).toBeOK();
    await peer.goto(`/p/${projectId}/d/${docId}`);
    await expect(peer.locator('.pm-script:visible')).toContainText('TEST ROOM');
    await openSchedule(peer);
    await rows(peer).getByRole('button', { name: /TEST ROOM/ }).first().click();
    await view(peer).getByLabel('Strip notes', { exact: true }).fill(note);
    await rows(page).getByRole('button', { name: /TEST ROOM/ }).first().click();
    await expect(view(page).getByLabel('Strip notes', { exact: true })).toHaveValue(note);
  } finally { await ctx.close(); }
  await view(page).getByRole('button', { name: 'Undo schedule edit' }).click();
  const recovery = view(page).locator('.schedule-list > li').filter({ hasText: /TEST ROOM.*incomplete/i });
  await expect(recovery).toHaveCount(1);

  await expect.poll(async () => (await page.request.get(`/api/docs/${docId}/export/json`)).text()).toContain(note);

  const backup = await page.request.post('/api/admin/backups', { data: {} });
  await expect(backup).toBeOK();
  const download = await page.request.get('/api/admin/backups/' + encodeURIComponent((await backup.json()).file));
  await expect(download).toBeOK();
  const zip = unzipSync(await download.body());
  const path = Object.keys(zip).find(key => key.endsWith(projectId + '/shooting-schedule.json'))!;
  expect(path).toBeTruthy();
  expect(Buffer.from(zip[path]).toString()).toContain(note);

  const packed = await page.request.get(`/api/docs/${docId}/export/production-package`);
  await expect(packed).toBeOK();
  const destination = await (await page.request.post('/api/projects', { data: { name: 'Package destination' } })).json();
  const importedPackage = await page.request.post(`/api/projects/${destination.project.id}/import`, { multipart: {
    file: { name: 'recovery.inkwell-production.zip', mimeType: 'application/zip', buffer: await packed.body() },
  } });
  expect(importedPackage.ok(), await importedPackage.text()).toBe(true);
  const imported = (await importedPackage.json()).document.id;
  const roundTrip = await page.request.get(`/api/docs/${imported}/export/json`);
  expect(await roundTrip.text()).toContain(note);

  const exported = await page.request.get(`/api/docs/${docId}/export/json`);
  const bad = await exported.json();
  bad.document.meta.extensions.modules['schedule.entries'].value.notes = 'invalid notes';
  const malformed = await page.request.post(`/api/docs/${docId}/import?mode=restore`, { multipart: {
    file: { name: 'malformed.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(bad)) },
  } });
  expect(malformed.status()).toBe(422);
  expect(await (await page.request.get(`/api/docs/${docId}/export/json`)).text()).toContain(note);

  await page.getByRole('tab', { name: 'Coverage', exact: true }).last().click();
  await expect(page.locator('.pm-script:visible')).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('beforeunload')));
  let backupLabel: string | undefined;
  await expect.poll(async () => {
    backupLabel = await page.evaluate(({ docId, note }) => new Promise<string | undefined>(resolve => {
      const request = indexedDB.open('inkwell-local-backups', 1);
      request.onupgradeneeded = () => request.transaction?.abort();
      request.onsuccess = () => {
        const db = request.result;
        const query = db.transaction('backups', 'readonly').objectStore('backups').getAll();
        query.onsuccess = () => {
          const snapshot = query.result.find(backup => backup.docId === docId && !backup.incomplete && JSON.stringify(backup.script).includes(note));
          resolve(snapshot && `${new Date(snapshot.savedAt).toLocaleString()} · ${snapshot.words} words`);
          db.close();
        };
        query.onerror = () => { db.close(); resolve(undefined); };
      };
      request.onerror = () => resolve(undefined);
    }), { docId, note });
    return backupLabel;
  }, { timeout: 25000 }).toBeTruthy();

  await page.getByRole('tab', { name: 'Continuity board', exact: true }).last().click();
  await recovery.getByRole('button', { name: /TEST ROOM/ }).first().click();
  await view(page).getByLabel('Strip notes', { exact: true }).fill('Later note');
  await expect.poll(async () => (await page.request.get(`/api/docs/${docId}/export/json`)).text()).toContain('Later note');
  await page.getByRole('tab', { name: 'Coverage', exact: true }).last().click();
  await page.keyboard.press('Control+p');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByRole('combobox').fill('Open local backups');
  await page.keyboard.press('Enter');
  await page.locator('.timeline-item').filter({ hasText: backupLabel! }).getByRole('button', { name: /Coverage/ }).click();
  const downloadSnapshot = page.waitForEvent('download');
  await page.getByRole('button', { name: 'JSON', exact: true }).click();
  expect(readFileSync(await (await downloadSnapshot).path(), 'utf8')).toContain(note);
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(page.getByText('Restored from local backup.')).toBeVisible({ timeout: 15000 });
  await page.screenshot({ path: info.outputPath('restored-local-backup.png') });
  await expect.poll(async () => (await page.request.get(`/api/docs/${docId}/export/json`)).text()).toContain(note);
  expect(await (await page.request.get(output + 'csv')).text()).not.toContain('TEST ROOM');
});
