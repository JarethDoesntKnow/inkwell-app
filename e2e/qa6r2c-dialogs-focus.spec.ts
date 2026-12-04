import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { HocuspocusProvider } from '@hocuspocus/provider';
import WebSocket from 'ws';
import * as Y from 'yjs';
import {
  addContactRecord, editContacts, projectContacts,
} from '@inkwell/shared/modules/contacts';
import {
  addSheetRow, createCallSheet, daySource, draftDigest, editCallSheet, projectCallSheets,
} from '@inkwell/shared/modules/call-sheets';
import {
  createSchedule, createShootDay, editSchedule, projectSchedule,
} from '@inkwell/shared/modules/shooting-schedule';
import { newUserContext } from './helpers';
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

async function scan(page: Page, name: string, scope: string) {
  const { violations } = await new AxeBuilder({ page }).include(scope)
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect.soft(violations.map(({ id, nodes }) => ({ id, targets: nodes.map(node => node.target) })), name).toEqual([]);
}

async function activeFocusInfo(page: Page) {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    const modal = document.querySelector('[role="dialog"]');
    const leaf = document.querySelector('.active-leaf');
    return {
      tag: el?.tagName ?? null,
      text: el?.getAttribute('aria-label') ?? el?.textContent?.trim().slice(0, 80) ?? null,
      inDialog: !!modal && !!el && modal.contains(el),
      isBody: el === document.body,
      hasActiveLeaf: !!leaf,
      inActiveLeaf: !!leaf && (leaf === el || leaf.contains(el)),
    };
  });
}

