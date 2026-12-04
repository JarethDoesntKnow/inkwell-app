import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block' });
const modal = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true });
const draft = (page: Page) => page.getByRole('region', { name: /^Call sheet draft/ }).last();
const release = (page: Page) => page.getByRole('region', { name: /^Call sheet release/ }).last();
const schedule = (page: Page) => page.locator('.schedule-view:visible').last();

async function key(button: Locator) {
  await expect(button).toBeEnabled();
  await button.press('Enter');
}

async function command(page: Page, name: string) {
  await page.keyboard.press('Control+p');
  const palette = modal(page, 'Command palette');
  await expect(palette.getByRole('combobox')).toBeFocused();
  await page.keyboard.type(name);
  await expect(palette.getByRole('option').filter({ hasText: name })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(palette).toHaveCount(0);
}

async function setupDay(page: Page) {
  const project = await shotProject(page);
  await command(page, 'Open Shooting Schedule');
  await key(button(schedule(page), 'New schedule'));
  const form = modal(page, 'New schedule');
  await form.getByLabel('Schedule name').fill('UX schedule');
  await form.getByRole('checkbox', { name: 'Coverage', exact: true }).last().check();
  await key(button(form, 'Create schedule'));
  await key(button(schedule(page), 'Add shoot day'));
  const day = modal(page, 'Add shoot day');
  await day.getByLabel('Day label').fill('Stage');
  await day.getByLabel('Shoot date').fill('2026-11-27');
  await day.getByLabel('General call').fill('06:30');
  await day.getByLabel('IANA timezone').fill('America/Toronto');
  await key(button(day, 'Save'));
  await key(button(schedule(page), 'Stage'));
  return project;
}

async function createDraft(page: Page) {
  const action = button(schedule(page), 'Create call sheet');
  await expect(action).toBeEnabled();
  for (let i = 0; i < 125 && !(await action.evaluate(el => el === document.activeElement)); i++) {
    await page.keyboard.press('Tab');
  }
  await expect(action).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(draft(page).getByRole('heading', { name: 'Stage', exact: true })).toBeVisible();
  await expect(draft(page)).toContainText('No releases available.');
}

async function typeField(field: Locator, value: string) {
  await field.fill(value);
  await field.press('Tab');
}

function activeTab(page: Page) {
  return page.locator('.active-leaf').getByRole('tab', { selected: true });
}

test('CS1 CS3 CS7 CS10 CS13: keyboard doorway, refresh and weather recovery, then publish and share', async ({ page, browser }, info) => {
  await page.setViewportSize({ width: 1920, height: 1000 });
  await setupDay(page);
  await command(page, 'Open Call Sheets');
  await expect(page.getByText('Open a shoot day in Shooting Schedule to create a draft.')).toBeVisible();
  await command(page, 'Open Shooting Schedule');
  await key(button(schedule(page), 'Stage'));
  const published: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST' && /\/callsheets\/.*\/(publish|grants)$/.test(request.url())) published.push(request.url());
  });
  await createDraft(page);
  expect(published).toEqual([]);
  await expect(draft(page)).toContainText('No recipients yet.');
  await expect(activeTab(page)).toContainText('Stage');
  const notices = draft(page).getByLabel('Public notices', { exact: true });
  await notices.fill('Keep the west door clear.');
  await notices.press('Control+z');
  await expect(notices).toHaveValue('');
  await notices.press('Control+Shift+z');
  await expect(notices).toHaveValue('Keep the west door clear.');
  await draft(page).getByLabel('Private production notes').fill('MEMBER-ONLY-QA');
  await typeField(draft(page).getByLabel('Manual weather', { exact: true }), 'Cloudy at call');
  const forecastOpener = button(draft(page), 'Fetch forecast…');
  await key(forecastOpener);
  const forecast = modal(page, 'Fetch forecast');
  await expect(forecast.getByLabel('Latitude')).toBeFocused();
  await forecast.getByLabel('Latitude').fill('43.65');
  await forecast.getByLabel('Longitude').fill('-79.38');
  await key(button(forecast, 'Fetch forecast'));
  await expect(forecast.getByRole('status')).toContainText(/Weather provider is unavailable.*manual/i);
  await page.keyboard.press('Escape');
  await expect(forecastOpener).toBeFocused();
  await expect(draft(page).getByLabel('Manual weather', { exact: true })).toHaveValue('Cloudy at call');

  await command(page, 'Open Shooting Schedule');
  await key(button(schedule(page), 'Edit day'));
  const edit = modal(page, 'Edit shoot day');
  await edit.getByLabel('Day label').fill('Stage revised');
  await edit.getByLabel('General call').fill('07:00');
  await key(button(edit, 'Save'));
  await command(page, 'Open Call Sheets');
  await key(button(page.locator('.cs-shell:visible').last(), 'Stage'));
  await expect(draft(page)).toContainText('Stale day source');
  const refreshOpener = button(draft(page), 'Refresh from day…');
  await key(refreshOpener);
  const refresh = modal(page, 'Refresh from day');
  const source = refresh.getByLabel('Refresh the generated day snapshot');
  await expect(source).toBeFocused();
  await expect(refresh).toContainText('Draft · Stage');
  await expect(refresh).toContainText('Day · Stage revised');
  await expect(refresh).toContainText(/06:30.*→.*07:00/);
  await expect(refresh.getByLabel('Use the day’s general call')).not.toBeChecked();
  await button(refresh, 'Close').focus();
  await page.keyboard.press('Shift+Tab');
  await expect(button(refresh, 'Apply selected changes')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(button(refresh, 'Close')).toBeFocused();
  await page.screenshot({ path: info.outputPath('desktop-refresh.png') });
  await page.keyboard.press('Escape');
  await expect(refreshOpener).toBeFocused();
  await expect(draft(page)).toContainText('Stale day source');
  await page.keyboard.press('Enter');
  await key(button(refresh, 'Apply selected changes'));
  await expect(draft(page)).toContainText('Day source current');
  await expect(draft(page)).toContainText('06:30');
  await expect(notices).toHaveValue('Keep the west door clear.');
  await expect(draft(page).getByLabel('Manual weather', { exact: true })).toHaveValue('Cloudy at call');
  await refreshOpener.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('desktop-draft.png') });

  await publish(page);
  await expect(release(page)).toContainText('Cloudy at call');
  const share = button(release(page), 'Manage links…');
  await key(share);
  const links = modal(page, 'Call sheet links');
  await expect(links.getByLabel('Projection')).toBeFocused();
  await expect(links).toContainText('Anyone with this link can read the general call sheet.');
  await key(button(links, 'Create link'));
  const url = await links.getByLabel('Share URL').inputValue();
  await page.keyboard.press('Escape');
  await expect(share).toBeFocused();
  const guest = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const publicPage = await guest.newPage();
    await publicPage.goto(url);
    await expect(publicPage.getByRole('heading', { name: 'Stage', exact: true })).toBeVisible();
    await expect(publicPage.locator('main')).toContainText('Keep the west door clear.');
    await expect(publicPage.locator('main')).not.toContainText('MEMBER-ONLY-QA');
    await publicPage.screenshot({ path: info.outputPath('mobile-share.png') });
    await publicPage.goto('/call-sheet/unavailable');
    await expect(publicPage.getByRole('status')).toHaveText('This call sheet link is unavailable.');
  } finally { await guest.close(); }
});

