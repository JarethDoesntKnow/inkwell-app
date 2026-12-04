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
  const email = 'qa5r2b-' + crypto.randomUUID() + '@example.test';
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
    await draft(page).getByLabel('Recipient instructions').fill('qa5r2b-offline-gate');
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
    await expect(draft(peer.page).getByLabel('Recipient instructions')).toHaveValue('qa5r2b-offline-gate');
    await publish(peer.page, 1);
    await release(peer.page).getByLabel('Preview projection').selectOption({ label: 'Alba · Alba role' });
    await expect(release(peer.page)).toContainText('qa5r2b-offline-gate');
    await expect(release(peer.page)).toContainText('05:10');
    await expect(release(peer.page)).not.toContainText('TEST ROOM');
  } finally { await peer.ctx.close(); }
});

for (const change of ['date', 'timezone', 'location'] as const) {
  test('CS8: a forecast arriving after a peer changes the shoot ' + change + ' cannot be used', async ({ page, browser }, info) => {
    const data = await fixture(page);
    const peer = await addMember(page, browser, data, 'editor');
    let respond!: () => void;
    const pending = new Promise<void>(resolve => { respond = resolve; });
    const configuration = await page.request.get(data.path + '/weather/configuration');
    await expect(configuration).toBeOK();
    const { configRevision } = await configuration.json();
    await page.route('**/callsheets/weather', async route => {
      await pending;
      await route.fulfill({ json: { configRevision, snapshot: {
        source: 'provider', provider: 'QA weather', observedAt: null, fetchedAt: '2026-11-26T10:00:00.000Z',
        forecastDate: '2026-11-26', timezone: 'America/Toronto', summary: 'Forecast before peer edit',
        lowC: null, highC: null, precipProbability: null, windKph: null, attribution: 'QA weather', stale: false,
      } } });
    });
    try {
      await draft(page).getByRole('button', { name: 'Fetch forecast…' }).click();
      const forecast = dialog(page, 'Fetch forecast');
      await forecast.getByLabel('Latitude').fill('43.65');
      await forecast.getByLabel('Longitude').fill('-79.38');
      const requested = page.waitForRequest('**/callsheets/weather');
      await forecast.getByRole('button', { name: 'Fetch forecast', exact: true }).click();
      expect((await requested).postDataJSON()).toMatchObject({ date: '2026-11-26', timezone: 'America/Toronto' });
      await command(peer.page, 'Open Shooting Schedule');
      await showDay(peer.page).getByRole('button', { name: 'Edit day' }).click();
      const edit = dialog(peer.page, 'Edit shoot day');
      if (change === 'date') await edit.getByLabel('Shoot date').fill('2026-11-27');
      if (change === 'timezone') await edit.getByLabel('IANA timezone').fill('America/Vancouver');
      if (change === 'location') await edit.getByLabel('Primary location').selectOption({ label: 'TEST ROOM' });
      await edit.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(page.getByText('Draft · Stale day source', { exact: true })).toBeVisible();
      respond();
      await expect(forecast).toContainText('Forecast before peer edit');
      await expect(forecast.getByRole('button', { name: 'Use forecast' })).toBeDisabled();
      await page.screenshot({ path: info.outputPath('late-forecast-' + change + '.png') });
    } finally {
      respond();
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await peer.ctx.close();
    }
  });
}

const api = (url: string) => '/api/public/callsheets/' + url.split('/').at(-1);
const latestRelease = async (page: Page) => {
  const href = await release(page).getByRole('link', { name: 'Download preview PDF' }).getAttribute('href');
  return href!.replace(/\/general\.pdf$/, '');
};

