import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import * as Y from 'yjs';
import WebSocket from 'ws';
import { HocuspocusProvider } from '@hocuspocus/provider';
import { addSheetRow, draftDigest, editCallSheet, projectCallSheets } from '@inkwell/shared/modules/call-sheets';
import { newUserContext } from './helpers';
import { shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block', actionTimeout: 10_000 });
const schedule = (page: Page) => page.locator('.schedule-view:visible').last();
const draft = (page: Page) => page.getByRole('region', { name: /^Call sheet draft/ }).last();
const release = (page: Page) => page.getByRole('region', { name: /^Call sheet release/ }).last();
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const button = (page: Page, name: string) => schedule(page).getByRole('button', { name, exact: true });
const showDay = (page: Page, title = 'Stage') => schedule(page).locator('.schedule-day').filter({ has: page.getByRole('heading', { name: title, exact: true }) });

async function command(page: Page, name: string) {
  await page.getByRole('button', { name: 'Command palette (Ctrl/Cmd+P)', exact: true }).click();
  const palette = dialog(page, 'Command palette');
  await palette.getByRole('combobox').fill(name);
  await palette.getByRole('option').filter({ hasText: name }).first().click();
  await expect(palette).toHaveCount(0);
}

async function fixture(page: Page) {
  const { projectId, docId } = await shotProject(page, 'INT. TEST ROOM - DAY\n\nCamera follows a private action.\n\nMIA\nHello.');
  await command(page, 'Open Shooting Schedule');
  await button(page, 'New schedule').click();
  const form = dialog(page, 'New schedule');
  await form.getByLabel('Schedule name').fill('Production schedule');
  await form.getByRole('checkbox', { name: 'Coverage', exact: true }).last().check();
  await form.getByRole('button', { name: 'Create schedule' }).click();
  await button(page, 'Add shoot day').click();
  const day = dialog(page, 'Add shoot day');
  await day.getByLabel('Day label').fill('Stage');
  await day.getByLabel('Shoot date').fill('2026-11-26');
  await day.getByLabel('General call').fill('06:30');
  await day.getByLabel('IANA timezone').fill('America/Toronto');
  await day.getByRole('button', { name: 'Save', exact: true }).press('Enter');
  if (await button(page, 'Unscheduled').isVisible()) await button(page, 'Unscheduled').click();
  await schedule(page).locator('.schedule-list > li').filter({ hasText: 'TEST ROOM' }).getByRole('button', { name: /Schedule scene/ }).click();
  const scene = dialog(page, 'Schedule scene');
  await scene.getByLabel('Destination').selectOption({ label: 'Stage · 2026-11-26' });
  await scene.getByRole('button', { name: 'Save', exact: true }).click();
  await showDay(page).getByRole('button', { name: 'Stage', exact: true }).press('Enter');
  await schedule(page).getByRole('button', { name: 'Create call sheet', exact: true }).press('Enter');
  await expect(draft(page).getByRole('heading', { name: 'Stage', exact: true })).toBeVisible();
  await expect(draft(page)).toContainText('No releases available');
  await expect(draft(page)).toContainText('Casting not assigned');
  const recipientCsv = draft(page).getByRole('link', { name: 'Recipient calls CSV', exact: true });
  const href = await recipientCsv.getAttribute('href');
  const sheet = href!.split('/').at(-3)!;
  return { projectId, docId, sheet, path: '/api/projects/' + projectId + '/callsheets', draftUrl: '/p/' + projectId + '/d/' + docId };
}

async function enter(page: Page, name: string, value: string) {
  const input = draft(page).getByLabel(name, { exact: true });
  await input.fill(value);
  await input.press('Tab');
}

async function crew(page: Page, name: string, call: string) {
  await draft(page).getByRole('button', { name: 'Add crew recipient' }).click();
  await enter(page, 'Recipient name', name);
  await enter(page, 'Department', 'Camera');
  await enter(page, 'Job', name + ' role');
  await enter(page, 'Recipient phone', name + '-PRIVATE-PHONE');
  await draft(page).getByLabel('Recipient instructions', { exact: true }).fill(name + '-ONLY-INSTRUCTIONS');
  if (call) {
    await draft(page).getByLabel('Call', { exact: true }).fill(call);
    await draft(page).getByRole('button', { name: 'Save Call', exact: true }).click();
  }
  await draft(page).getByRole('button', { name: 'Back to recipients' }).click();
}

async function publish(page: Page, number: number) {
  await draft(page).getByRole('button', { name: 'Publish…' }).click();
  const publish = dialog(page, 'Publish call sheet');
  await publish.getByLabel('Acknowledge remaining warnings').check();
  await publish.getByRole('button', { name: 'Publish release' }).click();
  await expect(release(page).getByText('Release ' + number, { exact: true })).toBeVisible();
}

async function link(page: Page, projection: string) {
  const links = dialog(page, 'Call sheet links');
  await links.getByLabel('Projection').selectOption({ label: projection });
  const firstUrl = links.getByLabel('Share URL').first();
  const previous = await firstUrl.count() ? await firstUrl.inputValue() : '';
  await links.getByRole('button', { name: 'Create link' }).click();
  // builder: The new grant is prepended asynchronously. Wait for its URL before reading it.
  await expect(firstUrl).toHaveValue(/^https?:\/\//);
  await expect(firstUrl).not.toHaveValue(previous);
  const url = await firstUrl.inputValue();
  return new URL(url).pathname;
}

async function openDraft(page: Page, name = 'Stage') {
  await command(page, 'Open Call Sheets');
  await page.locator('.cs-shell:visible').last().getByRole('button', { name, exact: true }).click();
  await expect(draft(page)).toBeVisible();
}

async function addMember(page: Page, browser: Browser, data: Awaited<ReturnType<typeof fixture>>, role: 'editor' | 'viewer') {
  const email = 'callsheets-' + crypto.randomUUID() + '@example.test';
  const member = await newUserContext(browser, 'Call sheet ' + role, email);
  expect(await page.request.post('/api/projects/' + data.projectId + '/members', { data: { email, role } })).toBeOK();
  await member.page.goto(data.draftUrl);
  await openDraft(member.page);
  return member;
}

async function socketOffline(page: Page, projectId: string, held: boolean) {
  await page.evaluate(({ projectId, held }) => {
    type Socket = { connect(): Promise<void>; disconnect(): void; beforeHold?: () => Promise<void> };
    const state = globalThis as unknown as { __inkConns: Map<string, { provider: { configuration: { websocketProvider: Socket } } }> };
    const socket = state.__inkConns.get('project:' + projectId)!.provider.configuration.websocketProvider;
    if (held) {
      socket.beforeHold = socket.connect;
      socket.connect = async () => {};
      socket.disconnect();
    } else if (socket.beforeHold) {
      socket.connect = socket.beforeHold;
      delete socket.beforeHold;
      void socket.connect();
    }
  }, { projectId, held });
}

test('CS1 CS3 CS4 CS5 CS6 CS7 CS8 CS9: draft, selective refresh, weather, PDF links, revision and invalidation', async ({ page, browser }, info) => {
  await fixture(page);
  await crew(page, 'Alice', '05:15');
  await crew(page, 'Bob', '');
  await enter(page, 'Manual weather', 'Clear at sunrise');
  await draft(page).getByRole('button', { name: 'Manual weather details…' }).click();
  const manual = dialog(page, 'Manual weather details');
  await manual.getByLabel('Low (°C)').fill('8');
  await manual.getByLabel('High (°C)').fill('14');
  await manual.getByLabel('Precipitation (%)').fill('10');
  await manual.getByRole('button', { name: 'Save manual weather' }).click();
  await draft(page).getByLabel('Private production notes').fill('MEMBER-ONLY-NOTES');
  await draft(page).getByLabel('Public notices').fill('Bring hearing protection');
  await draft(page).getByRole('button', { name: 'Fetch forecast…' }).click();
  const forecast = dialog(page, 'Fetch forecast');
  await forecast.getByLabel('Latitude').fill('43.65');
  await forecast.getByLabel('Longitude').fill('-79.38');
  await forecast.getByRole('button', { name: 'Fetch forecast', exact: true }).click();
  await expect(forecast).toContainText('Weather provider is unavailable');
  await forecast.getByRole('button', { name: 'Close', exact: true }).click();
  await command(page, 'Open Shooting Schedule');
  await showDay(page).getByRole('button', { name: 'Edit day' }).click();
  const edit = dialog(page, 'Edit shoot day');
  await edit.getByLabel('Day label').fill('Stage revised');
  await edit.getByLabel('General call').fill('07:00');
  await edit.getByRole('button', { name: 'Save', exact: true }).click();
  await openDraft(page);
  await expect(draft(page)).toContainText('Stale day source');
  await draft(page).getByRole('button', { name: 'Refresh from day…' }).click();
  const refresh = dialog(page, 'Refresh from day');
  await expect(refresh).toContainText('Stage revised');
  await refresh.getByRole('button', { name: 'Apply selected changes' }).click();
  await expect(draft(page)).toContainText('Day source current');
  await expect(draft(page)).toContainText('05:15');
  await expect(draft(page)).toContainText('06:30');
  await publish(page, 1);
  await release(page).getByLabel('Preview projection').selectOption({ label: 'Alice · Alice role' });
  await expect(release(page)).toContainText('Alice-ONLY-INSTRUCTIONS');
  await expect(release(page)).not.toContainText('Bob-ONLY-INSTRUCTIONS');
  await release(page).getByRole('button', { name: 'Manage links…' }).click();
  const general = await link(page, 'General');
  const alice = await link(page, 'Alice · Alice role');
  const bob = await link(page, 'Bob · Bob role');
  const guest = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const publicPage = await guest.newPage();
    for (const [index, url] of [general, alice, bob].entries()) {
      await publicPage.goto(url);
      await expect(publicPage.getByRole('heading', { name: 'Stage', exact: true })).toBeVisible();
      await expect(publicPage.locator('main')).toContainText('Clear at sunrise');
      await expect(publicPage.locator('main')).not.toContainText(/PRIVATE-PHONE|MEMBER-ONLY-NOTES/);
      await expect(publicPage.getByLabel('Preview projection')).toHaveCount(0);
      const pdfUrl = (await publicPage.getByRole('link', { name: 'Download PDF' }).getAttribute('href'))!;
      const pdf = await guest.request.get(pdfUrl);
      expect(pdf.ok()).toBe(true);
      const file = info.outputPath('projection-' + index + '.pdf');
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, await pdf.body());
      const text = execFileSync('pdftotext', [file, '-'], { encoding: 'utf8' });
      expect(text).toContain('Release 1');
      expect(text).toContain('America/Toronto');
      expect(text).toContain('Bring hearing protection');
      expect(text).toContain('Low 8 °C');
      expect(text).toContain('Precipitation 10%');
      expect(text).not.toMatch(/PRIVATE-PHONE|MEMBER-ONLY-NOTES/);
      expect(text.includes('Alice-ONLY-INSTRUCTIONS')).toBe(index === 1);
      expect(text.includes('Bob-ONLY-INSTRUCTIONS')).toBe(index === 2);
      expect((await guest.request.get(pdfUrl + '?recipientId=someone-else')).status()).toBe(400);
      if (index === 2) for (const colorScheme of ['light', 'dark'] as const) {
        await publicPage.emulateMedia({ colorScheme });
        await publicPage.reload();
        await expect(publicPage.getByRole('heading', { name: 'Stage', exact: true })).toBeVisible();
        expect((await new AxeBuilder({ page: publicPage }).analyze()).violations).toEqual([]);
      }
    }
    const links = dialog(page, 'Call sheet links');
    await links.getByRole('button', { name: 'Revoke Alice link' }).click();
    await publicPage.goto(alice);
    await expect(publicPage.getByText('This call sheet link is unavailable.')).toBeVisible();
    await links.getByRole('button', { name: 'Close', exact: true }).click();
    await release(page).getByRole('button', { name: 'Open draft' }).click();
    await draft(page).getByLabel('Public notices').fill('Second release notice');
    await publish(page, 2);
    await publicPage.goto(bob);
    await expect(publicPage.locator('main')).toContainText('Bring hearing protection');
    await expect(publicPage.locator('main')).not.toContainText('Second release notice');
    await command(page, 'Open Shooting Schedule');
    await showDay(page, 'Stage revised').getByRole('button', { name: 'Stage revised' }).click();
    await schedule(page).getByRole('button', { name: 'Remove day' }).click();
    await expect.poll(async () => (await guest.request.get('/api/public/callsheets/' + bob.split('/').at(-1) + '/view')).status()).toBe(404);
  } finally { await guest.close(); }
});

