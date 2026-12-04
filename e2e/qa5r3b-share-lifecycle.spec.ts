import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { shotProject } from './fixtures/shots';
import { newUserContext } from './helpers';

test.use({ serviceWorkers: 'block', actionTimeout: 10_000 });
const schedule = (page: Page) => page.locator('.schedule-view:visible').last();
const draft = (page: Page) => page.getByRole('region', { name: /^Call sheet draft/ }).last();
const release = (page: Page) => page.getByRole('region', { name: /^Call sheet release/ }).last();
const privacy = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex, nofollow' };
const api = (url: string) => '/api/public/callsheets/' + url.split('/').at(-1);

async function command(page: Page, name: string) {
  await page.getByRole('button', { name: 'Command palette (Ctrl/Cmd+P)', exact: true }).click();
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByRole('combobox').fill(name);
  await palette.getByRole('option').filter({ hasText: name }).first().click();
  await expect(palette).toHaveCount(0);
}

async function publish(page: Page, number: number) {
  await draft(page).getByRole('button', { name: 'Publish…' }).click();
  const modal = page.getByRole('dialog', { name: 'Publish call sheet' });
  await modal.getByLabel('Acknowledge remaining warnings').check();
  await modal.getByRole('button', { name: 'Publish release' }).click();
  await expect(release(page).getByText('Release ' + number, { exact: true })).toBeVisible();
  const pdf = await release(page).getByRole('link', { name: 'Download preview PDF' }).getAttribute('href');
  return pdf!.replace(/\/general\.pdf$/, '');
}

async function openProduction(page: Page) {
  const { projectId, docId } = await shotProject(page);
  await command(page, 'Open Shooting Schedule');
  await schedule(page).getByRole('button', { name: 'New schedule', exact: true }).click();
  const scheduleForm = page.getByRole('dialog', { name: 'New schedule' });
  await scheduleForm.getByLabel('Schedule name').fill('QA production');
  await scheduleForm.getByRole('checkbox', { name: 'Coverage', exact: true }).last().check();
  await scheduleForm.getByRole('button', { name: 'Create schedule' }).click();
  await schedule(page).getByRole('button', { name: 'Add shoot day' }).click();
  const day = page.getByRole('dialog', { name: 'Add shoot day' });
  await day.getByLabel('Day label').fill('Stage');
  await day.getByLabel('Shoot date').fill('2026-11-26');
  await day.getByRole('button', { name: 'Save', exact: true }).press('Enter');
  await schedule(page).getByRole('button', { name: 'Stage', exact: true }).press('Enter');
  await schedule(page).getByRole('button', { name: 'Create call sheet' }).press('Enter');
  await expect(draft(page)).toBeVisible();
  return { projectId, docId, project: '/api/projects/' + projectId };
}

async function crew(page: Page, name: string, instructions: string) {
  await draft(page).getByRole('button', { name: 'Add crew recipient' }).click();
  await draft(page).getByLabel('Recipient name').fill(name);
  await draft(page).getByLabel('Recipient name').press('Tab');
  await draft(page).getByLabel('Recipient instructions').fill(instructions);
  await draft(page).getByRole('button', { name: 'Back to recipients' }).click();
}