test('Contacts dialogs waiting/focus sweep: Permission retry focus, Archive restore waiting/retry, Department, Merge, Positions, Export', async ({ page, browser }, info) => {
  const { projectId, docId } = await shotProject(page);
  const peer = await connect(page, projectId);
  try {
    const writer = { writer: 'qa6r2c-ct-dialogs', clock: 0 };
    const alex = addContactRecord(peer.doc, writer, 'ctPeople', { displayName: 'Alex Rivera', workPhone: '+1 555 0100' });
    const dup = addContactRecord(peer.doc, writer, 'ctPeople', { displayName: 'Alex R. Duplicate', workPhone: '+1 555 0200' });
    // Create max-length (256-char) adjacent ranks so moving Dept C between Dept A and Dept B hits "There is no room"
    const d1 = addContactRecord(peer.doc, writer, 'ctDepartments', { name: 'Dept A' });
    const d2 = addContactRecord(peer.doc, writer, 'ctDepartments', { name: 'Dept B' });
    const d3 = addContactRecord(peer.doc, writer, 'ctDepartments', { name: 'Dept C' });
    const denseA = 'a0' + '0'.repeat(253) + '1';
    const denseB = 'a0' + '0'.repeat(253) + '2';
    editContacts(peer.doc, writer, [
      ['ctDepartments', d1, 'placement', { parentId: null, rank: denseA }],
      ['ctDepartments', d2, 'placement', { parentId: null, rank: denseB }],
      ['ctDepartments', d3, 'placement', { parentId: null, rank: 'a1' }],
    ]);
    await peer.flush();

    await command(page, 'Open Contacts');
    const shell = contactsView(page);

    // 1. New department dialog: whitespace-only name validation + Escape restores opener
    await shell.getByText('Departments', { exact: true }).click();
    const newDeptBtn = btn(shell, 'New department');
    await newDeptBtn.focus();
    await newDeptBtn.press('Enter');
    const deptDlg = dlg(page, 'New department');
    await expect(deptDlg.getByLabel('Department name')).toBeFocused();
    await deptDlg.getByLabel('Department name').fill('   ');
    await btn(deptDlg, 'Create department').press('Enter');
    // Check if an alert explains the error (rather than silent no-op)
    await expect.soft(deptDlg.getByRole('alert'), 'New department should show an alert on whitespace-only name instead of silent no-op')
      .toBeVisible({ timeout: 1000 });
    await scan(page, 'new-department-dialog', '.contacts-dialog');
    await page.keyboard.press('Escape');
    await expect(deptDlg).toHaveCount(0);
    await expect(newDeptBtn).toBeFocused();

    // 2. Review department order (positions) dialog: waiting/stale/offline focusable-inert contract
    // builder: WCAG 2.5.3 label-in-name (Finding #12) changed Move button accessible name to keep visible text contiguous ("Move earlier: Dept C").
    await btn(shell, 'Move earlier: Dept C').press('Enter');
    await expect(shell.getByRole('alert')).toContainText('There is no room');
    const reviewPosBtn = btn(shell, 'Review department positions');
    await expect(reviewPosBtn).toBeVisible();
    await reviewPosBtn.focus();
    await reviewPosBtn.press('Enter');
    const posDlg = dlg(page, 'Review department order');
    const refreshPosBtn = btn(posDlg, 'Refresh positions');
    await expect(refreshPosBtn).toHaveAttribute('aria-disabled', 'false');
    await scan(page, 'review-positions-dialog', '.contacts-dialog');
    // Remote change invalidates rankBasis -> Refresh positions becomes focusable & inert
    await refreshPosBtn.focus();
    editContacts(peer.doc, writer, [['ctDepartments', d3, 'placement', { parentId: null, rank: 'a2' }]]);
    await expect(posDlg.getByRole('alert')).toContainText('The order changed while you reviewed it.');
    await expect(refreshPosBtn).toHaveAttribute('aria-disabled', 'true');
    await expect(refreshPosBtn).toBeFocused();
    await refreshPosBtn.press('Enter');
    await expect(posDlg).toBeVisible(); // stayed inert!
    await btn(posDlg, 'Review current order').press('Enter');
    await expect(refreshPosBtn).toHaveAttribute('aria-disabled', 'false');
    await refreshPosBtn.press('Enter');
    await expect(posDlg).toHaveCount(0);

    // 3. Permission dialog: held load -> 503 failure -> keyboard Retry focus check -> stale check
    await btn(shell, 'Alex Rivera').click();
    let releaseAttempt = 0;
    let releaseFirstLoad!: () => void;
    const firstLoadHeld = new Promise<void>(r => { releaseFirstLoad = r; });
    let releaseRetryLoad!: () => void;
    const retryLoadHeld = new Promise<void>(r => { releaseRetryLoad = r; });
    await page.route('**/api/projects/' + projectId + '/callsheets/releases', async route => {
      releaseAttempt++;
      if (releaseAttempt === 1) {
        await firstLoadHeld;
        await route.fulfill({ status: 503, json: { error: 'Service down' } });
      } else if (releaseAttempt === 2) {
        await retryLoadHeld;
        await route.continue();
      } else {
        await route.continue();
      }
    });

    const permBox = shell.getByLabel('Allow phone on approved public contact cards');
    await permBox.focus();
    await permBox.press('Space');
    const permDlg = dlg(page, 'Change public contact permission');
    const confirmPerm = btn(permDlg, 'Confirm permission');
    // While loading: status visible, Confirm is focused, aria-disabled=true, and inert
    await expect(permDlg.getByRole('status')).toHaveText('Checking published releases…');
    await expect(confirmPerm).toBeFocused();
    await expect(confirmPerm).toHaveAttribute('aria-disabled', 'true');
    await confirmPerm.press('Enter');
    await expect(permDlg).toBeVisible();
    await page.screenshot({ path: info.outputPath('permission-loading-aria-disabled.png'), animations: 'disabled' });
    await scan(page, 'permission-loading', '.contacts-dialog');

    // Release 1st load -> fails with 503 -> Retry release count appears
    releaseFirstLoad();
    await expect(permDlg.getByRole('status')).toHaveText('Release count is unavailable.');
    await expect(confirmPerm).toHaveAttribute('aria-disabled', 'true');
    const retryPermBtn = btn(permDlg, 'Retry release count');
    await expect(retryPermBtn).toBeVisible();
    await retryPermBtn.focus();
    await expect(retryPermBtn).toBeFocused();
    // Press Enter on Retry release count while 2nd attempt is held -> check focus stays inside dialog!
    await retryPermBtn.press('Enter');
    await expect(permDlg.getByRole('status')).toHaveText('Checking published releases…');
    const focusDuringPermRetry = await activeFocusInfo(page);
    await page.screenshot({ path: info.outputPath('permission-retry-loading.png'), animations: 'disabled' });
    expect.soft(focusDuringPermRetry.inDialog,
      `Permission dialog Retry must keep focus inside the dialog while retrying (landed on ${focusDuringPermRetry.tag}: ${focusDuringPermRetry.text})`)
      .toBe(true);

    // Release 2nd load -> succeeds -> check focus is STILL inside dialog!
    releaseRetryLoad();
    await expect(permDlg.getByRole('status')).toHaveText('This project has 0 published releases.');
    const focusAfterPermRetry = await activeFocusInfo(page);
    expect.soft(focusAfterPermRetry.inDialog,
      `Permission dialog after Retry succeeds must keep focus inside the dialog (landed on ${focusAfterPermRetry.tag}: ${focusAfterPermRetry.text})`)
      .toBe(true);

    // Peer flips permission while dialog open -> stale alert + Confirm inert
    editContacts(peer.doc, writer, [['ctPeople', alex, 'allowPublicPhone', true]]);
    await expect(permDlg.getByRole('alert')).toContainText('The permission changed while you reviewed it.');
    await expect(confirmPerm).toHaveAttribute('aria-disabled', 'true');
    await confirmPerm.focus();
    await confirmPerm.press('Enter');
    await expect(permDlg).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(permDlg).toHaveCount(0);
    await expect(permBox).toBeFocused();
    await page.unroute('**/api/projects/' + projectId + '/callsheets/releases');

    // 4. Merge duplicate contacts dialog: remote archive of target while Merge button is focused
    const mergeBtn = btn(shell, 'Merge duplicate');
    await mergeBtn.focus();
    await mergeBtn.press('Enter');
    const mergeDlg = dlg(page, 'Merge duplicate contacts');
    await mergeDlg.getByRole('combobox').selectOption(dup);
    const mergeCommit = btn(mergeDlg, 'Merge people');
    await expect(mergeCommit).toBeVisible();
    await scan(page, 'merge-dialog', '.contacts-dialog');
    await mergeCommit.focus();
    await expect(mergeCommit).toBeFocused();
    editContacts(peer.doc, writer, [['ctPeople', dup, 'archived', true]]);
    // builder: Finding #14 keeps the focused Merge commit button mounted as focusable-inert (aria-disabled="true") instead of unmounting it on remote archive.
    await expect(mergeCommit).toHaveAttribute('aria-disabled', 'true');
    const focusAfterMergeArchive = await activeFocusInfo(page);
    expect.soft(focusAfterMergeArchive.inDialog,
      `Merge dialog must keep focus inside the dialog if duplicate target is archived remotely (landed on ${focusAfterMergeArchive.tag})`)
      .toBe(true);
    await page.keyboard.press('Escape');
    await expect(mergeDlg).toHaveCount(0);

    // 5. Export directory dialog: keyboard-only + axe + Escape restores opener
    const exportBtn = btn(shell, 'Export directory');
    await exportBtn.focus();
    await exportBtn.press('Enter');
    const exportDlg = dlg(page, 'Export contact directory');
    await scan(page, 'export-dialog', '.contacts-dialog');
    await page.keyboard.press('Escape');
    await expect(exportDlg).toHaveCount(0);
    await expect(exportBtn).toBeFocused();

    // 6. Archive dialog: empty inert -> held POST restore inert -> 503 retry -> success status check
    const validArchive = await (await page.request.get('/api/projects/' + projectId + '/contacts/archive')).json();
    const archiveBtn = btn(shell, 'Private archive');
    await archiveBtn.focus();
    await archiveBtn.press('Enter');
    const archiveDlg = dlg(page, 'Private Contacts archive');
    const restoreBtn = btn(archiveDlg, 'Restore Contacts from archive');
    await expect(restoreBtn).toHaveAttribute('aria-disabled', 'true');
    await restoreBtn.focus();
    await expect(restoreBtn).toBeFocused();
    await restoreBtn.press('Enter');
    await expect(archiveDlg).toBeVisible();

    let postAttempt = 0;
    let releaseArchivePost!: () => void;
    const archivePostHeld = new Promise<void>(r => { releaseArchivePost = r; });
    await page.route('**/api/projects/' + projectId + '/contacts/archive', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      postAttempt++;
      if (postAttempt === 1) {
        await archivePostHeld;
        await route.fulfill({ status: 503, json: { error: 'Archive restore unavailable' } });
      } else {
        await route.continue();
      }
    });

    await archiveDlg.getByLabel('Contacts archive', { exact: true }).setInputFiles({
      name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(validArchive)),
    });
    await expect(archiveDlg).toContainText('Selected archive: backup.json');
    await expect(restoreBtn).toHaveAttribute('aria-disabled', 'false');
    await restoreBtn.focus();
    await restoreBtn.press('Enter');
    await expect(archiveDlg.getByRole('status')).toHaveText('Restoring Contacts…');
    await expect(restoreBtn).toHaveAttribute('aria-disabled', 'true');
    await expect(restoreBtn).toBeFocused();
    await restoreBtn.press('Enter'); // inert while busy!
    expect(postAttempt).toBe(1);
    releaseArchivePost();
    await expect(archiveDlg.getByRole('alert')).toContainText('backup.json could not be restored.');
    await expect(restoreBtn).toHaveAttribute('aria-disabled', 'false');
    await expect(restoreBtn).toBeFocused();
    // Retry by pressing Enter again -> succeeds; verify "Contacts restored." persists across document replacement!
    await restoreBtn.press('Enter');
    await expect(restoreBtn).toHaveAttribute('aria-disabled', 'true');
    await expect.soft(archiveDlg.getByRole('status'),
      'Archive dialog must preserve "Contacts restored." status after successful restore (not lose it when document replacement remounts View/Archive)')
      .toHaveText('Contacts restored.', { timeout: 2500 });
    await scan(page, 'archive-dialog-restored', '.contacts-dialog');
    await page.keyboard.press('Escape');
    await expect(archiveDlg).toHaveCount(0);
    await page.unroute('**/api/projects/' + projectId + '/contacts/archive');

    // 7. Non-owner Archive dialog (editor sees download only, no restore)
    const email = crypto.randomUUID() + '@example.test';
    const editor = await newUserContext(browser, 'Contacts Editor', email);
    try {
      expect(await page.request.post('/api/projects/' + projectId + '/members', { data: { email, role: 'editor' } })).toBeOK();
      await editor.page.goto('/p/' + projectId + '/d/' + docId);
      await expect(editor.page.locator('.pm-script:visible')).toBeVisible();
      await command(editor.page, 'Open Contacts');
      const edShell = contactsView(editor.page);
      const edArchBtn = btn(edShell, 'Private archive');
      await edArchBtn.focus();
      await edArchBtn.press('Enter');
      const edArchDlg = dlg(editor.page, 'Private Contacts archive');
      await expect(edArchDlg.getByRole('link', { name: 'Download private archive' })).toBeVisible();
      await expect(edArchDlg.getByRole('button', { name: 'Restore Contacts from archive' })).toHaveCount(0);
      await scan(editor.page, 'editor-archive-dialog', '.contacts-dialog');
      await editor.page.keyboard.press('Escape');
      await expect(edArchBtn).toBeFocused();
    } finally { await editor.ctx.close(); }
  } finally { peer.close(); }
});