test('CS2 CS4 CS8 CS9 CS10 CS12: two editors reconnect after offline edits, split instructions and review mobile', async ({ page, browser }) => {
  const data = await fixture(page);
  await crew(page, 'Alice', '05:15');
  const other = await addMember(page, browser, data, 'editor');
  try {
    await expect(other.page.getByRole('button', { name: 'Alice · Alice role' })).toBeVisible();
    let sendForecast = () => {};
    const response = new Promise<void>(resolve => { sendForecast = resolve; });
    // builder: A preview carries the adapter revision. The live-key checks should be the reason Use is disabled.
    const configuration = await page.request.get(data.path + '/weather/configuration');
    await expect(configuration).toBeOK();
    const { configRevision } = await configuration.json();
    await page.route('**/callsheets/weather', async route => {
      await response;
      await route.fulfill({ json: { message: '', configRevision, snapshot: {
        source: 'provider', provider: 'Test forecast', observedAt: null, fetchedAt: '2026-11-26T12:00:00.000Z',
        forecastDate: '2026-11-26', timezone: 'America/Toronto', summary: 'Late provider forecast',
        lowC: null, highC: null, precipProbability: null, windKph: null, attribution: 'Test forecast', stale: false,
      } } });
    });
    try {
      await draft(page).getByRole('button', { name: 'Fetch forecast…' }).click();
      const forecast = dialog(page, 'Fetch forecast');
      await forecast.getByLabel('Latitude').fill('43.65');
      await forecast.getByLabel('Longitude').fill('-79.38');
      await Promise.all([
        page.waitForRequest('**/callsheets/weather'),
        forecast.getByRole('button', { name: 'Fetch forecast', exact: true }).click(),
      ]);
      await enter(other.page, 'Manual weather', 'Manual weather from peer');
      await expect(forecast).toContainText('The saved weather or shoot location changed.');
      sendForecast();
      await expect(forecast).toContainText('Late provider forecast');
      await expect(forecast.getByRole('button', { name: 'Use forecast' })).toBeDisabled();
      await forecast.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(draft(page).getByLabel('Manual weather', { exact: true })).toHaveValue('Manual weather from peer');
    } finally {
      sendForecast();
      await page.unrouteAll({ behavior: 'ignoreErrors' });
    }
    const old = await page.evaluate(async ({ projectId, sheet }) => {
      const runtime = globalThis as unknown as { __inkConns: Map<string, { ydoc: import('yjs').Doc }> };
      const raw = runtime.__inkConns.get('project:' + projectId)!.ydoc.getMap('csSheets');
      return { source: Array.from(raw.entries()).find(([key]) => key.startsWith('["' + sheet + '","source",'))?.[1] };
    }, { projectId: data.projectId, sheet: data.sheet });
    const dayHash = (old.source as { v: { sourceHash: string } }).v.sourceHash;
    await socketOffline(page, data.projectId, true);
    await expect(draft(page)).toContainText('Offline');
    await enter(page, 'Title', 'Offline draft title');
    await other.page.getByRole('button', { name: 'Alice · Alice role' }).click();
    await enter(other.page, 'Job', 'Peer job');
    await expect(draft(page).getByRole('button', { name: 'Publish…' })).toBeDisabled();
    const url = data.path + '/' + data.sheet + '/publish';
    await socketOffline(page, data.projectId, false);
    await expect(draft(page).getByRole('button', { name: 'Alice · Peer job' })).toBeVisible();
    await expect(draft(other.page).getByRole('heading', { name: 'Offline draft title' })).toBeVisible();
    expect((await page.request.post(url, { data: { key: crypto.randomUUID(), draftHash: '0'.repeat(64), dayHash, acknowledge: true } })).status()).toBe(409);
    await publish(page, 1);
    await release(page).getByRole('button', { name: 'Open draft' }).click();
    await page.getByRole('button', { name: 'Split right', exact: true }).click();
    const panes = page.getByRole('region', { name: /^Call sheet draft/ });
    await expect(panes).toHaveCount(2);
    for (const pane of await panes.all()) await pane.getByRole('button', { name: 'Alice · Peer job' }).click();
    const left = panes.first().getByLabel(/^Recipient instructions/);
    const right = panes.last().getByLabel(/^Recipient instructions/);
    await left.fill('Shared split instructions');
    await expect(right).toHaveValue('Shared split instructions');
    await left.press('Control+z');
    await expect(right).toHaveValue('Alice-ONLY-INSTRUCTIONS');
    await page.setViewportSize({ width: 390, height: 844 });
    const active = panes.last();
    await active.getByRole('button', { name: 'Preview', exact: true }).click();
    await active.getByLabel(/^Preview projection/).selectOption({ label: 'Alice · Peer job' });
    await expect(active.getByRole('region', { name: 'Call sheet content' })).toContainText('Alice-ONLY-INSTRUCTIONS');
    const violations = (await new AxeBuilder({ page }).include('.cs-shell').analyze()).violations;
    expect(violations).toEqual([]);
  } finally { await other.ctx.close(); }
});

