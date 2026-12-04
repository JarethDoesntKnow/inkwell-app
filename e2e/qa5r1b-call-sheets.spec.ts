import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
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
  const urls = links.getByLabel('Share URL');
  const previousCount = await urls.count();
  await links.getByRole('button', { name: 'Create link' }).click();
  await expect(urls).toHaveCount(previousCount + 1);
  const url = await urls.first().inputValue();
  return new URL(url).pathname;
}

async function openDraft(page: Page, name = 'Stage') {
  await command(page, 'Open Call Sheets');
  await page.locator('.cs-shell:visible').last().getByRole('button', { name, exact: true }).click();
  await expect(draft(page)).toBeVisible();
}

async function addMember(page: Page, browser: Browser, data: Awaited<ReturnType<typeof fixture>>, role: 'editor' | 'commenter' | 'viewer') {
  const email = 'qa5r1b-' + crypto.randomUUID() + '@example.test';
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

test('CS4 CS5 CS6 CS16: role matrix and anonymous release lifecycle', async ({ page, browser }, info) => {
  test.setTimeout(100_000);
  const data = await fixture(page);
  await crew(page, 'Alba', '05:10');
  await crew(page, 'Bea', '05:45');
  await draft(page).getByLabel('Private production notes').fill('qa5r1b-private');
  await draft(page).getByLabel('Public notices').fill('qa5r1b-first-release');
  await publish(page, 1);
  const pdfHref = (await release(page).getByRole('link', { name: 'Download preview PDF' }).getAttribute('href'))!;
  const firstRelease = pdfHref.replace(/\/general\.pdf$/, '');
  const { sheet } = await (await page.request.get(firstRelease + '/snapshot')).json();
  const alba = sheet.recipients.find((row: { displayName: string }) => row.displayName === 'Alba').id;
  await release(page).getByLabel('Preview projection').selectOption({ label: 'Alba · Alba role' });
  await expect(release(page)).toContainText('Alba-ONLY-INSTRUCTIONS');
  await release(page).getByRole('button', { name: 'Manage links…' }).click();
  const general = await link(page, 'General');
  const personal = await link(page, 'Alba · Alba role');
  expect(personal).not.toBe(general);
  const links = dialog(page, 'Call sheet links');
  await expect(links).toContainText("Anyone with this link can read this recipient's sheet.");
  await expect(links).toContainText("the recipient's instructions");
  const grants = await (await page.request.get(firstRelease + '/grants')).json();
  const generalId = grants.grants.find((grant: { recipientId: string | null }) => grant.recipientId === null).id;
  await links.getByRole('button', { name: 'Close', exact: true }).click();

  const editor = await addMember(page, browser, data, 'editor');
  const guest = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const publicPage = await guest.newPage();
  const publicApi = (url: string) => '/api/public/callsheets/' + url.split('/').at(-1);
  try {
    for (const role of ['viewer', 'commenter'] as const) {
      const peer = await addMember(page, browser, data, role);
      try {
        await expect(draft(peer.page).getByRole('button', { name: 'Publish…' })).toHaveCount(0);
        await draft(peer.page).getByRole('button', { name: 'Release 1', exact: true }).click();
        await expect(release(peer.page).getByText('Release 1', { exact: true })).toBeVisible();
        await expect(release(peer.page).getByRole('button', { name: 'Manage links…' })).toHaveCount(0);
        expect((await peer.page.request.post(data.path + '/' + data.sheet + '/publish', { data: {} })).status()).toBe(403);
        expect((await peer.page.request.post(firstRelease + '/grants', { data: { recipientId: alba } })).status()).toBe(403);
        expect((await peer.page.request.delete(data.path + '/grants/' + generalId)).status()).toBe(403);
      } finally { await peer.ctx.close(); }
    }

    for (const url of [general, personal]) {
      const isPersonal = url === personal;
      const forbidden = /qa5r1b-private|PRIVATE-PHONE|Bea-ONLY-INSTRUCTIONS|Bea role|05:45/;
      const html = await publicPage.goto(url);
      expect(html?.status()).toBe(200);
      expect(await html!.text()).not.toMatch(forbidden);
      if (isPersonal) {
        expect.soft(await html!.allHeaders(), 'Public HTML response privacy headers').toMatchObject({
          'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex, nofollow',
        });
      }
      await expect(publicPage.locator('main')).toContainText('qa5r1b-first-release');
      await expect(publicPage.locator('main')).not.toContainText(forbidden);
      await expect(publicPage.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex, nofollow');
      await expect(publicPage.locator('meta[name="referrer"]')).toHaveAttribute('content', 'no-referrer');
      if (isPersonal) {
        await expect(publicPage.locator('main')).toContainText('Alba-ONLY-INSTRUCTIONS');
        await publicPage.screenshot({ path: '/tmp/qa5r1b-personal.png', fullPage: true });
      } else {
        await expect(publicPage.locator('main')).not.toContainText('Alba-ONLY-INSTRUCTIONS');
      }
      const view = await guest.request.get(publicApi(url) + '/view');
      const pdf = await guest.request.get(publicApi(url) + '/pdf');
      for (const response of [view, pdf]) {
        expect(response).toBeOK();
        expect(response.headers()).toMatchObject({
          'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex, nofollow',
        });
        expect(JSON.stringify(response.headers())).not.toMatch(forbidden);
      }
      const raw = await view.text();
      expect(raw).not.toMatch(forbidden);
      expect(raw.includes('Alba-ONLY-INSTRUCTIONS')).toBe(isPersonal);
      const pdfPath = info.outputPath(isPersonal ? 'personal.pdf' : 'general.pdf');
      mkdirSync(dirname(pdfPath), { recursive: true });
      writeFileSync(pdfPath, await pdf.body());
      const content = execFileSync('pdftotext', [pdfPath, '-'], { encoding: 'utf8' });
      const metadata = execFileSync('pdfinfo', ['-meta', pdfPath], { encoding: 'utf8' }) +
        execFileSync('pdfinfo', [pdfPath], { encoding: 'utf8' });
      expect(content).toContain('qa5r1b-first-release');
      expect(content).toContain('Release 1');
      expect(content).not.toMatch(forbidden);
      expect(metadata).not.toMatch(forbidden);
      expect(content.includes('Alba-ONLY-INSTRUCTIONS')).toBe(isPersonal);
    }

    const csv = data.path + '/' + data.sheet + '/export/recipients.csv';
    for (const options of ['?personal=false&personal=true', '?personal=1', '?extra=true']) {
      expect((await page.request.get(csv + options)).status()).toBe(400);
    }
    expect((await page.request.get(firstRelease + '/general.pdf?personal=true')).status()).toBe(400);

    await draft(editor.page).getByLabel('Public notices').fill('qa5r1b-second-release');
    await publish(editor.page, 2);
    for (const url of [general, personal]) {
      const view = await guest.request.get(publicApi(url) + '/view');
      expect(await view.json()).toMatchObject({ data: { revision: 1, notices: 'qa5r1b-first-release' } });
    }
    const secondPdf = (await release(editor.page).getByRole('link', { name: 'Download preview PDF' }).getAttribute('href'))!;
    const secondRelease = secondPdf.replace(/\/general\.pdf$/, '');
    const expiring = await editor.page.request.post(secondRelease + '/grants', { data: { recipientId: alba, expiresAt: Date.now() + 3000 } });
    expect(expiring).toBeOK();
    const { grant } = await expiring.json();
    expect(await guest.request.get(publicApi(grant.url) + '/view')).toBeOK();
    const deny = async (url: string) => {
      for (const format of ['view', 'pdf']) {
        const response = await guest.request.get(publicApi(url) + '/' + format);
        expect(response.status()).toBe(404);
        expect(await response.json()).toEqual({ error: 'This call sheet link is unavailable.' });
      }
    };
    await expect.poll(async () => (await guest.request.get(publicApi(grant.url) + '/view')).status()).toBe(404);
    await deny(grant.url);
    expect(await editor.page.request.delete(data.path + '/grants/' + generalId)).toBeOK();
    await deny(general);
    const archiveResponse = await page.request.get(data.path + '/archive');
    expect(archiveResponse).toBeOK();
    const archive = await archiveResponse.text();
    expect(archive).not.toMatch(/tokenHash|requestKey|CALL_SHEET_WEATHER_SECRET/);
    expect(archive).not.toContain(personal.split('/').at(-1)!);
    const duplicate = await page.request.post('/api/projects/' + data.projectId + '/duplicate');
    expect(duplicate).toBeOK();
    const { project: copy } = await duplicate.json();
    const copiedPath = '/api/projects/' + copy.id + '/callsheets';
    const copiedArchive = await page.request.get(copiedPath + '/archive');
    expect(copiedArchive).toBeOK();
    const { releases: history } = await copiedArchive.json();
    expect(history).toMatchObject([{ revision: 1, copied: 1 }, { revision: 2, copied: 1 }]);
    for (const entry of history) {
      const copiedGrants = await page.request.get(copiedPath + '/releases/' + entry.id + '/grants');
      expect(await copiedGrants.json()).toEqual({ grants: [] });
    }
    expect(await page.request.delete('/api/projects/' + data.projectId)).toBeOK();
    await deny(personal);
  } finally { await guest.close(); await editor.ctx.close(); }
});

test('CS8: a pending forecast must follow a peer’s shoot date change', async ({ page, browser }) => {
  const data = await fixture(page);
  const peer = await addMember(page, browser, data, 'editor');
  let sendForecast!: () => void;
  const response = new Promise<void>(resolve => { sendForecast = resolve; });
  // builder: A preview carries the adapter revision. The live-key checks should be the reason Use is disabled.
  const configuration = await page.request.get(data.path + '/weather/configuration');
  await expect(configuration).toBeOK();
  const { configRevision } = await configuration.json();
  await page.route('**/callsheets/weather', async route => {
    await response;
    await route.fulfill({ json: { message: '', configRevision, snapshot: {
      source: 'provider', provider: 'Test forecast', observedAt: null, fetchedAt: '2026-11-26T12:00:00.000Z',
      forecastDate: '2026-11-26', timezone: 'America/Toronto', summary: 'Forecast for the original shoot date',
      lowC: null, highC: null, precipProbability: null, windKph: null, attribution: 'Test forecast', stale: false,
    } } });
  });
  try {
    await draft(page).getByRole('button', { name: 'Fetch forecast…' }).click();
    const forecast = dialog(page, 'Fetch forecast');
    await forecast.getByLabel('Latitude').fill('43.65');
    await forecast.getByLabel('Longitude').fill('-79.38');
    const requested = page.waitForRequest('**/callsheets/weather');
    await forecast.getByRole('button', { name: 'Fetch forecast', exact: true }).click();
    expect((await requested).postDataJSON()).toMatchObject({ date: '2026-11-26' });

    await command(peer.page, 'Open Shooting Schedule');
    await showDay(peer.page).getByRole('button', { name: 'Edit day' }).click();
    const edit = dialog(peer.page, 'Edit shoot day');
    await edit.getByLabel('Shoot date').fill('2026-11-27');
    await edit.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Draft · Stale day source', { exact: true })).toBeVisible();
    sendForecast();
    await expect(forecast).toContainText('Forecast for the original shoot date');
    await page.screenshot({ path: '/tmp/qa5r1b-stale-forecast.png' });
    await expect(forecast.getByRole('button', { name: 'Use forecast' })).toBeDisabled({ timeout: 1_000 });
  } finally {
    sendForecast();
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await peer.ctx.close();
  }
});

test('CS4: an offline recipient edit survives a peer moving a scene and refreshing', async ({ page, browser }) => {
  const data = await fixture(page);
  await crew(page, 'Alba', '05:10');
  const peer = await addMember(page, browser, data, 'editor');
  try {
    await socketOffline(page, data.projectId, true);
    await expect(draft(page)).toContainText('Offline');
    await draft(page).getByRole('button', { name: 'Fetch forecast…' }).click();
    await expect(draft(page).getByRole('alert')).toContainText('The forecast is unavailable offline');
    await draft(page).getByRole('button', { name: 'Alba · Alba role' }).click();
    await draft(page).getByLabel('Recipient instructions').fill('qa5r1b-offline-gate');
    await draft(page).getByRole('button', { name: 'Back to recipients' }).click();
    await expect(draft(page).getByRole('button', { name: 'Publish…' })).toBeDisabled();
    await command(peer.page, 'Open Shooting Schedule');
    const strip = showDay(peer.page).locator('.schedule-list > li').filter({ hasText: 'TEST ROOM' });
    await strip.getByRole('button', { name: 'Return to unscheduled' }).click();
    await openDraft(peer.page);
    await expect(draft(peer.page)).toContainText('Stale day source');
    await draft(peer.page).getByRole('button', { name: 'Refresh from day…' }).click();
    await dialog(peer.page, 'Refresh from day').getByRole('button', { name: 'Apply selected changes' }).click();
    await expect(draft(peer.page)).toContainText('0 active scenes');
    await socketOffline(page, data.projectId, false);
    await expect(draft(page)).toContainText('0 active scenes');
    await draft(peer.page).getByRole('button', { name: 'Alba · Alba role' }).click();
    await expect(draft(peer.page).getByLabel('Recipient instructions')).toHaveValue('qa5r1b-offline-gate');
    await publish(peer.page, 1);
    await release(peer.page).getByLabel('Preview projection').selectOption({ label: 'Alba · Alba role' });
    await expect(release(peer.page)).toContainText('qa5r1b-offline-gate');
    await expect(release(peer.page)).toContainText('05:10');
    await expect(release(peer.page)).not.toContainText('TEST ROOM');
  } finally { await peer.ctx.close(); }
});

test('CS7 CS8: a cached forecast accepted by a peer and a set address edit invalidate pending previews', async ({ page, browser }) => {
  const data = await fixture(page);
  await draft(page).getByRole('button', { name: 'Add location' }).click();
  await draft(page).getByRole('combobox', { name: 'Kind', exact: true }).selectOption('set');
  await enter(page, 'Address 1', '4 Stage Road');
  const peer = await addMember(page, browser, data, 'editor');

  const weatherResponse = (summary: string, stale: boolean) => ({ message: '', configRevision, snapshot: {
    source: 'provider', provider: 'Test forecast', observedAt: null, fetchedAt: '2026-11-26T12:00:00.000Z',
    forecastDate: '2026-11-26', timezone: 'America/Toronto', summary,
    lowC: null, highC: null, precipProbability: null, windKph: null, attribution: 'Test forecast', stale,
  } });
  const startFetch = async (target: Page) => {
    await draft(target).getByRole('button', { name: 'Fetch forecast…' }).click();
    const modal = dialog(target, 'Fetch forecast');
    await modal.getByLabel('Latitude').fill('43.65');
    await modal.getByLabel('Longitude').fill('-79.38');
    const started = target.waitForRequest('**/callsheets/weather');
    await modal.getByRole('button', { name: 'Fetch forecast', exact: true }).click();
    await started;
    return modal;
  };

  let send = () => {};
  // builder: Bind the mocked accepted forecast to the live adapter revision, as the real POST does.
  const config = await peer.page.request.get('/api/projects/' + data.projectId + '/callsheets/weather/configuration');
  await expect(config).toBeOK();
  const { configRevision } = await config.json();
  await peer.page.route('**/callsheets/weather', route => route.fulfill({
    json: weatherResponse('Cached forecast accepted by peer', true),
  }));
  try {
    await expect(draft(peer.page).getByLabel('Address 1', { exact: true })).toHaveValue('4 Stage Road');
    for (const change of ['weather', 'address'] as const) {
      const pending = new Promise<void>(resolve => { send = resolve; });
      await page.route('**/callsheets/weather', async route => {
        await pending;
        await route.fulfill({ json: weatherResponse('Late forecast preview', false) });
      });
      const modal = await startFetch(page);
      if (change === 'weather') {
        const peerModal = await startFetch(peer.page);
        await expect(peerModal).toContainText('Stale');
        await peerModal.getByRole('button', { name: 'Use forecast' }).click();
        await expect(draft(peer.page)).toContainText('Forecast saved in the draft.');
      } else {
        await enter(peer.page, 'Address 1', '9 Station Road');
      }
      await expect(modal).toContainText('The saved weather or shoot location changed.');
      send();
      await expect(modal).toContainText('Late forecast preview');
      await expect(modal.getByRole('button', { name: 'Use forecast' })).toBeDisabled();
      await modal.getByRole('button', { name: 'Close', exact: true }).click();
      await page.unroute('**/callsheets/weather');
    }
    await expect(draft(page)).toContainText('Cached forecast accepted by peer');
    await expect(draft(page)).toContainText('Review stale or mismatched weather.');
    await publish(page, 1);
    await expect(release(page)).toContainText('Cached forecast accepted by peer');
  } finally {
    send();
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await peer.ctx.close();
  }
});
