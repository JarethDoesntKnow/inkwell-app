import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { HocuspocusProvider } from '@hocuspocus/provider';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { addContactRecord } from '@inkwell/shared/modules/contacts';
import { shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block' });
const contactsView = (page: Page) => page.locator('.contacts-shell:visible').last();
const btn = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true });
const dlg = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });

async function command(page: Page, name: string) {
  await page.keyboard.press('Control+p');
  const palette = dlg(page, 'Command palette');
  await expect(palette.getByRole('combobox')).toBeFocused();
  await page.keyboard.type(name);
  await expect(palette.getByRole('option').filter({ hasText: name }).first()).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(palette).toHaveCount(0);
}

async function setTheme(page: Page, theme: 'light' | 'dark') {
  if (await page.locator('html').getAttribute('data-theme') !== theme) await command(page, 'Toggle light/dark theme');
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

async function connect(page: Page, projectId: string) {
  const cookie = (await page.context().cookies()).find(row => row.name === 'inkwell_session')!;
  const doc = new Y.Doc();
  const provider = new HocuspocusProvider({
    name: 'project:' + projectId, url: 'ws://localhost:' + process.env.E2E_PORT + '/collab',
    token: cookie.value + ':0', document: doc, WebSocketPolyfill: WebSocket,
  });
  await expect.poll(() => provider.isSynced).toBe(true);
  return {
    doc,
    async flush() { await expect.poll(() => provider.hasUnsyncedChanges).toBe(false); },
    close() { provider.destroy(); doc.destroy(); },
  };
}

function chunk(prefix: string, marker: string) {
  const assets = resolve(process.env.WEB_DIST ?? 'apps/web/dist', 'assets');
  const files = readdirSync(assets).filter(name => name.startsWith(prefix + '-') && name.endsWith('.js') &&
    readFileSync(resolve(assets, name), 'utf8').includes(marker));
  expect(files, `chunk ${prefix} with marker "${marker}"`).toHaveLength(1);
  return '**/assets/' + files[0] + '*';
}

async function scan(page: Page, name: string, scope: string) {
  const { violations } = await new AxeBuilder({ page }).include(scope)
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect.soft(violations.map(({ id, nodes }) => ({ id, targets: nodes.map(node => node.target) })), name).toEqual([]);
}

async function shot(page: Page, info: TestInfo, name: string) {
  await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' });
}

test('CT17 CT4: lazy-chunk Retry for Contacts sidebar panel, CharacterAction doorway, and Contacts View from Character', async ({ page }, info) => {
  const { projectId } = await shotProject(page, 'INT. ROOM - DAY\n\nprivate action\n\nMIA\nHello.\n');
  const peer = await connect(page, projectId);
  try {
    const writer = { writer: 'qa6r2c-lazy', clock: 0 };
    peer.doc.getMap('characters').set('MIA', { id: 'char-mia', name: 'MIA', actor: 'Legacy Performer Mia' });
    addContactRecord(peer.doc, writer, 'ctPeople', { displayName: 'Jordan Actor' });
    await peer.flush();

    // 1. Contacts sidebar panel lazy chunk failure + Retry + screenplay stays untouched
    const script = page.locator('.pm-script:visible');
    const beforeScript = await script.innerText();
    const panelPattern = chunk('Panel', 'Contacts sidebar');
    await page.route(panelPattern, route => route.abort());
    await page.getByRole('tab', { name: 'Contacts', exact: true }).click();
    const panelRetry = page.locator('aside').getByRole('button', { name: 'Retry', exact: true }).first();
    await expect(panelRetry).toBeVisible();
    await shot(page, info, 'lazy-panel-retry');
    await scan(page, 'lazy-panel-retry', 'aside');
    await page.unroute(panelPattern);
    await panelRetry.press('Enter');
    await expect(page.getByRole('region', { name: 'Contacts sidebar' }).getByRole('button', { name: 'Open Contacts' })).toBeVisible();
    await expect(script).toHaveText(beforeScript, { useInnerText: true });

    // 2. CharacterAction lazy chunk failure on Character entity page + Retry -> opens Assign cast pre-selected on MIA (CT4)
    const charActionPattern = chunk('CharacterAction', 'Assign cast for ');
    await page.route(charActionPattern, route => route.abort());
    await script.click();
    await page.getByRole('tab', { name: 'Links', exact: true }).click();
    await page.locator('aside').getByRole('button', { name: 'MIA', exact: true }).first().click();
    const entityRetry = page.locator('.active-leaf').getByRole('button', { name: 'Retry', exact: true });
    await expect(entityRetry).toBeVisible();
    await shot(page, info, 'lazy-character-action-retry');
    await page.unroute(charActionPattern);
    await entityRetry.press('Enter');
    const assignMia = page.getByRole('button', { name: 'Assign cast for MIA', exact: true });
    await expect(assignMia).toBeVisible();

    // 3. Clicking Assign cast for MIA triggers Contacts View lazy chunk -> fail -> Retry opens Assign cast dialog!
    const viewPattern = chunk('View', 'contacts-shell');
    await page.route(viewPattern, route => route.abort());
    await assignMia.press('Enter');
    const viewRetry = page.locator('.active-leaf').getByRole('button', { name: 'Retry', exact: true });
    await expect(viewRetry).toBeVisible();
    await shot(page, info, 'lazy-view-from-character-retry');
    await scan(page, 'lazy-view-retry-light', '.active-leaf');
    await page.unroute(viewPattern);
    await viewRetry.press('Enter');
    const castDlg = dlg(page, 'Assign cast');
    await expect(castDlg).toBeVisible();
    await expect(castDlg).toContainText('Legacy actor text: Legacy Performer Mia.');
    await expect(castDlg.getByRole('combobox', { name: 'Character', exact: true })).toHaveValue('char-mia');
    await castDlg.getByRole('combobox', { name: 'Person', exact: true }).selectOption({ index: 1 });
    await btn(castDlg, 'Reconcile and assign').press('Enter');
    await expect(castDlg).toHaveCount(0);
    // Verify legacy actor text on character remained untouched!
    expect(peer.doc.getMap('characters').get('MIA')).toMatchObject({ actor: 'Legacy Performer Mia' });
  } finally { peer.close(); }
});

test('CT11 CT2: keyboard-only workflow, archive/back focus fallback, touch target check, and dark-theme dialog axe sweep', async ({ page }, info) => {
  const { projectId } = await shotProject(page);
  const peer = await connect(page, projectId);
  try {
    const writer = { writer: 'qa6r2c-kbd', clock: 0 };
    const p1 = addContactRecord(peer.doc, writer, 'ctPeople', { displayName: 'Morgan Taylor', workPhone: '+1 555 0144' });
    addContactRecord(peer.doc, writer, 'ctPeople', { displayName: 'Samira Chen', workEmail: 'samira@example.test' });
    addContactRecord(peer.doc, writer, 'ctDepartments', { name: 'Grip' });
    // Create an unresolved assignment (missing person) so Unresolved assignments list is exercised
    addContactRecord(peer.doc, writer, 'ctCasting', { personId: 'deleted-person-id', characterId: 'missing-char', kind: 'stand-in', startDate: null, endDate: null });
    await peer.flush();

    await command(page, 'Open Contacts');
    const shell = contactsView(page);

    // Verify unresolved assignments are visible before any person is selected
    await setTheme(page, 'light');
    await expect(shell).toContainText('Unresolved assignments');
    await expect(shell).toContainText('Missing character');
    await expect(shell).toContainText('Missing person');
    await shot(page, info, 'unresolved-assignments-desktop');
    await scan(page, 'unresolved-assignments-light', '.contacts-shell');

    // Keyboard-only open Morgan Taylor, archive her (while Show archived is unchecked), click Back -> focus falls back to Search people
    const morganBtn = btn(shell, 'Morgan Taylor');
    await morganBtn.focus();
    await morganBtn.press('Enter');
    const backBtn = btn(shell, 'Back to directory');
    await expect(backBtn).toBeFocused();
    const archivePersonBtn = btn(shell, 'Archive person');
    await archivePersonBtn.focus();
    await archivePersonBtn.press('Enter');
    await expect(shell.getByRole('status').filter({ hasText: 'Contact archived' })).toBeVisible();
    await expect(btn(shell, 'Restore person')).toBeFocused();
    await backBtn.focus();
    await backBtn.press('Enter');
    // Opener button for Morgan Taylor is no longer in list because Show archived is off -> focus should fall back to Search people!
    await expect(shell.getByRole('searchbox', { name: /^Search people/ })).toBeFocused();

    // Check 44px touch target minimum height on primary interactive controls at 390px
    await page.setViewportSize({ width: 390, height: 844 });
    const touchReport = await shell.evaluate((root: HTMLElement) => {
      const results: { label: string; height: number }[] = [];
      for (const el of root.querySelectorAll<HTMLElement>('button, summary, label.contacts-flag, label:has(> input[type="checkbox"]), input[type="search"], select')) {
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        results.push({
          label: el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 40) ?? el.tagName,
          height: Math.round(rect.height),
        });
      }
      return results;
    });
    const undersized = touchReport.filter(item => item.height < 44);
    expect.soft(undersized, 'all visible Contacts controls at 390px should meet 44px touch target height').toEqual([]);

    // Dark theme check at 390px + open dialogs in dark theme
    await setTheme(page, 'dark');
    await shot(page, info, 'contacts-390-dark-directory');
    await scan(page, 'contacts-390-dark-directory', '.contacts-shell');

    // Open Samira Chen detail in dark mode at 390px and check Export dialog in dark mode
    await btn(shell, 'Samira Chen').press('Enter');
    await expect(backBtn).toBeFocused();
    await shot(page, info, 'contacts-390-dark-detail');
    await scan(page, 'contacts-390-dark-detail', '.contacts-shell');

    await btn(shell, 'Export directory').press('Enter');
    await shot(page, info, 'contacts-390-dark-export-dialog');
    await scan(page, 'contacts-390-dark-export-dialog', '.contacts-dialog');
    await page.keyboard.press('Escape');

    // Keep unused id reference
    expect(p1).toBeTruthy();
  } finally { peer.close(); }
});
