import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { chromium, expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { HocuspocusProvider } from '@hocuspocus/provider';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { addContactRecord, editContacts, projectContacts } from '@inkwell/shared/modules/contacts';
import { addSheetRow, createCallSheet, projectCallSheets } from '@inkwell/shared/modules/call-sheets';
import { createSchedule, createShootDay, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';
import { shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block' });
const view = (page: Page) => page.locator('.contacts-shell:visible').last();
const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true });
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });

async function command(page: Page, name: string) {
  await page.keyboard.press('Control+p');
  const palette = dialog(page, 'Command palette');
  await expect(palette.getByRole('combobox')).toBeFocused();
  await page.keyboard.type(name);
  await expect(palette.getByRole('option').filter({ hasText: name }).first()).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(palette).toHaveCount(0);
}

async function connect(page: Page, projectId: string) {
  const cookie = (await page.context().cookies()).find(row => row.name === 'inkwell_session')!;
  const doc = new Y.Doc();
  const provider = new HocuspocusProvider({
    name: 'project:' + projectId, url: 'ws://localhost:' + process.env.E2E_PORT + '/collab',
    token: cookie.value + ':0', document: doc, WebSocketPolyfill: WebSocket,
  });
  await expect.poll(() => provider.isSynced).toBe(true);
  return { doc, close() { provider.destroy(); doc.destroy(); } };
}

async function person(page: Page, name: string, phone?: string) {
  await button(view(page), 'New person').click();
  const form = dialog(page, 'New person');
  await form.getByLabel('Display name').fill(name);
  if (phone) await form.getByLabel('Work phone').fill(phone);
  await button(form, 'Create person').click();
  await expect(view(page).getByRole('heading', { name, exact: true })).toBeVisible();
}

async function scan(page: Page, name: string, scope: string) {
  const { violations } = await new AxeBuilder({ page }).include(scope)
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect.soft(violations.map(({ id, nodes }) => ({ id, targets: nodes.map(node => node.target) })), name).toEqual([]);
}

async function capture(page: Page, info: TestInfo, name: string, scope: string) {
  await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' });
  await scan(page, name, scope);
}

function chunk(prefix: string, marker: string) {
  const assets = resolve(process.env.WEB_DIST ?? 'apps/web/dist', 'assets');
  const files = readdirSync(assets).filter(name => name.startsWith(prefix + '-') && name.endsWith('.js') &&
    readFileSync(resolve(assets, name), 'utf8').includes(marker));
  expect(files).toHaveLength(1);
  return '**/assets/' + files[0] + '*';
}