test('CS5 CS11 CS12: viewer sync and HTTP cannot publish or mutate, long member PDF paginates', async ({ page, browser }, info) => {
  const data = await fixture(page);
  const other = await addMember(page, browser, data, 'viewer');
  const session = async (target: Page) => (await target.context().cookies()).find(cookie => cookie.name === 'inkwell_session')?.value;
  const connect = (token: string, doc: Y.Doc) => new HocuspocusProvider({
    url: `ws://localhost:${process.env.E2E_PORT}/collab`, name: 'project:' + data.projectId,
    document: doc, token: token + ':0', WebSocketPolyfill: WebSocket,
  });
  const viewerDoc = new Y.Doc(), editorDoc = new Y.Doc();
  let reader: HocuspocusProvider | undefined, editor: HocuspocusProvider | undefined;
  try {
    expect(await draft(other.page).getByRole('button', { name: 'Publish…' }).count()).toBe(0);
    expect((await other.page.request.post(data.path + '/' + data.sheet + '/publish', { data: {} })).status()).toBe(403);
    const cookies = await Promise.all([session(other.page), session(page)]);
    expect(cookies.every(Boolean)).toBe(true);
    reader = connect(cookies[0]!, viewerDoc);
    editor = connect(cookies[1]!, editorDoc);
    await expect.poll(() => reader!.isSynced && editor!.isSynced).toBe(true);
    editCallSheet(viewerDoc, { writer: 'viewer', clock: 0 }, [['csSheets', data.sheet, 'title', 'Forbidden change']]);
    const writer = { writer: 'roster fixture', clock: 0 };
    editorDoc.transact(() => {
      for (let i = 1; i <= 50; i++) addSheetRow(editorDoc, writer, data.sheet, 'csRecipients', {
        displayName: 'Crew roster row ' + i, job: 'Lighting', phone: 'Roster member ' + i + ' private phone',
      });
    });
    await expect.poll(() => editor!.hasUnsyncedChanges).toBe(false);
    const sheet = projectCallSheets(editorDoc).sheets[0];
    expect(sheet.title).toBe('Stage');
    expect(await draftDigest(sheet)).toMatch(/^[a-f0-9]{64}$/);
    const path = data.path + '/' + data.sheet + '/export/pdf';
    const response = await other.page.request.get(path);
    expect(response.ok()).toBe(true);
    const file = info.outputPath('long-roster.pdf');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, await response.body());
    const metadata = execFileSync('pdfinfo', [file], { encoding: 'utf8' });
    const pages = Number(metadata.match(/^Pages:\s+(\d+)/m)?.[1]);
    expect(pages).toBeGreaterThan(1);
    const text = execFileSync('pdftotext', [file, '-'], { encoding: 'utf8' });
    expect(text).toContain('Crew roster row 50');
    expect(text).toContain('Page ' + pages + ' of ' + pages);
    expect(text).not.toContain('Forbidden change');
    expect(text.match(/Recipient roster/g)?.length).toBeGreaterThan(1);
  } finally { reader?.destroy(); editor?.destroy(); viewerDoc.destroy(); editorDoc.destroy(); await other.ctx.close(); }
});