test('CS5 CS6 CS16: public projection, HTML headers, release and project binding, denial parity', async ({ page, browser }, info) => {
  test.setTimeout(100_000);
  const data = await fixture(page);
  await crew(page, 'Alba', '05:10');
  await crew(page, 'Bea', '05:45');
  await draft(page).getByLabel('Private production notes').fill('qa5r2b-private');
  await draft(page).getByLabel('Public notices').fill('qa5r2b-release-one');
  await publish(page, 1);
  const first = await latestRelease(page);
  const { sheet } = await (await page.request.get(first + '/snapshot')).json();
  const alba = sheet.recipients.find((row: { displayName: string }) => row.displayName === 'Alba').id;
  const bea = sheet.recipients.find((row: { displayName: string }) => row.displayName === 'Bea').id;
  await release(page).getByLabel('Preview projection').selectOption({ label: 'Alba · Alba role' });
  await expect(release(page)).toContainText('Alba-ONLY-INSTRUCTIONS');
  await expect(release(page)).toContainText('05:10');
  await release(page).getByRole('button', { name: 'Manage links…' }).click();
  const general = await link(page, 'General');
  const personal = await link(page, 'Alba · Alba role');
  await dialog(page, 'Call sheet links').getByRole('button', { name: 'Close', exact: true }).click();
  const createGrant = async (recipientId: string | null, expiresAt?: number) => {
    const result = await page.request.post(first + '/grants', { data: { recipientId, expiresAt } });
    await expect(result).toBeOK();
    return (await result.json()).grant as { id: string; url: string };
  };
  const revoked = await createGrant(null);
  const deleted = await createGrant(alba);
  const expired = await createGrant(alba, Date.now() + 4000);
  const unknown = '/call-sheet/' + 'x'.repeat(43);
  const guest = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const publicPage = await guest.newPage();
  const privacy = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex, nofollow' };
  const forbidden = /Bea|PRIVATE-PHONE|qa5r2b-private/;
  try {
    await expect(await guest.request.get(api(expired.url) + '/view')).toBeOK();
    for (const path of [general, personal, '/share/qa5r2b-header-fixture']) {
      for (const suffix of ['', '/']) {
        const shell = await guest.request.get(path + suffix);
        expect(shell.status()).toBe(200);
        expect(shell.headers()).toMatchObject(privacy);
        expect(shell.headers()['content-type']).toContain('text/html');
        expect(await shell.text()).not.toMatch(forbidden);
      }
    }
    for (const path of [general, personal]) {
      const personalized = path === personal;
      const view = await guest.request.get(api(path) + '/view');
      expect(view.headers()).toMatchObject(privacy);
      expect(await view.json()).toMatchObject({ data: { revision: 1, notices: 'qa5r2b-release-one' } });
      const raw = await view.text();
      expect(raw).not.toMatch(forbidden);
      expect(raw.includes('Alba-ONLY-INSTRUCTIONS')).toBe(personalized);
      const download = await guest.request.get(api(path) + '/pdf');
      await expect(download).toBeOK();
      expect(download.headers()).toMatchObject(privacy);
      const file = info.outputPath(personalized ? 'personal.pdf' : 'general.pdf');
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, await download.body());
      const pdf = execFileSync('pdftotext', [file, '-'], { encoding: 'utf8' });
      const metadata = execFileSync('pdfinfo', ['-meta', file], { encoding: 'utf8' }) +
        execFileSync('pdfinfo', [file], { encoding: 'utf8' });
      expect(pdf).toContain('qa5r2b-release-one');
      expect(pdf).toContain('Release 1');
      expect(pdf + metadata).not.toMatch(forbidden);
      expect(pdf.includes('05:10')).toBe(personalized);
      expect(pdf.includes('Alba-ONLY-INSTRUCTIONS')).toBe(personalized);
      for (const query of ['?recipientId=' + bea, '?recipientId=' + alba + '&recipientId=' + bea]) {
        for (const format of ['view', 'pdf']) {
          const rejected = await guest.request.get(api(path) + '/' + format + query);
          expect(rejected.status()).toBe(400);
          expect((await rejected.text()) + JSON.stringify(rejected.headers())).not.toMatch(forbidden);
        }
      }
      await publicPage.goto(path + '?recipientId=' + bea);
      const content = publicPage.getByRole('main');
      await expect(content).toContainText('qa5r2b-release-one');
      await expect(content).not.toContainText(forbidden);
      if (personalized) {
        await expect(content).toContainText('Alba-ONLY-INSTRUCTIONS');
        await expect(content).toContainText('05:10');
        await publicPage.screenshot({ path: info.outputPath('personal-mobile.png') });
      } else {
        await expect(content).not.toContainText('Alba-ONLY-INSTRUCTIONS');
      }
    }

    await release(page).getByRole('button', { name: 'Open draft' }).click();
    await draft(page).getByLabel('Public notices').fill('qa5r2b-release-two');
    await publish(page, 2);
    const second = await latestRelease(page);
    const replacement = await page.request.post(second + '/grants', { data: { recipientId: bea } });
    await expect(replacement).toBeOK();
    const { grant: newGrant } = await replacement.json();
    expect(await (await guest.request.get(api(newGrant.url) + '/view')).json()).toMatchObject({
      data: { revision: 2, notices: 'qa5r2b-release-two' },
    });
    const oldView = await guest.request.get(api(personal) + '/view');
    expect(await oldView.json()).toMatchObject({ data: { revision: 1, notices: 'qa5r2b-release-one' } });
    expect(await oldView.text()).not.toContain('qa5r2b-release-two');
    const duplicate = await page.request.post('/api/projects/' + data.projectId + '/duplicate');
    await expect(duplicate).toBeOK();
    const { project: copy } = await duplicate.json();
    const copiedPath = '/api/projects/' + copy.id + '/callsheets';
    const archive = await page.request.get(copiedPath + '/archive');
    await expect(archive).toBeOK();
    const originalArchive = await page.request.get(data.path + '/archive');
    for (const exported of [archive, originalArchive]) {
      const raw = await exported.text();
      expect(raw).not.toMatch(/tokenHash|requestKey|CALL_SHEET_WEATHER_SECRET/);
      expect(raw).not.toContain(personal.split('/').at(-1)!);
    }
    for (const row of (await archive.json()).releases) {
      expect(await (await page.request.get(copiedPath + '/releases/' + row.id + '/grants')).json()).toEqual({ grants: [] });
      expect((await page.request.post(copiedPath + '/releases/' + row.id + '/grants', { data: {} })).status()).toBe(404);
    }
    const firstId = first.split('/').at(-1);
    expect((await page.request.get(copiedPath + '/releases/' + firstId + '/grants')).status()).toBe(404);
    expect((await page.request.delete(copiedPath + '/grants/' + revoked.id)).status()).toBe(404);
    await expect(await guest.request.get(api(revoked.url) + '/view')).toBeOK();
    await expect(await page.request.delete(data.path + '/grants/' + revoked.id)).toBeOK();
    await expect.poll(async () => (await guest.request.get(api(expired.url) + '/view')).status()).toBe(404);

    await command(page, 'Open Shooting Schedule');
    await showDay(page).getByRole('button', { name: 'Stage', exact: true }).click();
    const detail = schedule(page).getByRole('button', { name: 'Remove day', exact: true });
    await detail.click();
    await expect.poll(async () => (await guest.request.get(api(deleted.url) + '/view')).status()).toBe(404);

    const denied = { unknown, revoked: revoked.url, expired: expired.url, deletedDay: deleted.url };
    const signature = async (url: string) => {
      const response = await guest.request.get(url);
      const headers = response.headers();
      delete headers.date;
      return { status: response.status(), headers, body: await response.text() };
    };
    const formats = ['view', 'pdf', 'html'] as const;
    const endpoint = (url: string, format: typeof formats[number]) => format === 'html' ? url : api(url) + '/' + format;
    for (const format of formats) {
      const baseline = await signature(endpoint(unknown, format));
      expect(baseline.status).toBe(format === 'html' ? 200 : 404);
      expect(baseline.headers).toMatchObject(privacy);
      for (const path of Object.values(denied)) {
        expect(await signature(endpoint(path, format))).toEqual(baseline);
      }
    }
    const measureDenials = async (grants: Record<string, string>) => {
      const sampleCount = 24;
      const states = Object.entries(grants);
      const timings = [];
      for (const format of formats) {
        const samples = Object.fromEntries(states.map(([state]) => [state, [] as number[]]));
        for (let round = 0; round < sampleCount; round++) {
          for (let index = 0; index < states.length; index++) {
            const [state, path] = states[(round + index) % states.length];
            const start = performance.now();
            const response = await guest.request.get(endpoint(path, format));
            await response.body();
            samples[state].push(performance.now() - start);
            await response.dispose();
          }
        }
        const medians = Object.fromEntries(Object.entries(samples).map(([state, times]) => {
          const ordered = times.toSorted((a, b) => a - b);
          const middle = ordered.length / 2;
          return [state, (ordered[middle - 1] + ordered[middle]) / 2];
        }));
        timings.push({ format, medians, samples });
        console.log('qa5r2b denial median ms', format, medians);
      }
      return timings;
    };
    const liveProjectTimings = await measureDenials(denied);

    for (const path of Object.values(denied)) {
      await publicPage.goto(path);
      await expect(publicPage.getByRole('status')).toHaveText('This call sheet link is unavailable.');
      await expect(publicPage.getByRole('link', { name: 'Download PDF' })).toHaveCount(0);
    }
    await expect(await page.request.delete('/api/projects/' + data.projectId)).toBeOK();
    for (const format of formats) {
      expect(await signature(endpoint(newGrant.url, format))).toEqual(await signature(endpoint(unknown, format)));
    }
    const deletedProjectTimings = await measureDenials({ unknown, deletedProject: newGrant.url });
    const timingFile = info.outputPath('denial-timing.json');
    writeFileSync(timingFile, JSON.stringify({ liveProjectTimings, deletedProjectTimings }, null, 2));
    await info.attach('denial-timing', { path: timingFile, contentType: 'application/json' });
  } finally {
    await guest.close();
  }
});