test('CT2 CT4 CT11: department drag and moves, searchable assignments, reconciliation, merge and undo', async ({ page }, info) => {
  const { projectId } = await shotProject(page);
  const fixture = await connect(page, projectId);
  try {
    fixture.doc.getMap('characters').set('MIA', { id: 'mia', name: 'MIA', actor: 'Legacy Mia' });
    fixture.doc.getMap('characters').set('BETH', { id: 'beth', name: 'BETH' });
    await command(page, 'Open Contacts');
    const contacts = view(page);
    await expect(contacts).toContainText('All project members can read contact details and production notes.');
    await expect(contacts).toContainText('No contacts yet.');
    await capture(page, info, 'empty', '.contacts-shell');
    await contacts.getByText('Departments', { exact: true }).click();
    await expect(contacts).toContainText('No departments yet.');
    for (const name of ['Sound', 'Camera', 'Wardrobe']) {
      await button(contacts, 'New department').click();
      const form = dialog(page, 'New department');
      await form.getByLabel('Department name').fill(name);
      await button(form, 'Create department').click();
      await expect(form).toBeHidden();
    }
    const order = () => contacts.getByRole('textbox', { name: /^Department name / })
      .evaluateAll(inputs => inputs.map(input => (input as HTMLInputElement).value));
    await expect.poll(order).toEqual(['Sound', 'Camera', 'Wardrobe']);
    // builder: WCAG 2.5.3 label-in-name (Finding #12) changed Move button accessible names to keep visible text contiguous ("Move earlier/later: <Dept>").
    await button(contacts, 'Move later: Sound').press('Enter');
    await expect.poll(order).toEqual(['Camera', 'Sound', 'Wardrobe']);
    await expect(button(contacts, 'Move later: Sound')).toBeFocused();
    const department = (name: string) => contacts.locator('li[draggable=true]').filter({ has: button(page, 'Move earlier: ' + name) });
    await department('Wardrobe').dragTo(department('Camera'));
    await expect.poll(order).toEqual(['Wardrobe', 'Camera', 'Sound']);
    await person(page, 'Alex Rivera');
    await expect(contacts).toContainText('No assignments yet.');
    await button(contacts, 'Assign cast').click();
    const cast = dialog(page, 'Assign cast');
    await cast.getByLabel('Search characters').fill('unknown');
    await expect(cast).toContainText('No matching character. Add characters in the project database.');
    await cast.getByLabel('Search characters').fill('Legacy Mia');
    await expect(cast.getByRole('option', { name: 'BETH', exact: true })).toHaveCount(0);
    const characters = cast.getByRole('combobox', { name: 'Character', exact: true });
    await characters.press('m');
    await expect(characters).toHaveValue('mia');
    await expect(cast).toContainText('Legacy actor text: Legacy Mia.');
    await cast.getByLabel('Start date').fill('2026-12-02');
    await cast.getByLabel('End date').fill('2026-12-01');
    await button(cast, 'Reconcile and assign').press('Enter');
    await expect(cast.getByRole('alert')).toHaveText('End date must be on or after start date.');
    await cast.getByLabel('End date').fill('2026-12-03');
    await button(cast, 'Reconcile and assign').press('Enter');
    await expect(cast).toBeHidden();
    expect(fixture.doc.getMap('characters').get('MIA')).toMatchObject({ actor: 'Legacy Mia' });
    await button(contacts, 'Assign cast').click();
    await cast.getByLabel('Search characters').fill('BETH');
    await characters.press('b');
    await expect(characters).toHaveValue('beth');
    await button(cast, 'Save assignment').press('Enter');
    await expect(cast).toBeHidden();
    await button(contacts, 'Assign crew').click();
    const crew = dialog(page, 'Assign crew');
    await crew.getByLabel('Search departments').fill('Sound');
    const departments = crew.getByRole('combobox', { name: 'Department', exact: true });
    await departments.press('s');
    await crew.getByLabel('Job').fill('Mixer');
    await button(crew, 'Save assignment').press('Enter');
    await expect(contacts.locator('[data-contact-assignment]')).toHaveCount(3);
    await expect(contacts).toContainText('Mixer · Sound');
    await person(page, 'Alex Rivera', '+1 555 0102');
    await expect(contacts).toContainText('Possible duplicates: Alex Rivera');
    await expect(button(contacts, 'Alex Rivera')).toHaveCount(2);
    await button(contacts, 'Merge duplicate').click();
    const merge = dialog(page, 'Merge duplicate contacts');
    await expect(merge).toContainText('Surviving ID:');
    for (const value of ['MIA', 'BETH', 'Mixer · Sound', '+1 555 0102']) await expect(merge).toContainText(value);
    await capture(page, info, 'merge-preview', '.contacts-dialog');
    await button(merge, 'Merge people').click();
    await expect(button(contacts, 'Alex Rivera')).toHaveCount(1);
    await button(contacts, 'Undo').press('Enter');
    await expect(button(contacts, 'Alex Rivera')).toHaveCount(2);
    await expect.poll(() => projectContacts(fixture.doc).casting.length).toBe(2);
  } finally { fixture.close(); }
});