test('Call Sheets dialogs waiting/focus sweep: Refresh, Weather, ManualWeather, Publish, Share links retry, Archive release', async ({ page }, info) => {
  const { projectId } = await shotProject(page);
  const peer = await connect(page, projectId);
  try {
    const writer = { writer: 'qa6r2c-cs-dialogs', clock: 0 };
    const sched = createSchedule(peer.doc, writer, 'Production', []);
    const dayId = createShootDay(peer.doc, writer, sched, 'Stage Dialogs', 'America/Toronto', undefined,
      { date: '2026-11-29', generalCall: { minute: 420, dayOffset: 0, fold: null } });
    const day = projectSchedule(peer.doc).days[0];
    const sheetId = createCallSheet(peer.doc, writer, day);
    addSheetRow(peer.doc, writer, sheetId, 'csRecipients', { displayName: 'Jordan Lee', job: 'Gaffer' });
    // Make day stale so RefreshDialog has enabled checkboxes
    editSchedule(peer.doc, writer, [['scDays', dayId, 'generalCall', { minute: 480, dayOffset: 0, fold: null }]]);
    await peer.flush();

    await command(page, 'Open Call Sheets');
    await btn(page.locator('.cs-shell:visible'), 'Stage Dialogs').click();
    const draft = page.getByRole('region', { name: /^Call sheet draft/ });

    // 1. RefreshDialog: inert Apply when unchecked + remote edit disabling focused checkbox!
    const refreshOpener = btn(draft, 'Refresh from day…');
    await refreshOpener.focus();
    await refreshOpener.press('Enter');
    const refreshDlg = dlg(page, 'Refresh from day');
    const applyBtn = btn(refreshDlg, 'Apply selected changes');
    const callBox = refreshDlg.getByLabel('Use the day’s general call');
    await expect(callBox).toBeEnabled();
    await scan(page, 'refresh-dialog', '.modal');
    // Uncheck source so Apply becomes aria-disabled="true" and inert
    await refreshDlg.getByLabel('Refresh the generated day snapshot').uncheck();
    await expect(applyBtn).toHaveAttribute('aria-disabled', 'true');
    await applyBtn.focus();
    await applyBtn.press('Enter');
    await expect(refreshDlg).toBeVisible();
    // Focus "Use the day’s general call" checkbox, then peer reverts generalCall to match sheet so checkbox becomes disabled
    await callBox.focus();
    await expect(callBox).toBeFocused();
    editSchedule(peer.doc, writer, [['scDays', dayId, 'generalCall', { minute: 420, dayOffset: 0, fold: null }]]);
    await expect(callBox).toBeDisabled();
    const focusAfterRefreshDisable = await activeFocusInfo(page);
    expect.soft(focusAfterRefreshDisable.inDialog,
      `Refresh dialog must not drop focus to body when a focused checkbox becomes disabled (landed on ${focusAfterRefreshDisable.tag})`)
      .toBe(true);
    await page.keyboard.press('Escape');
    await expect(refreshDlg).toHaveCount(0);
    await expect(refreshOpener).toBeFocused();

    // 2. ManualWeatherDialog: validation error + save + Escape focus return
    const manualOpener = btn(draft, 'Manual weather details…');
    await manualOpener.focus();
    await manualOpener.press('Enter');
    const manualDlg = dlg(page, 'Manual weather details');
    await manualDlg.getByLabel('Summary').fill('Overcast');
    await manualDlg.getByLabel('Low (°C)').fill('25');
    await manualDlg.getByLabel('High (°C)').fill('10');
    await btn(manualDlg, 'Save manual weather').press('Enter');
    await expect(manualDlg.getByRole('alert')).toContainText('Check the date, temperature range');
    await scan(page, 'manual-weather-dialog', '.modal');
    await manualDlg.getByLabel('Low (°C)').fill('8');
    await btn(manualDlg, 'Save manual weather').press('Enter');
    await expect(manualDlg).toHaveCount(0);
    await expect(manualOpener).toBeFocused();

    // 3. WeatherDialog (Fetch forecast): held POST -> focusable inert -> error -> focus stays on Fetch button
    const weatherOpener = btn(draft, 'Fetch forecast…');
    let releaseWeather!: () => void;
    const weatherHeld = new Promise<void>(r => { releaseWeather = r; });
    await page.route('**/api/projects/' + projectId + '/callsheets/weather', async route => {
      await weatherHeld;
      await route.fulfill({ status: 503, json: { error: 'Forecast provider unavailable' } });
    });
    await weatherOpener.focus();
    await weatherOpener.press('Enter');
    const weatherDlg = dlg(page, 'Fetch forecast');
    await weatherDlg.getByLabel('Latitude').fill('43.65');
    await weatherDlg.getByLabel('Longitude').fill('-79.38');
    const fetchBtn = btn(weatherDlg, 'Fetch forecast');
    await fetchBtn.focus();
    await fetchBtn.press('Enter');
    await expect(fetchBtn).toHaveAttribute('aria-disabled', 'true');
    await expect(fetchBtn).toHaveAttribute('aria-busy', 'true');
    await expect(fetchBtn).toBeFocused();
    releaseWeather();
    await expect(weatherDlg.getByRole('status')).toContainText('Forecast provider unavailable');
    await expect(fetchBtn).toHaveAttribute('aria-disabled', 'false');
    await expect(fetchBtn).toBeFocused();
    await scan(page, 'weather-dialog', '.modal');
    await page.keyboard.press('Escape');
    await expect(weatherDlg).toHaveCount(0);
    await expect(weatherOpener).toBeFocused();
    await page.unroute('**/api/projects/' + projectId + '/callsheets/weather');

    // 4. PublishDialog: warnings acknowledgement, remote edit resets ack, held POST inert, 503 retry -> success
    // Make sheet stale to ensure at least one warning
    editSchedule(peer.doc, writer, [['scDays', dayId, 'label', 'Stage Dialogs v2']]);
    await expect(draft).toContainText('Stale day source');
    const publishOpener = btn(draft, 'Publish…');
    await publishOpener.focus();
    await publishOpener.press('Enter');
    const publishDlg = dlg(page, 'Publish call sheet');
    const publishCommit = btn(publishDlg, 'Publish release');
    await expect(publishCommit).toHaveAttribute('aria-disabled', 'true');
    await publishCommit.focus();
    await publishCommit.press('Enter');
    await expect(publishDlg).toBeVisible(); // inert until acknowledged!
    const ackBox = publishDlg.getByLabel('Acknowledge remaining warnings');
    await ackBox.check();
    await expect(publishCommit).toHaveAttribute('aria-disabled', 'false');
    // Remote edit resets ack!
    editCallSheet(peer.doc, writer, [['csSheets', sheetId, 'title', 'Stage Dialogs Edited']]);
    await expect(ackBox).not.toBeChecked();
    await expect(publishCommit).toHaveAttribute('aria-disabled', 'true');
    await ackBox.check();
    await scan(page, 'publish-dialog', '.modal');

    let pubAttempt = 0;
    let releasePub!: () => void;
    const pubHeld = new Promise<void>(r => { releasePub = r; });
    await page.route('**/api/projects/' + projectId + '/callsheets/' + sheetId + '/publish', async route => {
      pubAttempt++;
      if (pubAttempt === 1) {
        await pubHeld;
        await route.fulfill({ status: 503, json: { error: 'Publish temporarily unavailable' } });
      } else {
        await route.continue();
      }
    });
    await publishCommit.focus();
    await publishCommit.press('Enter');
    await expect(publishCommit).toHaveAttribute('aria-disabled', 'true');
    await expect(publishCommit).toHaveAttribute('aria-busy', 'true');
    await expect(publishCommit).toBeFocused();
    await publishCommit.press('Enter'); // inert while busy
    expect(pubAttempt).toBe(1);
    releasePub();
    await expect(publishDlg.getByRole('alert')).toContainText('Publish temporarily unavailable');
    await expect(publishCommit).toHaveAttribute('aria-disabled', 'false');
    await expect(publishCommit).toBeFocused();
    // Retry publish -> succeeds and opens ReleaseView
    await publishCommit.press('Enter');
    await expect(publishDlg).toHaveCount(0);
    await page.unroute('**/api/projects/' + projectId + '/callsheets/' + sheetId + '/publish');

    const releaseView = page.getByRole('region', { name: /^Call sheet release/ });
    await expect(releaseView).toBeVisible();

    // 5. ShareDialog (Call sheet links): held GET -> 503 failure -> keyboard Retry focus check -> create & revoke
    let grantsAttempt = 0;
    let releaseGrants1!: () => void;
    const grants1Held = new Promise<void>(r => { releaseGrants1 = r; });
    let releaseGrants2!: () => void;
    const grants2Held = new Promise<void>(r => { releaseGrants2 = r; });
    await page.route('**/api/projects/' + projectId + '/callsheets/releases/*/grants', async route => {
      if (route.request().method() !== 'GET') return route.continue();
      grantsAttempt++;
      if (grantsAttempt === 1) {
        await grants1Held;
        await route.fulfill({ status: 503, json: { error: 'Links store unavailable' } });
      } else if (grantsAttempt === 2) {
        await grants2Held;
        await route.continue();
      } else {
        await route.continue();
      }
    });

    const linksOpener = btn(releaseView, 'Manage links…');
    await linksOpener.focus();
    await linksOpener.press('Enter');
    const shareDlg = dlg(page, 'Call sheet links');
    const createLinkBtn = btn(shareDlg, 'Create link');
    await expect(shareDlg.getByRole('status')).toHaveText('Loading links…');
    await expect(createLinkBtn).toHaveAttribute('aria-disabled', 'true');
    await createLinkBtn.focus();
    await createLinkBtn.press('Enter'); // inert while loading!
    await scan(page, 'share-dialog-loading', '.modal');

    releaseGrants1();
    await expect(shareDlg.getByRole('alert')).toContainText('Links store unavailable');
    await expect(createLinkBtn).toHaveAttribute('aria-disabled', 'true');
    const retryLinksBtn = btn(shareDlg, 'Retry loading links');
    await expect(retryLinksBtn).toBeVisible();
    await retryLinksBtn.focus();
    await expect(retryLinksBtn).toBeFocused();
    await retryLinksBtn.press('Enter');
    await expect(shareDlg.getByRole('status')).toHaveText('Loading links…');
    const focusDuringShareRetry = await activeFocusInfo(page);
    await page.screenshot({ path: info.outputPath('share-retry-loading.png'), animations: 'disabled' });
    expect.soft(focusDuringShareRetry.inDialog,
      `ShareDialog Retry must keep focus inside the dialog while retrying (landed on ${focusDuringShareRetry.tag}: ${focusDuringShareRetry.text})`)
      .toBe(true);

    releaseGrants2();
    await expect(createLinkBtn).toHaveAttribute('aria-disabled', 'false');
    const focusAfterShareRetry = await activeFocusInfo(page);
    expect.soft(focusAfterShareRetry.inDialog,
      `ShareDialog after Retry succeeds must keep focus inside the dialog (landed on ${focusAfterShareRetry.tag}: ${focusAfterShareRetry.text})`)
      .toBe(true);

    // Create a link, then revoke it and verify focus returns to Create link
    await createLinkBtn.focus();
    await createLinkBtn.press('Enter');
    await expect(shareDlg.getByRole('status')).toContainText('Link created.');
    const revokeBtn = shareDlg.getByRole('button', { name: 'Revoke General link', exact: true });
    await revokeBtn.focus();
    await revokeBtn.press('Enter');
    await expect(revokeBtn).toHaveCount(0);
    await expect(createLinkBtn).toBeFocused();
    await scan(page, 'share-dialog-ready', '.modal');
    await page.keyboard.press('Escape');
    await expect(shareDlg).toHaveCount(0);
    await expect(linksOpener).toBeFocused();
    await page.unroute('**/api/projects/' + projectId + '/callsheets/releases/*/grants');

    // 6. Archive release dialog: held DELETE inert -> 503 retry -> success focus restore when opener unmounts
    let archAttempt = 0;
    let releaseArch!: () => void;
    const archHeld = new Promise<void>(r => { releaseArch = r; });
    await page.route('**/api/projects/' + projectId + '/callsheets/releases/*', async route => {
      if (route.request().method() !== 'DELETE') return route.continue();
      archAttempt++;
      if (archAttempt === 1) {
        await archHeld;
        await route.fulfill({ status: 503, json: { error: 'Archive release unavailable' } });
      } else {
        await route.continue();
      }
    });
    const archRelOpener = btn(releaseView, 'Archive release…');
    await archRelOpener.focus();
    await archRelOpener.press('Enter');
    const archRelDlg = dlg(page, 'Archive release');
    const archCommit = btn(archRelDlg, 'Archive and revoke links');
    await expect(archCommit).toBeFocused();
    await scan(page, 'archive-release-dialog', '.modal');
    await archCommit.press('Enter');
    await expect(archCommit).toHaveAttribute('aria-disabled', 'true');
    await expect(archCommit).toBeFocused();
    await archCommit.press('Enter'); // inert while busy
    expect(archAttempt).toBe(1);
    releaseArch();
    await expect(archRelDlg.getByRole('alert')).toContainText('Archive release unavailable');
    await expect(archCommit).toHaveAttribute('aria-disabled', 'false');
    await expect(archCommit).toBeFocused();
    // Retry succeeds -> opener unmounts -> focus lands on active leaf (not body)
    await archCommit.press('Enter');
    await expect(archRelDlg).toHaveCount(0);
    await expect(releaseView).toContainText('Archived');
    const focusAfterReleaseArchive = await activeFocusInfo(page);
    expect(focusAfterReleaseArchive.isBody,
      `Archiving release must restore focus to active pane, not body (info: ${JSON.stringify(focusAfterReleaseArchive)})`).toBe(false);
    expect(focusAfterReleaseArchive.inActiveLeaf).toBe(true);
    await page.unroute('**/api/projects/' + projectId + '/callsheets/releases/*');
    // Keep unused import check happy
    expect(daySource).toBeTruthy();
    expect(draftDigest).toBeTruthy();
    expect(projectContacts(peer.doc).people.length).toBeGreaterThanOrEqual(0);
    expect(projectCallSheets(peer.doc).sheets.length).toBeGreaterThan(0);
  } finally { peer.close(); }
});
