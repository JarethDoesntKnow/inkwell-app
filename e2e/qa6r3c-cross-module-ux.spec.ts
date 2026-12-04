import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { HocuspocusProvider } from '@hocuspocus/provider';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { addSheetRow, createCallSheet } from '@inkwell/shared/modules/call-sheets';
import { addContactRecord } from '@inkwell/shared/modules/contacts';
import { createSchedule, createShootDay, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';
import { createShot, shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block' });

const shotDir = resolve(process.env.E2E_OUT || 'test-results/artifacts', 'qa6r3c-screenshots');
const btn = (scope: Page | Locator, name: string | RegExp) => scope.getByRole('button', { name, exact: typeof name === 'string' });
const dlg = (page: Page, name: string | RegExp) => page.getByRole('dialog', { name, exact: typeof name === 'string' });

async function saveShot(page: Page, name: string) {
  mkdirSync(shotDir, { recursive: true });
  await page.screenshot({ path: resolve(shotDir, name + '.png'), animations: 'disabled' });
}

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

async function scan(page: Page, name: string, scope: string) {
  const { violations } = await new AxeBuilder({ page }).include(scope)
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(violations.map(({ id, impact, nodes }) => ({ id, impact, targets: nodes.map(n => n.target) })), name).toEqual([]);
}

async function connect(page: Page, projectId: string) {
  const cookie = (await page.context().cookies()).find(row => row.name === 'inkwell_session')!;
  const doc = new Y.Doc();
  const provider = new HocuspocusProvider({
    name: 'project:' + projectId,
    url: 'ws://localhost:' + process.env.E2E_PORT + '/collab',
    token: cookie.value + ':0',
    document: doc,
    WebSocketPolyfill: WebSocket,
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

test('Cross-module smoke: ModalFrame, menus, Escape, focus restore and aria-disabled in Breakdown, Shot List, Storyboard, Schedule, Call Sheets, Export & Title Page', async ({ page }) => {
  const { projectId, docId } = await shotProject(page,
    'INT. STUDIO - DAY\n\nprivate action\n\nMAYA\nReady on set.\n\nEXT. ROOFTOP - NIGHT\n\nWind howls.\n');
  const peer = await connect(page, projectId);
  try {
    // --- 1. Export & Title Page round-trip + Tab trap + Escape ---
    await command(page, 'Export / print');
    const exportDlg = dlg(page, 'Export');
    await expect(exportDlg).toBeVisible();
    await exportDlg.getByRole('radio', { name: /PDF/ }).click();
    const notesCheck = exportDlg.getByRole('checkbox', { name: /PDF with notes/ });
    await notesCheck.check();
    await exportDlg.getByLabel(/Watermark recipients/).fill('QA Reviewer');
    await exportDlg.getByLabel(/Password to open/).fill('secret-pw-123');

    // Verify Tab stays trapped inside Export dialog
    for (let i = 0; i < 20; i++) {
      await page.keyboard.press('Tab');
      const inDlg = await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'));
      expect(inDlg, `Tab step ${i + 1} escaped Export modal`).toBe(true);
    }

    await scan(page, 'export-modal-default', '[role="dialog"]');
    await saveShot(page, 'smoke-export-default');

    const editTitleBtn = btn(exportDlg, 'Edit title page…');
    await editTitleBtn.click();
    const tpDlg = dlg(page, 'Title page');
    await expect(tpDlg).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(tpDlg).toHaveCount(0);
    await expect(exportDlg).toBeVisible();
    await expect(editTitleBtn).toBeFocused();
    await expect(notesCheck).toBeChecked();
    await expect(exportDlg.getByLabel(/Watermark recipients/)).toHaveValue('QA Reviewer');
    await expect(exportDlg.getByLabel(/Password to open/)).toHaveValue('secret-pw-123');

    // Escape from Export returns focus to the screenplay
    await page.keyboard.press('Escape');
    await expect(exportDlg).toHaveCount(0);
    await expect(page.locator('.pm-script:visible')).toBeFocused();

    // --- 2. Breakdown: Breakdown tagger dialog -> Escape returns focus to screenplay + Breakdown sheets view ---
    const script = page.locator('.pm-script:visible');
    await script.getByText('private action').click();
    for (let i = 0; i < 6; i++) await page.keyboard.press('Shift+ArrowLeft');
    await page.keyboard.press('Control+Shift+g');
    const tagDialog = dlg(page, 'Breakdown tagger');
    await expect(tagDialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(tagDialog).toHaveCount(0);
    await expect(script).toBeFocused();

    await page.keyboard.press('Control+Alt+k');
    await expect(page.locator('.breakdown:visible')).toBeVisible();
    await scan(page, 'breakdown-light', '.active-leaf');

    // --- 3. Shot List: create shot, 44px checkboxes, Share modal Escape ---
    await page.getByRole('tab', { name: /Coverage/ }).first().click();
    await createShot(page, 'Shot One');
    const shotToolbar = page.locator('.shot-toolbar:visible');
    await expect(shotToolbar).toBeVisible();
    const shotFilterCheck = page.locator('.shot-filters label.check').first();
    if (await shotFilterCheck.count()) {
      await expect.poll(() => shotFilterCheck.evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
    }
    const shotShareBtn = btn(shotToolbar, 'Manage share links');
    await shotShareBtn.click();
    const shotShareDlg = dlg(page, /Share/i);
    await expect(shotShareDlg).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(shotShareDlg).toHaveCount(0);
    await expect(shotShareBtn).toBeFocused();
    await scan(page, 'shot-list-light', '.active-leaf');

    // --- 4. Storyboard: Preview modal Previous/Next aria-disabled focus retention, PDF modal Escape ---
    await command(page, 'Open Storyboard');
    const sb = page.locator('.active-leaf');
    const addFrameBtn = sb.getByRole('button', { name: 'Add blank frame', exact: true }).first();
    await expect(addFrameBtn).toBeVisible();
    await addFrameBtn.click();
    await addFrameBtn.click();
    const previewOpener = sb.getByRole('button', { name: 'Preview', exact: true }).first();
    await expect(previewOpener).toBeVisible();
    await previewOpener.click();
    const prevDlg = dlg(page, /Preview/);
    await expect(prevDlg).toBeVisible();
    const prevBtn = btn(prevDlg, 'Previous frame');
    const nextBtn = btn(prevDlg, 'Next frame');
    await nextBtn.focus();
    for (let i = 0; i < 4; i++) {
      if (await nextBtn.getAttribute('aria-disabled') === 'true') break;
      await page.keyboard.press('Enter');
    }
    await expect(nextBtn).toHaveAttribute('aria-disabled', 'true');
    await expect(nextBtn).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(prevDlg).toBeVisible();
    await prevBtn.focus();
    for (let i = 0; i < 4; i++) {
      if (await prevBtn.getAttribute('aria-disabled') === 'true') break;
      await page.keyboard.press('Enter');
    }
    await expect(prevBtn).toHaveAttribute('aria-disabled', 'true');
    await expect(prevBtn).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(prevDlg).toHaveCount(0);
    await expect(previewOpener).toBeFocused();

    const sbPdfBtn = btn(sb, 'Export PDF');
    await sbPdfBtn.click();
    const sbPdfDlg = dlg(page, /Export storyboard PDF|Export PDF/i);
    await expect(sbPdfDlg).toBeVisible();
    const sbCheck = sbPdfDlg.locator('label.check').first();
    if (await sbCheck.count()) {
      await expect.poll(() => sbCheck.evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
    }
    await page.keyboard.press('Escape');
    await expect(sbPdfDlg).toHaveCount(0);
    await expect(sbPdfBtn).toBeFocused();
    await scan(page, 'storyboard-light', '.active-leaf');

    // --- 5. Shooting Schedule: Move before/after label-in-name + modal Escape ---
    const w = { writer: 'r3-smoke', clock: 0 };
    const schedId = createSchedule(peer.doc, w, 'Smoke Schedule', [docId]);
    const dayId = createShootDay(peer.doc, w, schedId, 'Smoke Day 1', 'America/Toronto', undefined, { date: '2026-12-20' });
    await peer.flush();
    await command(page, 'Open Shooting Schedule');
    const sched = page.locator('.active-leaf .schedule-view');
    await expect(sched).toBeVisible();
    const schedSceneBtns = sched.getByRole('button', { name: /^Schedule scene/ });
    const count = await schedSceneBtns.count();
    for (let i = 0; i < Math.min(2, count); i++) {
      await schedSceneBtns.first().click();
      const schedDlg = page.getByRole('dialog').last();
      await schedDlg.getByRole('combobox', { name: 'Destination' }).selectOption(dayId);
      await schedDlg.locator('button.primary').click();
      await expect(schedDlg).toHaveCount(0);
    }
    const moveBeforeBtn = sched.getByRole('button', { name: /^Move before previous strip:/ }).first();
    await expect(moveBeforeBtn).toBeVisible();
    await expect(moveBeforeBtn).toHaveText('Move before');
    const moveAfterBtn = sched.getByRole('button', { name: /^Move after next strip:/ }).first();
    await expect(moveAfterBtn).toBeVisible();
    await expect(moveAfterBtn).toHaveText('Move after');

    const newDayBtn = btn(sched, 'Add shoot day');
    await newDayBtn.click();
    const newDayDlg = page.getByRole('dialog').last();
    await expect(newDayDlg).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(newDayDlg).toHaveCount(0);
    await expect(newDayBtn).toBeFocused();
    await scan(page, 'schedule-light', '.active-leaf .schedule-view');

    // --- 6. Call Sheets: Manual weather dialog Escape + focus restore ---
    const day = projectSchedule(peer.doc).days.find(d => d.id === dayId)!;
    const sheetId = createCallSheet(peer.doc, w, day);
    addSheetRow(peer.doc, w, sheetId, 'csRecipients', { displayName: 'Jordan', job: 'AD' });
    await peer.flush();
    await command(page, 'Open Call Sheets');
    await page.locator('.active-leaf .cs-shell').getByRole('button', { name: 'Smoke Day 1', exact: true }).click();
    const draft = page.getByRole('region', { name: /^Call sheet draft/ });
    const weatherBtn = btn(draft, 'Manual weather details…');
    await weatherBtn.click();
    const weatherDlg = dlg(page, 'Manual weather details');
    await expect(weatherDlg).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(weatherDlg).toHaveCount(0);
    await expect(weatherBtn).toBeFocused();
    await scan(page, 'callsheets-smoke-light', '.active-leaf .cs-shell');
  } finally {
    peer.close();
  }
});

test('CT2 CT4 CT11 CT17: keyboard-only multi-role/overlap/reconcile, split pane Escape, 390px, 200% zoom, both themes, lazy Recipient doorway Retry, axe & screenshots', async ({ page }) => {
  const { projectId } = await shotProject(page, 'INT. STAGE - DAY\n\nprivate action\n\nMAYA\nHello.\n\nALEX\nWorld.\n');
  const peer = await connect(page, projectId);
  try {
    const w = { writer: 'r3-ux', clock: 0 };
    peer.doc.getMap('characters').set('MAYA', { id: 'char-maya-1', name: 'MAYA', actor: 'Original Maya Actor' });
    peer.doc.getMap('characters').set('MAYA-ALT', { id: 'char-maya-2', name: 'MAYA', actor: '' });
    peer.doc.getMap('characters').set('ALEX', { id: 'char-alex-1', name: 'ALEX', actor: '' });

    const deptId = addContactRecord(peer.doc, w, 'ctDepartments', { name: 'Camera' });
    const personId = addContactRecord(peer.doc, w, 'ctPeople', { displayName: 'Riley Chen', workPhone: '+1-555-7777', workEmail: 'riley@example.test' });
    addContactRecord(peer.doc, w, 'ctCasting', { personId, characterId: 'char-maya-1', kind: 'principal', startDate: '2026-12-01', endDate: '2026-12-10' });
    addContactRecord(peer.doc, w, 'ctCasting', { personId, characterId: 'char-alex-1', kind: 'voice', startDate: '2026-12-05', endDate: '2026-12-15' });
    addContactRecord(peer.doc, w, 'ctCasting', { personId, characterId: 'missing-char-id', kind: 'double', startDate: null, endDate: null });
    addContactRecord(peer.doc, w, 'ctCrew', { personId, departmentId: deptId, job: 'Camera Op' });

    const schedId = createSchedule(peer.doc, w, 'Schedule', []);
    createShootDay(peer.doc, w, schedId, 'Day 1', 'America/Toronto', undefined, { date: '2026-12-10' });
    const day = projectSchedule(peer.doc).days[0];
    const sheetId = createCallSheet(peer.doc, w, day);
    addSheetRow(peer.doc, w, sheetId, 'csRecipients', { displayName: 'Riley Chen', job: 'Camera Op' });
    await peer.flush();

    // --- 1. CT17: Block Contacts Recipient picker chunk inside Call Sheets -> Call Sheets stays usable & Retry loads picker ---
    const recipientChunk = chunk('Recipient', 'Compare copied contact details');
    await page.route(recipientChunk, route => route.abort());
    await command(page, 'Open Call Sheets');
    await page.locator('.active-leaf .cs-shell').getByRole('button', { name: 'Day 1', exact: true }).click();
    const draft = page.getByRole('region', { name: /^Call sheet draft/ });
    await draft.getByRole('button', { name: /^Riley Chen/ }).click();
    const pickerRetry = draft.getByRole('button', { name: 'Retry', exact: true });
    await expect(pickerRetry).toBeVisible();
    await scan(page, 'callsheets-recipient-picker-retry', '.active-leaf .cs-shell');
    await page.unroute(recipientChunk);
    await pickerRetry.focus();
    await page.keyboard.press('Enter');
    await expect(btn(draft, 'Link contact')).toBeVisible();

    // --- 2. Split pane: Script on left, Contacts on right -> modal & Shift+F10 Escape stay in right pane! ---
    await page.getByRole('tab', { name: /Coverage/ }).first().click();
    await command(page, 'Split current tab to the right');
    await command(page, 'Open Contacts');
    const contacts = page.locator('.active-leaf .contacts-shell');
    await expect(contacts).toBeVisible();

    const rileyRow = contacts.locator('.contacts-list').getByRole('button', { name: 'Riley Chen', exact: true });
    await rileyRow.focus();
    await page.keyboard.press('Shift+F10');
    const ctxMenu = page.getByRole('menu', { name: 'Contact actions' });
    await expect(ctxMenu).toBeVisible();
    await expect(ctxMenu.getByRole('menuitem', { name: 'Open contact' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(ctxMenu).toHaveCount(0);
    await expect(rileyRow).toBeFocused();

    const newPersonBtn = btn(contacts, 'New person');
    await newPersonBtn.focus();
    await page.keyboard.press('Enter');
    const newPersonDlg = dlg(page, 'New person');
    await expect(newPersonDlg).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(newPersonDlg).toHaveCount(0);
    await expect(newPersonBtn).toBeFocused();

    await saveShot(page, 'contacts-split-pane-dark');
    await scan(page, 'contacts-split-dark', '.active-leaf');

    // --- 3. CT2 & CT4 keyboard-only: multi-role, overlap warning, missing character relink, legacy actor reconcile ---
    const legacySummary = contacts.locator('summary', { hasText: 'Characters and legacy actor text' });
    await legacySummary.focus();
    await page.keyboard.press('Enter');
    const reconcileBtn = btn(contacts, 'Reconcile MAYA');
    await expect(reconcileBtn).toBeVisible();
    await reconcileBtn.focus();
    await page.keyboard.press('Enter');
    const castDlg = dlg(page, 'Assign cast');
    await expect(castDlg).toContainText('Legacy actor text: Original Maya Actor.');
    const charOptions = await castDlg.getByRole('combobox', { name: 'Character', exact: true }).locator('option').allTextContents();
    expect(charOptions.filter(t => t.startsWith('MAYA')).every(t => t.includes('·'))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(castDlg).toHaveCount(0);

    await rileyRow.focus();
    await page.keyboard.press('Enter');
    await expect(btn(contacts, 'Back to directory')).toBeFocused();
    await expect(contacts).toContainText('MAYA');
    await expect(contacts).toContainText('ALEX');
    await expect(contacts).toContainText('Camera Op · Camera');
    await expect(contacts).toContainText('Missing character');

    const editMissingBtn = btn(contacts, 'Edit Missing character');
    await editMissingBtn.focus();
    await page.keyboard.press('Enter');
    const editAssignDlg = dlg(page, 'Edit assignment');
    await editAssignDlg.getByRole('combobox', { name: 'Character', exact: true }).selectOption('char-maya-2');
    await btn(editAssignDlg, 'Save assignment').focus();
    await page.keyboard.press('Enter');
    await expect(editAssignDlg).toHaveCount(0);
    await expect(contacts).not.toContainText('Missing character');
    expect(peer.doc.getMap('characters').get('MAYA')).toMatchObject({ actor: 'Original Maya Actor' });

    // --- 4. Close the left split pane so Contacts is full-width for 390px & 200% zoom checks ---
    const inactiveLeaves = page.locator('.leaf:not(.active-leaf)');
    while (await inactiveLeaves.count() > 0) {
      const closeBtn = inactiveLeaves.first().locator('.tab-close').first();
      if (await closeBtn.count() === 0) break;
      await closeBtn.click();
    }
    await expect(page.locator('.leaf')).toHaveCount(1);
    if (await contacts.count() === 0) {
      await command(page, 'Open Contacts');
      await expect(contacts).toBeVisible();
      await contacts.locator('.contacts-list').getByRole('button', { name: 'Riley Chen', exact: true }).click();
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await setTheme(page, 'dark');
    await saveShot(page, 'contacts-390px-detail-dark');
    await scan(page, 'contacts-390-detail-dark', '.active-leaf');
    const detailOverflow390 = await contacts.evaluate(el => el.scrollWidth - el.clientWidth);
    expect.soft(detailOverflow390, `Contacts detail 390px horizontal overflow: ${detailOverflow390}px`).toBeLessThanOrEqual(2);

    await btn(contacts, 'Back to directory').click();
    await saveShot(page, 'contacts-390px-dir-dark');
    await scan(page, 'contacts-390-dir-dark', '.active-leaf');
    const dirOverflow390 = await contacts.evaluate(el => el.scrollWidth - el.clientWidth);
    expect.soft(dirOverflow390, `Contacts directory 390px horizontal overflow: ${dirOverflow390}px`).toBeLessThanOrEqual(2);

    await setTheme(page, 'light');
    await saveShot(page, 'contacts-390px-dir-light');
    await scan(page, 'contacts-390-dir-light', '.active-leaf');

    // --- 5. 200% zoom simulation (640x360 effective CSS viewport = 1280x720 at 200% browser zoom) in both themes ---
    await page.setViewportSize({ width: 640, height: 360 });
    await setTheme(page, 'dark');
    await saveShot(page, 'contacts-200zoom-dark');
    await scan(page, 'contacts-200zoom-dark', '.active-leaf');
    await setTheme(page, 'light');
    await saveShot(page, 'contacts-200zoom-light');
    await scan(page, 'contacts-200zoom-light', '.active-leaf');
    const overflow200 = await contacts.evaluate(el => el.scrollWidth - el.clientWidth);
    expect.soft(overflow200, `Contacts 200% zoom horizontal overflow: ${overflow200}px`).toBeLessThanOrEqual(2);
  } finally {
    peer.close();
  }
});