test('CT2 CT11: keyboard focus, assignment recovery and narrow panes in both themes', async ({ page }, info) => {
  const { projectId } = await shotProject(page);
  const fixture = await connect(page, projectId);
  try {
    const writer = { writer: 'qa-fixture', clock: 0 };
    const alex = addContactRecord(fixture.doc, writer, 'ctPeople', { displayName: 'Alex Rivera' });
    fixture.doc.getMap('characters').set('MIA', { id: 'mia', name: 'MIA' });
    addContactRecord(fixture.doc, writer, 'ctCasting', { personId: alex, characterId: 'missing', kind: 'double' });
    addContactRecord(fixture.doc, writer, 'ctCasting', { personId: alex, characterId: 'mia', kind: 'principal' });
    await command(page, 'Open Contacts');
    const contacts = view(page);
    const opener = button(contacts, 'Alex Rivera');
    const back = button(contacts, 'Back to directory');
    await page.setViewportSize({ width: 390, height: 844 });
    await opener.press('Shift+F10');
    const open = page.getByRole('menuitem', { name: 'Open contact' });
    await expect(open).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(opener).toBeFocused();
    await page.keyboard.press('Shift+F10');
    await page.keyboard.press('Enter');
    await expect(back).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(opener).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(back).toBeFocused();
    await expect(contacts).toContainText('Missing character');
    await button(contacts, 'Edit Missing character').press('Enter');
    const edit = dialog(page, 'Edit assignment');
    await edit.getByRole('combobox', { name: 'Character', exact: true }).press('m');
    await button(edit, 'Save assignment').press('Enter');
    await expect(contacts.getByText('Overlapping cast assignments', { exact: true })).toHaveCount(2);
    await button(contacts, 'Archive MIA').first().press('Enter');
    await expect(button(contacts, 'Archive MIA')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(back).toBeFocused();
    await expect(contacts).toContainText('No assignments yet.');
    for (const theme of ['light', 'dark']) {
      if (await page.locator('html').getAttribute('data-theme') !== theme) await command(page, 'Toggle light/dark theme');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await capture(page, info, 'mobile-detail-' + theme, '.contacts-shell');
      await back.press('Enter');
      await capture(page, info, 'mobile-directory-' + theme, '.contacts-shell');
      await opener.press('Enter');
    }
    await page.setViewportSize({ width: 1400, height: 900 });
    await button(page, 'Split right').press('Enter');
    await expect(page.locator('.contacts-shell:visible')).toHaveCount(2);
    await expect(page.locator('.contacts-detail:visible').getByRole('heading', { name: 'Alex Rivera' })).toHaveCount(2);
    editContacts(fixture.doc, writer, [['ctPeople', alex, 'workEmail', 'remote@example.test']]);
    for (const email of await page.locator('.contacts-detail:visible').getByRole('textbox', { name: /^Work email/ }).all()) {
      await expect(email).toHaveValue('remote@example.test');
    }
    for (const theme of ['light', 'dark']) {
      if (await page.locator('html').getAttribute('data-theme') !== theme) await command(page, 'Toggle light/dark theme');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await capture(page, info, 'split-' + theme, '.contacts-shell');
    }
  } finally { fixture.close(); }
});

test('CT5 CT16: optional picker Retry, stale comparison, selective copy and archived fallback', async ({ page }, info) => {
  const { projectId } = await shotProject(page);
  const fixture = await connect(page, projectId);
  try {
    const writer = { writer: 'qa-fixture', clock: 0 };
    const alex = addContactRecord(fixture.doc, writer, 'ctPeople', { displayName: 'Alex Rivera', workPhone: '+1 555 0102', workEmail: 'directory@example.test' });
    const schedule = createSchedule(fixture.doc, writer, 'Production', []);
    createShootDay(fixture.doc, writer, schedule, 'Stage', 'America/Toronto', undefined,
      { date: '2026-11-29', generalCall: { minute: 420, dayOffset: 0, fold: null } });
    const sheet = createCallSheet(fixture.doc, writer, projectSchedule(fixture.doc).days[0]);
    const call = { minute: 365, dayOffset: 0, fold: null };
    const row = addSheetRow(fixture.doc, writer, sheet, 'csRecipients', { displayName: 'Alex on sheet', phone: '555 0101', email: 'draft@example.test', call });
    const pattern = chunk('Recipient', 'No matching active contact.');
    await page.route(pattern, route => route.abort());
    await command(page, 'Open Call Sheets');
    await button(page.locator('.cs-shell:visible'), 'Stage').click();
    const draft = page.getByRole('region', { name: /^Call sheet draft/ });
    await button(draft, 'Alex on sheet').click();
    const phone = draft.getByLabel('Recipient phone');
    await expect(phone).toHaveValue('555 0101');
    await phone.fill('555 0100');
    await phone.press('Tab');
    await expect.poll(() => projectCallSheets(fixture.doc).sheets[0].recipients[0].phone).toBe('555 0100');
    await expect(button(draft, 'Retry')).toBeVisible();
    await page.unroute(pattern);
    await button(draft, 'Retry').press('Enter');
    await button(draft, 'Link contact').press('Enter');
    const compare = dialog(page, 'Compare copied contact details');
    await compare.getByRole('textbox', { name: /^Search contacts/ }).fill('unknown');
    await expect(compare).toContainText('No matching active contact.');
    await compare.getByRole('textbox', { name: /^Search contacts/ }).fill('Rivera');
    await compare.getByRole('combobox', { name: /^Contact/ }).press('a');
    const copyPhone = compare.getByLabel('Copy phone');
    await copyPhone.press('Space');
    await expect(copyPhone).toBeChecked();
    editContacts(fixture.doc, writer, [['ctPeople', alex, 'workPhone', '+1 555 0103']]);
    await expect(compare).toContainText('Directory: +1 555 0103');
    await expect(copyPhone).not.toBeChecked();
    editContacts(fixture.doc, writer, [['ctPeople', alex, 'workPhone', '+1 555 0102']]);
    await expect(compare).toContainText('Directory: +1 555 0102');
    await page.screenshot({ path: info.outputPath('comparison-value-returned.png') });
    await expect.soft(copyPhone, 'a cleared approval stays clear when the directory value returns').not.toBeChecked({ timeout: 1500 });
    editContacts(fixture.doc, writer, [['ctPeople', alex, 'workPhone', '+1 555 0103']]);
    await expect(compare).toContainText('Directory: +1 555 0103');
    await expect(copyPhone).not.toBeChecked();
    await expect(compare).toContainText('Draft: 555 0100');
    await copyPhone.press('Space');
    await capture(page, info, 'picker-comparison', '.contacts-dialog');
    await button(compare, 'Accept selected contact details').press('Enter');
    await expect(phone).toHaveValue('+1 555 0103');
    await expect(draft.getByLabel('Recipient email')).toHaveValue('draft@example.test');
    await expect.poll(() => projectCallSheets(fixture.doc).sheets[0].recipients[0])
      .toMatchObject({ id: row, contactId: alex, call, displayName: 'Alex on sheet' });
    await command(page, 'Open Contacts');
    await button(view(page), 'Alex Rivera').click();
    await button(view(page), 'Archive person').press('Enter');
    await expect(button(view(page), 'Restore person')).toBeVisible();
    await page.getByRole('main', { name: 'Workspace' }).getByRole('tab', { name: 'Stage', exact: true }).click();
    await expect(draft).toContainText('Contact archived');
    await expect(phone).toHaveValue('+1 555 0103');
    await expect(draft.getByLabel('Recipient email')).toHaveValue('draft@example.test');
    await expect.poll(() => projectCallSheets(fixture.doc).sheets[0].recipients[0])
      .toMatchObject({ id: row, contactId: alex, call });
  } finally { fixture.close(); }
});

test('CT17: held view, Retry and input isolation while opening beside the screenplay', async ({ page }, info) => {
  await shotProject(page);
  const script = page.locator('.pm-script:visible');
  const before = await script.innerText();
  await button(page, 'Split right').click();
  await expect(script).toHaveCount(2);
  await page.locator('.active-leaf .pm-script').getByText(/private action/).click();
  const pattern = chunk('View', 'contacts-shell');
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route(pattern, async route => { await pending; await route.abort(); }, { times: 1 });
  await command(page, 'Open Contacts');
  const loading = page.locator('.active-leaf [data-view-loading]');
  await expect(loading).toBeVisible();
  try {
    await page.evaluate(() => {
      for (const type of ['keydown', 'beforeinput', 'paste']) document.addEventListener(type, event => {
        if (event.target instanceof Element && event.target.closest('.pm-script')) document.body.dataset.qaContactLeak = event.type;
      }, { capture: true });
    });
    await page.keyboard.type('LEAK');
    await page.keyboard.insertText('PASTE');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Control+z');
    expect.soft(await page.locator('body').getAttribute('data-qa-contact-leak')).toBeNull();
    await expect.soft(script).toHaveText(before, { useInnerText: true });
  } finally { release(); }
  const retry = button(page, 'Retry');
  await expect(retry).toBeVisible();
  await page.screenshot({ path: info.outputPath('view-retry.png') });
  await retry.press('Enter');
  await expect(view(page)).toContainText('No contacts yet.');
  await expect(script).toHaveText(before, { useInnerText: true });
});

test('CT11: validation, archive error and filtered empty states leave the directory usable', async ({ page }, info) => {
  await shotProject(page);
  await command(page, 'Open Contacts');
  const contacts = view(page);
  const newPerson = button(contacts, 'New person');
  await newPerson.press('Enter');
  const form = dialog(page, 'New person');
  await form.getByLabel('Display name').fill('   ');
  await button(form, 'Create person').press('Enter');
  await expect(form.getByRole('alert')).toHaveText('Enter a display name.');
  await page.keyboard.press('Escape');
  await expect(newPerson).toBeFocused();
  await person(page, 'Alex Rivera');
  await button(contacts, 'Back to directory').press('Enter');
  const search = contacts.getByRole('searchbox', { name: /^Search people/ });
  await search.fill('No such person');
  await expect(contacts).toContainText('No people match these filters.');
  const archiveOpener = button(contacts, 'Private archive');
  await archiveOpener.press('Enter');
  const archive = dialog(page, 'Private Contacts archive');
  await archive.getByLabel('Contacts archive', { exact: true }).setInputFiles({
    name: 'invalid-contacts.json', mimeType: 'application/json', buffer: Buffer.from('{broken'),
  });
  await button(archive, 'Restore Contacts from archive').press('Enter');
  await expect(archive.getByRole('alert')).toContainText('invalid-contacts.json could not be restored.');
  await capture(page, info, 'archive-error', '.contacts-dialog');
  await page.keyboard.press('Escape');
  await expect(archiveOpener).toBeFocused();
  await expect(search).toHaveValue('No such person');
  await search.fill('');
  await expect(button(contacts, 'Alex Rivera')).toBeVisible();
});

test('CT11: desktop directory leaves enough space for the selected department filter label', async ({ page }, info) => {
  await shotProject(page);
  await command(page, 'Open Contacts');
  const department = view(page).getByRole('combobox', { name: 'Department', exact: true });
  await expect(department).toBeVisible();
  await page.screenshot({ path: info.outputPath('department-filter.png') });
  const widths = await department.evaluate((select: HTMLSelectElement) => {
    const probe = select.cloneNode(false) as HTMLSelectElement;
    probe.append(select.selectedOptions[0].cloneNode(true));
    Object.assign(probe.style, { position: 'absolute', visibility: 'hidden', width: 'max-content' });
    select.after(probe);
    const rendered = select.getBoundingClientRect().width;
    const intrinsic = probe.getBoundingClientRect().width;
    probe.remove();
    return { rendered, intrinsic };
  });
  expect(widths.rendered, 'native select width including label, padding and arrow').toBeGreaterThanOrEqual(widths.intrinsic);
});

test('CT11: split Contacts remains usable at native Chromium page zoom of 200%', async ({}, info) => {
  const profile = await mkdtemp(join(info.project.outputDir, 'native-zoom-profile-'));
  try {
    const context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium', viewport: null, args: ['--window-size=1400,900'],
      baseURL: info.project.use.baseURL, serviceWorkers: 'block',
    });
    try {
      const page = context.pages()[0];
      await shotProject(page);
      await command(page, 'Open Contacts');
      await person(page, 'Alex Rivera');
      await button(page, 'Split right').click();
      await expect(page.locator('.contacts-shell:visible')).toHaveCount(2);
      const initialDpr = await page.evaluate(() => devicePixelRatio);
      const settings = await context.newPage();
      await settings.goto('chrome://settings/appearance');
      await settings.getByRole('combobox', { name: 'Page zoom', exact: true }).selectOption({ label: '200%' });
      await settings.close();
      await page.bringToFront();
      await expect.poll(() => page.evaluate(() => devicePixelRatio)).toBe(initialDpr * 2);
      for (const theme of ['light', 'dark']) {
        if (await page.locator('html').getAttribute('data-theme') !== theme) await command(page, 'Toggle light/dark theme');
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        const screenshot = info.outputPath('native-zoom-' + theme + '.png');
        const cdp = await context.newCDPSession(page);
        // Playwright's viewport screenshot clips the native-zoomed Chromium window.
        const { data } = await cdp.send('Page.captureScreenshot', { captureBeyondViewport: false });
        await cdp.detach();
        mkdirSync(dirname(screenshot), { recursive: true });
        writeFileSync(screenshot, Buffer.from(data, 'base64'));
        await scan(page, 'native-zoom-' + theme, '.contacts-shell');
        const shells = page.locator('.contacts-shell:visible');
        await expect(shells).toHaveCount(2);
        for (const shell of await shells.all()) {
          expect.soft(await shell.evaluate(node => node.scrollWidth - node.clientWidth), theme + ' zoom horizontal overflow').toBeLessThanOrEqual(1);
          const back = button(shell, 'Back to directory');
          const opener = button(shell, 'Alex Rivera');
          await back.press('Enter');
          await opener.press('Enter');
          await expect(back).toBeFocused();
          await page.keyboard.press('Enter');
          await expect(opener).toBeVisible();
          const focused = await page.evaluate(() => {
            const element = document.activeElement;
            return element?.getAttribute('aria-label') ?? element?.textContent?.trim().slice(0, 60);
          });
          await expect.soft(opener, theme + ' return focus landed on ' + focused).toBeFocused({ timeout: 1500 });
          await opener.press('Enter');
          await expect(back).toBeFocused();
        }
      }
    } finally { await context.close(); }
  } finally { await rm(profile, { recursive: true, force: true }); }
});