test('CS4 CS6 CS11 CS16: every member route applies its role threshold', async ({ page, browser }) => {
  test.setTimeout(100_000);
  const data = await fixture(page);
  await crew(page, 'Alba', '05:10');
  const published = page.waitForRequest('**/callsheets/*/publish');
  await publish(page, 1);
  const publishBody = (await published).postDataJSON();
  const endpoint = await latestRelease(page);
  const { sheet } = await (await page.request.get(endpoint + '/snapshot')).json();
  const recipient = sheet.recipients.find((row: { displayName: string }) => row.displayName === 'Alba').id;
  const archive = await (await page.request.get(data.path + '/archive')).json();
  const contexts = [];
  try {
    for (const role of ['viewer', 'commenter', 'editor', 'owner'] as const) {
      const member = role === 'owner' ? null : await addMember(page, browser, data, role);
      if (member) contexts.push(member.ctx);
      const request = member?.page.request ?? page.request;
      const grantResponse = await page.request.post(endpoint + '/grants', { data: { recipientId: recipient } });
      await expect(grantResponse).toBeOK();
      const { grant } = await grantResponse.json();
      const html = await request.get(grant.url);
      await expect(html).toBeOK();
      expect(html.headers()).toMatchObject({
        'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex, nofollow',
      });
      const publicView = await request.get(api(grant.url) + '/view');
      await expect(publicView).toBeOK();
      expect(await publicView.json()).toMatchObject({ data: { revision: 1, recipient: { name: 'Alba' } } });
      expect(await publicView.text()).not.toContain('Alba-PRIVATE-PHONE');
      const publicPdf = await request.get(api(grant.url) + '/pdf');
      await expect(publicPdf).toBeOK();
      expect(publicPdf.headers()['content-type']).toBe('application/pdf');

      const editorStatus = role === 'viewer' || role === 'commenter' ? 403 : 200;
      const draftPath = data.path + '/' + data.sheet;
      const tests = [
        { method: 'GET', path: data.path + '/archive', status: 200 },
        { method: 'GET', path: data.path + '/weather/configuration', status: editorStatus },
        { method: 'POST', path: data.path + '/weather', status: editorStatus, data: { latitude: 43.65, longitude: -79.38, date: '2026-11-26', timezone: 'America/Toronto' } },
        { method: 'GET', path: draftPath + '/releases', status: 200 },
        { method: 'POST', path: draftPath + '/publish', status: editorStatus, data: publishBody },
        { method: 'GET', path: endpoint + '/grants', status: editorStatus },
        { method: 'POST', path: endpoint + '/grants', status: editorStatus, data: { recipientId: recipient } },
        { method: 'DELETE', path: data.path + '/grants/' + grant.id, status: editorStatus },
        ...['pdf', 'recipients.csv', 'locations.csv'].map(format => ({ method: 'GET', path: draftPath + '/export/' + format, status: 200 })),
        ...['snapshot', 'general.pdf', 'pdf', 'recipient/' + recipient + '/pdf'].map(format => ({ method: 'GET', path: endpoint + '/' + format, status: 200 })),
      ];
      for (const check of tests) {
        const response = await request.fetch(check.path, { method: check.method, data: 'data' in check ? check.data : undefined });
        expect.soft(response.status(), role + ' ' + check.method + ' ' + check.path).toBe(check.status);
        if (check.path.endsWith('/publish') && check.status === 200 && response.ok()) {
          expect(await response.json()).toMatchObject({ release: { id: endpoint.split('/').at(-1), revision: 1 } });
        }
        if (check.method === 'POST' && check.path.endsWith('/grants') && response.ok()) {
          const { grant: created } = await response.json();
          expect(created.url).toMatch(/^\/call-sheet\/[A-Za-z0-9_-]{43}$/);
          expect(created.url).not.toBe(grant.url);
        }
      }
      // Let every role test archiving without taking away the fixture from the next role.
      if (role === 'editor') {
        await release(page).getByRole('button', { name: 'Open draft' }).click();
        await draft(page).getByLabel('Public notices').fill('qa5r2b-second-revision');
        await publish(page, 2);
        const disposable = await latestRelease(page);
        const releaseGrant = await request.post(disposable + '/grants', { data: { recipientId: recipient } });
        await expect(releaseGrant).toBeOK();
        const { grant: archivedGrant } = await releaseGrant.json();
        expect((await request.get(api(archivedGrant.url) + '/view')).status()).toBe(200);
        expect((await request.delete(disposable)).status(), role + ' DELETE release').toBe(200);
        expect((await request.get(api(archivedGrant.url) + '/view')).status()).toBe(404);
        expect((await page.request.post(disposable + '/grants', { data: {} })).status()).toBe(404);
      } else {
        expect((await request.delete(endpoint)).status(), role + ' DELETE release').toBe(editorStatus);
      }
      const restored = await request.post(data.path + '/archive', { data: archive });
      expect(restored.status(), role + ' POST archive').toBe(role === 'owner' ? 200 : 403);
      if (role === 'owner') {
        expect((await request.post(draftPath + '/publish', { data: { payload: 'x'.repeat(20_000) } })).status()).toBe(413);
        expect((await request.get(draftPath + '/export/recipients.csv?personal=true&personal=false')).status()).toBe(400);
        expect((await request.get(endpoint + '/recipient/' + recipient + '/pdf?extra=1')).status()).toBe(400);
      }
    }
  } finally {
    await Promise.all(contexts.map(context => context.close()));
  }
});