test('CS4 CS5 CS6 CS16: share identity survives revision and duplication, then archive restore revokes it', async ({ page, browser }, info) => {
  test.setTimeout(90_000);
  const { project } = await openProduction(page);
  const root = project + '/callsheets';
  await draft(page).getByLabel('Public notices').fill('qa5r3b original notice');
  const first = await publish(page, 1);
  const original = await page.request.post(first + '/grants', { data: {} });
  await expect(original).toBeOK();
  const { grant: firstGrant } = await original.json();
  await release(page).getByRole('button', { name: 'Open draft' }).click();
  await crew(page, 'qa5r3b second release recipient', 'qa5r3b personal gate');
  await crew(page, 'qa5r3b hidden recipient', 'qa5r3b hidden gate');
  await draft(page).getByLabel('Private production notes').fill('qa5r3b private notes');
  await draft(page).getByLabel('Public notices').fill('qa5r3b revised notice');
  const second = await publish(page, 2);
  const snapshot = await page.request.get(second + '/snapshot');
  await expect(snapshot).toBeOK();
  const { sheet } = await snapshot.json();
  const recipientId = sheet.recipients.find((row: { displayName: string }) => row.displayName === 'qa5r3b second release recipient').id;
  const otherId = sheet.recipients.find((row: { displayName: string }) => row.displayName === 'qa5r3b hidden recipient').id;
  const foreignDetails = /qa5r3b (hidden recipient|hidden gate|private notes)/;
  expect((await page.request.post(first + '/grants', { data: { recipientId } })).status()).toBe(422);
  const secondGrantResponse = await page.request.post(second + '/grants', { data: { recipientId, releaseId: first.split('/').at(-1), token: firstGrant.url } });
  await expect(secondGrantResponse).toBeOK();
  const { grant: secondGrant } = await secondGrantResponse.json();
  expect(secondGrant.url).not.toBe(firstGrant.url);
  const archiveResponse = await page.request.get(root + '/archive');
  await expect(archiveResponse).toBeOK();
  const archive = await archiveResponse.json();

  const duplicate = await page.request.post(project + '/duplicate');
  await expect(duplicate).toBeOK();
  const { project: copy } = await duplicate.json();
  const copiedRoot = '/api/projects/' + copy.id + '/callsheets';
  const copied = await (await page.request.get(copiedRoot + '/archive')).json();
  expect(copied.releases).toHaveLength(2);
  expect(JSON.stringify(copied)).not.toContain(secondGrant.url.split('/').at(-1));
  expect((await page.request.delete(copiedRoot + '/grants/' + secondGrant.id)).status()).toBe(404);
  expect((await page.request.post(copiedRoot + '/releases/' + second.split('/').at(-1) + '/grants', { data: { recipientId } })).status()).toBe(404);
  for (const copiedRelease of copied.releases) {
    const grants = copiedRoot + '/releases/' + copiedRelease.id + '/grants';
    expect(await (await page.request.get(grants)).json()).toEqual({ grants: [] });
    expect((await page.request.post(grants, { data: {} })).status()).toBe(404);
  }

  await command(page, 'Open Shooting Schedule');
  await schedule(page).getByRole('button', { name: 'Manage share links' }).click();
  await page.getByRole('button', { name: 'Create view-only link' }).click();
  const share = await page.getByRole('link', { name: 'Open link', exact: true }).getAttribute('href');

  const guest = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const outsider = await newUserContext(browser, 'QA outsider', 'qa5r3b-' + crypto.randomUUID() + '@example.test');
  try {
    const memberRoutes = [
      ['GET', root + '/archive'], ['POST', root + '/archive'],
      ['GET', root + '/weather/configuration'], ['POST', root + '/weather'],
      ['GET', root + '/' + sheet.id + '/releases'], ['POST', root + '/' + sheet.id + '/publish'],
      ['GET', second + '/grants'], ['POST', second + '/grants'], ['DELETE', second],
      ['DELETE', root + '/grants/' + secondGrant.id],
      ...['pdf', 'recipients.csv', 'locations.csv'].map(format => ['GET', root + '/' + sheet.id + '/export/' + format]),
      ...['snapshot', 'pdf', 'general.pdf', 'recipient/' + recipientId + '/pdf'].map(format => ['GET', second + '/' + format]),
    ];
    for (const [method, path] of memberRoutes) {
      expect.soft((await guest.request.fetch(path, { method })).status(), 'anonymous ' + method + ' ' + path).toBe(401);
      expect.soft((await outsider.page.request.fetch(path, { method })).status(), 'nonmember ' + method + ' ' + path).toBe(403);
    }

    const publicPage = await guest.newPage();
    for (const [url, heading] of [[secondGrant.url, 'Stage'], [share!, 'QA production']]) {
      const normalized = new URL(url, page.url());
      const repeated = normalized.origin + normalized.pathname.replaceAll('/', '//');
      const variants = [normalized.href, normalized.href + '/', repeated, repeated + '/'];
      for (const variant of variants) {
        const response = await publicPage.goto(variant);
        expect(response!.status()).toBe(200);
        expect(await response!.allHeaders()).toMatchObject(privacy);
        await expect(publicPage.getByRole('heading', { name: heading, exact: true })).toBeVisible();
      }
    }

    const firstView = await guest.request.get(api(firstGrant.url) + '/view');
    const secondView = await guest.request.get(api(secondGrant.url) + '/view');
    expect(await firstView.json()).toMatchObject({ data: { revision: 1, notices: 'qa5r3b original notice' } });
    expect(await firstView.text()).not.toMatch(/qa5r3b (second release recipient|revised notice)/);
    expect(await secondView.json()).toMatchObject({ data: { revision: 2, recipient: {
      name: 'qa5r3b second release recipient', instructions: 'qa5r3b personal gate',
    } } });
    expect(await secondView.text()).not.toMatch(foreignDetails);

    await publicPage.goto(secondGrant.url + '?recipientId=' + otherId);
    const content = publicPage.getByRole('main');
    await expect(content).toContainText('qa5r3b second release recipient');
    await expect(content).toContainText('qa5r3b personal gate');
    await expect(content).not.toContainText(foreignDetails);
    await publicPage.screenshot({ path: info.outputPath('personalized-mobile.png') });

    const pdfPath = api(secondGrant.url) + '/pdf';
    const pdf = await guest.request.get(pdfPath);
    await expect(pdf).toBeOK();
    expect(pdf.headers()).toMatchObject(privacy);
    const bytes = await pdf.body();
    const pdfText = execFileSync('pdftotext', ['-', '-'], { input: bytes, encoding: 'utf8' });
    const pdfMetadata = execFileSync('pdfinfo', ['-meta', '-'], { input: bytes, encoding: 'utf8' });
    expect(pdfText).toContain('qa5r3b second release recipient');
    expect(pdfText).toContain('qa5r3b personal gate');
    expect(pdfText + pdfMetadata).not.toMatch(foreignDetails);
    for (const path of [api(secondGrant.url) + '/view', pdfPath]) {
      const substituted = await guest.request.get(path + '?recipientId=' + otherId);
      expect(substituted.status()).toBe(400);
      expect((await substituted.text()) + JSON.stringify(substituted.headers())).not.toMatch(foreignDetails);
    }

    await expect(await page.request.post(root + '/archive', { data: archive })).toBeOK();
    const unknown = '/call-sheet/' + 'x'.repeat(43);
    const timings: Record<string, Record<string, number[]>> = {};
    for (const format of ['html', 'view', 'pdf']) {
      const urlFor = (url: string) => format === 'html' ? url : api(url) + '/' + format;
      const states = [['unknown', unknown], ['restoredFirst', firstGrant.url], ['restoredSecond', secondGrant.url]];
      timings[format] = Object.fromEntries(states.map(([state]) => [state, []]));
      let baseline: unknown;
      for (let round = 0; round < 18; round++) {
        for (let index = 0; index < states.length; index++) {
          const [state, url] = states[(index + round) % states.length];
          const started = performance.now();
          const response = await guest.request.get(urlFor(url));
          const body = await response.text();
          timings[format][state].push(performance.now() - started);
          const { date, ...headers } = response.headers();
          const signature = { status: response.status(), headers, body };
          expect(signature.status).toBe(format === 'html' ? 200 : 404);
          expect(headers).toMatchObject(privacy);
          baseline ??= signature;
          expect(signature).toEqual(baseline);
          await response.dispose();
        }
      }
    }
    writeFileSync(info.outputPath('restore-timing.json'), JSON.stringify(timings, null, 2));
    await publicPage.goto(secondGrant.url);
    await expect(publicPage.getByRole('status')).toHaveText('This call sheet link is unavailable.');
    await expect(publicPage.getByRole('link', { name: 'Download PDF' })).toHaveCount(0);
    await publicPage.screenshot({ path: info.outputPath('unavailable-mobile.png') });
  } finally {
    await Promise.all([guest.close(), outsider.ctx.close()]);
  }
});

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