async function publish(page: Page) {
  await key(button(draft(page), 'Publish…'));
  const publish = modal(page, 'Publish call sheet');
  await expect(button(publish, 'Publish release')).toBeDisabled();
  const acknowledge = publish.getByLabel('Acknowledge remaining warnings');
  await expect(acknowledge).toBeFocused();
  await page.keyboard.press('Space');
  await key(button(publish, 'Publish release'));
  await expect(release(page)).toContainText('Release 1');
}

test('CS12: narrow recipient drill-in, personalized projection, split panes and long Unicode PDF', async ({ page, browser }, info) => {
  await setupDay(page);
  await createDraft(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const longName = '李明' + 'LongestUnbrokenRecipient'.repeat(4) + 'Ω';
  const privatePhone = 'QA-PRIVATE-PHONE';
  const instructions = Array.from({ length: 63 }, (_, i) => 'Instruction ' + (i + 1) + ' 李明 Ω Ж').join('\n');
  await key(button(draft(page), 'Add crew recipient'));
  const name = draft(page).getByLabel('Recipient name', { exact: true });
  await expect.soft(draft(page).locator('.cs-detail :focus'), 'Add should move focus into the drill-in').toHaveCount(1, { timeout: 1000 });
  await typeField(name, longName);
  await typeField(draft(page).getByLabel('Recipient phone'), privatePhone);
  await draft(page).getByLabel('Recipient instructions').fill(instructions);
  await key(button(draft(page), 'Back to recipients'));
  const recipient = button(draft(page), longName);
  await expect(recipient).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.soft(draft(page).locator('.cs-detail :focus'), 'Opening a row should move focus into the drill-in').toHaveCount(1, { timeout: 1000 });
  await key(button(draft(page), 'Back to recipients'));
  await recipient.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('mobile-recipient.png') });
  await key(button(draft(page), 'Preview'));
  const preview = draft(page).getByLabel('Preview projection');
  await preview.selectOption({ label: longName });
  const content = draft(page).getByRole('region', { name: 'Call sheet content' });
  await expect(content).toContainText('Instruction 63 李明 Ω Ж');
  await expect(content).not.toContainText(privatePhone);
  await expect.poll(() => draft(page).evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect((await new AxeBuilder({ page }).include('.cs-shell').analyze()).violations).toEqual([]);
  await preview.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('mobile-preview.png') });
  await page.setViewportSize({ width: 1400, height: 900 });
  await key(button(page, 'Split right'));
  const panes = page.getByRole('region', { name: /^Call sheet draft/ });
  await expect(panes).toHaveCount(2);
  const left = panes.first();
  const right = panes.last();
  const leftPreview = left.getByRole('button', { name: 'Preview', exact: true });
  if (await leftPreview.isVisible()) await key(leftPreview);
  await left.getByLabel(/^Preview projection/).selectOption({ label: longName });
  await expect(left.getByRole('region', { name: 'Call sheet content' })).toContainText('Instruction 63 李明 Ω Ж');
  await expect(right.getByLabel(/^Preview projection/)).toHaveValue('');
  const edit = panes.last();
  await key(button(edit, longName));
  await expect(edit.getByLabel(/^Recipient name/)).toHaveValue(longName);
  await expect(panes.first().getByLabel(/^Recipient name/)).toHaveCount(0);
  await publish(page);
  await release(page).getByLabel(/^Preview projection/).selectOption({ label: longName });
  const previewPdf = await release(page).getByRole('link', { name: 'Download preview PDF' }).getAttribute('href');
  await key(button(release(page), 'Manage links…'));
  const links = modal(page, 'Call sheet links');
  await key(button(links, 'Create link'));
  const general = await links.getByLabel('Share URL').inputValue();
  await links.getByLabel('Projection').selectOption({ label: longName });
  await key(button(links, 'Create link'));
  await expect(links.getByLabel('Share URL')).toHaveCount(2);
  const personalized = await links.getByLabel('Share URL').first().inputValue();
  expect(personalized).not.toBe(general);
  const guest = await browser.newContext({ viewport: { width: 390, height: 844 } });
  let publicPdf: Buffer;
  try {
    const publicPage = await guest.newPage();
    await publicPage.goto(general);
    await expect(publicPage.getByRole('heading', { name: 'Stage' })).toBeVisible();
    await expect(publicPage.locator('main')).not.toContainText('Instruction 63');
    await publicPage.goto(personalized);
    await expect(publicPage.locator('main')).toContainText('Instruction 63 李明 Ω Ж');
    await expect(publicPage.locator('main')).not.toContainText(privatePhone);
    await publicPage.screenshot({ path: info.outputPath('mobile-personalized-share.png') });
    const path = (await publicPage.getByRole('link', { name: 'Download PDF' }).getAttribute('href'))!;
    const result = await guest.request.get(path);
    expect(result.ok()).toBe(true);
    publicPdf = await result.body();
    expect((await guest.request.get(path + '?recipientId=other')).status()).toBe(400);
  } finally { await guest.close(); }
  const response = await page.request.get(previewPdf!);
  expect(response.ok()).toBe(true);
  const file = info.outputPath('personalized.pdf');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, await response.body());
  const publicFile = info.outputPath('shared-personalized.pdf');
  writeFileSync(publicFile, publicPdf);
  execFileSync('pdftoppm', ['-f', '1', '-l', '1', '-r', '85', '-png', '-singlefile', file, info.outputPath('pdf-page-one')]);
  const pdf = execFileSync('pdftotext', [file, '-'], { encoding: 'utf8' });
  expect(execFileSync('pdftotext', [publicFile, '-'], { encoding: 'utf8' })).toEqual(pdf);
  const pages = Number(execFileSync('pdfinfo', [file], { encoding: 'utf8' }).match(/^Pages:\s+(\d+)/m)?.[1]);
  expect(pages).toBeGreaterThan(1);
  expect(pdf.replace(/\s/g, '')).toContain(longName);
  expect(pdf).toMatch(/Instruction 63.*李明.*Ω.*Ж/);
  expect(pdf).toContain('Page ' + pages + ' of ' + pages);
  expect(pdf).not.toContain(privatePhone);
});