test('CS16: valid public share URLs still open with a trailing slash', async ({ page, browser }, info) => {
  await fixture(page);
  await publish(page, 1);
  await release(page).getByRole('button', { name: 'Manage links…' }).click();
  const callSheet = await link(page, 'General');
  await dialog(page, 'Call sheet links').getByRole('button', { name: 'Close', exact: true }).click();
  await command(page, 'Open Shooting Schedule');
  await button(page, 'Manage share links').click();
  await page.getByRole('button', { name: 'Create view-only link' }).click();
  const scheduleLink = await page.getByRole('link', { name: 'Open link', exact: true }).getAttribute('href');
  expect(scheduleLink).toBeTruthy();
  const guest = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const publicPage = await guest.newPage();
    for (const { path, title, filename } of [
      { path: callSheet, title: 'Stage', filename: 'call-sheet' },
      { path: scheduleLink!, title: 'Production schedule', filename: 'share' },
    ]) {
      await publicPage.goto(path);
      const heading = publicPage.getByRole('heading', { name: title, exact: true });
      await expect(heading).toBeVisible();
      const response = await publicPage.goto(path + '/');
      expect(await response!.allHeaders()).toMatchObject({
        'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex, nofollow',
      });
      await expect.soft(heading).toBeVisible({ timeout: 4000 });
      await publicPage.screenshot({ path: info.outputPath(filename + '-trailing-slash.png') });
    }
  } finally {
    await guest.close();
  }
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