test('CS4: offline and online edits to one recipient converge and publish together', async ({ page, browser }) => {
  const { project, docId, projectId } = await openProduction(page);
  await crew(page, 'qa5r3b coordinator recipient', 'qa5r3b initial directions');
  const email = 'qa5r3b-' + crypto.randomUUID() + '@example.test';
  const peer = await newUserContext(browser, 'QA coordinator', email);
  try {
    await expect(await page.request.post(project + '/members', { data: { email, role: 'editor' } })).toBeOK();
    await peer.page.goto('/p/' + projectId + '/d/' + docId);
    await command(peer.page, 'Open Call Sheets');
    await peer.page.locator('.cs-shell:visible').last().getByRole('button', { name: 'Stage', exact: true }).click();
    for (const coordinator of [page, peer.page]) {
      await draft(coordinator).getByRole('button', { name: 'qa5r3b coordinator recipient', exact: true }).click();
    }

    await socketOffline(page, projectId, true);
    await expect(draft(page)).toContainText('Offline');
    await draft(page).getByLabel('Recipient instructions').fill('qa5r3b offline directions');
    const onlineJob = draft(peer.page).getByLabel('Job', { exact: true });
    await onlineJob.fill('qa5r3b online job');
    await onlineJob.press('Tab');
    await expect(draft(page).getByLabel('Job', { exact: true })).toHaveValue('');
    await expect(draft(page).getByRole('button', { name: 'Publish…' })).toBeDisabled();

    await socketOffline(page, projectId, false);
    await expect(draft(page).getByLabel('Job', { exact: true })).toHaveValue('qa5r3b online job');
    await expect(draft(peer.page).getByLabel('Recipient instructions')).toHaveValue('qa5r3b offline directions');
    const endpoint = await publish(peer.page, 1);
    const snapshot = await peer.page.request.get(endpoint + '/snapshot');
    await expect(snapshot).toBeOK();
    expect(await snapshot.json()).toMatchObject({ sheet: { recipients: [{
      displayName: 'qa5r3b coordinator recipient', job: 'qa5r3b online job', instructions: 'qa5r3b offline directions',
    }] } });
  } finally {
    await socketOffline(page, projectId, false);
    await peer.ctx.close();
  }
});