test('CS8: forecast acceptance checks coordinates and the current adapter revision', async ({ page }) => {
  const data = await fixture(page);
  const config = await page.request.get(data.path + '/weather/configuration');
  await expect(config).toBeOK();
  const { configRevision } = await config.json();
  await page.route('**/callsheets/weather', route => route.fulfill({ json: {
    configRevision, message: '', snapshot: {
      source: 'provider', provider: 'Fixture', observedAt: null, fetchedAt: '2026-11-26T12:00:00.000Z',
      forecastDate: '2026-11-26', timezone: 'America/Toronto', summary: 'Weather for the request',
      lowC: null, highC: null, precipProbability: null, windKph: null, attribution: 'Fixture', stale: false,
    },
  } }));
  await draft(page).getByRole('button', { name: 'Fetch forecast…' }).click();
  const modal = dialog(page, 'Fetch forecast');
  await modal.getByLabel('Latitude').fill('43.65');
  await modal.getByLabel('Longitude').fill('-79.38');
  const fetch = modal.getByRole('button', { name: 'Fetch forecast', exact: true });
  const accept = modal.getByRole('button', { name: 'Use forecast' });
  await fetch.click();
  await expect(accept).toBeEnabled();
  await modal.getByLabel('Longitude').fill('-80');
  await expect(accept).toBeDisabled();
  await fetch.click();
  await expect(accept).toBeEnabled();
  await page.route('**/callsheets/weather/configuration', route => route.fulfill({ json: { configRevision: 'new-provider' } }));
  await accept.click();
  await expect(modal.getByRole('status')).toContainText('The weather provider configuration changed.');
  await expect(accept).toHaveCount(0);
  await expect(draft(page)).not.toContainText('Weather for the request');
});