test('CS12 CS13: hold and fail the built draft chunk with a screenplay in the other pane', async ({ page }, info) => {
  await setupDay(page);
  await key(button(page, 'Split right'));
  await expect(page.locator('.pm-script:visible')).toHaveCount(0);
  await page.locator('.leaf').first().getByRole('tab', { name: 'Coverage', exact: true }).click();
  const script = page.locator('.pm-script:visible');
  await expect(script).toBeVisible();
  const baseline = await script.innerText();
  await key(button(schedule(page), 'Stage'));
  const assets = resolve(process.env.WEB_DIST ?? 'apps/web/dist', 'assets');
  const chunks = readdirSync(assets).filter(file => /^View-.*\.js$/.test(file) &&
    readFileSync(resolve(assets, file), 'utf8').includes('No releases available.'));
  expect(chunks).toHaveLength(1);
  let unblock!: () => void;
  const held = new Promise<void>(resolve => { unblock = resolve; });
  let hits = 0;
  await page.route('**/assets/' + chunks[0], async route => {
    hits++;
    await held;
    await route.abort('failed');
  });
  try {
    await key(button(schedule(page), 'Create call sheet'));
    await expect.poll(() => hits).toBe(1);
    await expect(page.locator('.active-leaf [data-view-loading]')).toBeVisible();
    await page.evaluate(() => {
      for (const type of ['keydown', 'beforeinput', 'paste']) document.addEventListener(type, event => {
        if (event.target instanceof Element && event.target.closest('.pm-script')) document.body.dataset.qaScriptInput = type;
      }, { capture: true });
      document.querySelector<HTMLElement>('.pm-script')?.focus();
    });
    await page.keyboard.type('QA LEAK');
    await page.keyboard.insertText('PASTE');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Control+z');
    await expect.soft(script).toHaveText(baseline, { useInnerText: true });
    expect.soft(await page.locator('body').getAttribute('data-qa-script-input')).toBeNull();
  } finally { unblock(); }
  const retry = button(page, 'Retry');
  await expect(retry).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: 'This view could not load' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('desktop-chunk-failure.png') });
  await page.unroute('**/assets/' + chunks[0]);
  await key(retry);
  await expect(draft(page).getByRole('heading', { name: 'Stage', exact: true })).toBeVisible();
  await expect(script).toHaveText(baseline, { useInnerText: true });
});

test('CS12: graph node menu focus and keyboard entity open use the live call sheet title', async ({ page }, info) => {
  await setupDay(page);
  await createDraft(page);
  await typeField(draft(page).getByLabel('Title', { exact: true }), 'North stage call sheet');
  await expect(activeTab(page)).toContainText('North stage call sheet');
  await command(page, 'Open graph view');
  const node = page.locator('.graph-panel g[data-node-id^="call-sheet:"]');
  await expect(node).toHaveAccessibleName('call-sheet North stage call sheet');
  await node.focus();
  await page.keyboard.press('Shift+F10');
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  await page.screenshot({ path: info.outputPath('desktop-graph-menu.png') });
  await expect.soft(menu.locator(':focus'), 'Menu opening should move focus to a menu item').toHaveCount(1, { timeout: 1200 });
  await menu.getByRole('menuitem').first().focus();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect.soft(node, 'Escape should return to the node that opened the menu').toBeFocused({ timeout: 1200 });
  await key(node);
  await expect(draft(page).getByRole('heading', { name: 'North stage call sheet', exact: true })).toBeVisible();
  await expect(activeTab(page)).toContainText('North stage call sheet');
});
