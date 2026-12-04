import { mkdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { chromium, expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { HocuspocusProvider } from '@hocuspocus/provider';
import WebSocket from 'ws';
import * as Y from 'yjs';
import {
  addContactRecord, contactText, editContacts, moveDepartment, projectContacts,
} from '@inkwell/shared/modules/contacts';
import {
  addSheetRow, createCallSheet, editCallSheet, projectCallSheets, sheetText,
} from '@inkwell/shared/modules/call-sheets';
import {
  createSchedule, createShootDay, projectSchedule, scheduleNoteRoot,
} from '@inkwell/shared/modules/shooting-schedule';
import { createShot, shotProject } from './fixtures/shots';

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

async function scan(page: Page, name: string, scope: string) {
  const { violations } = await new AxeBuilder({ page }).include(scope)
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect.soft(violations.map(({ id, nodes }) => ({ id, targets: nodes.map(node => node.target) })), name).toEqual([]);
}

async function shot(page: Page, info: TestInfo, name: string) {
  await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' });
}

test('R1 fix 1 (CT11): Contacts filters wrap without overflow or clipped labels across widths, themes and long department names', async ({ page }, info) => {
  const { projectId } = await shotProject(page);
  const peer = await connect(page, projectId);
  try {
    const writer = { writer: 'qa6r2c-filters', clock: 0 };
    addContactRecord(peer.doc, writer, 'ctDepartments', { name: 'Sound' });
    addContactRecord(peer.doc, writer, 'ctDepartments', { name: 'Assistant Camera & Digital Imaging Technician Department' });
    addContactRecord(peer.doc, writer, 'ctDepartments', { name: 'SupercalifragilisticexpialidociousUnbrokenDepartmentLabelName' });
    addContactRecord(peer.doc, writer, 'ctPeople', { displayName: 'Alex Rivera', company: 'North Unit' });
    await peer.flush();

    await command(page, 'Open Contacts');
    const shell = contactsView(page);
    await expect(shell.getByRole('button', { name: 'Alex Rivera', exact: true })).toBeVisible();

    const checkFilters = async (tag: string, targetShell: Locator) => {
      const roles = targetShell.getByRole('combobox', { name: 'Roles', exact: true });
      const dept = targetShell.getByRole('combobox', { name: 'Department', exact: true });
      await expect(roles).toBeVisible();
      await expect(dept).toBeVisible();

      const metrics = await targetShell.evaluate((container: HTMLElement) => {
        const filters = container.querySelector('.contacts-filters') as HTMLElement;
        const selects = [...filters.querySelectorAll('select')] as HTMLSelectElement[];
        const dir = container.querySelector('.contacts-directory') as HTMLElement;
        return {
          shellOverflow: container.scrollWidth - container.clientWidth,
          dirOverflow: dir.scrollWidth - dir.clientWidth,
          flexWrap: getComputedStyle(filters).flexWrap,
          selectWidths: selects.map(s => {
            const probe = s.cloneNode(false) as HTMLSelectElement;
            probe.append(s.selectedOptions[0].cloneNode(true));
            Object.assign(probe.style, { position: 'absolute', visibility: 'hidden', width: 'max-content' });
            s.after(probe);
            const rendered = s.getBoundingClientRect().width;
            const intrinsic = probe.getBoundingClientRect().width;
            const rightClip = s.getBoundingClientRect().right - dir.getBoundingClientRect().right;
            probe.remove();
            return { label: s.selectedOptions[0].textContent, rendered, intrinsic, rightClip };
          }),
        };
      });
      expect(metrics.flexWrap, tag + ' flex-wrap').toBe('wrap');
      expect(metrics.shellOverflow, tag + ' shell horizontal overflow').toBeLessThanOrEqual(1);
      expect(metrics.dirOverflow, tag + ' directory horizontal overflow').toBeLessThanOrEqual(1);
      for (const s of metrics.selectWidths) {
        expect(s.rightClip, `${tag} ${s.label} right clip`).toBeLessThanOrEqual(2);
        if ((s.label?.length ?? 0) <= 20) {
          expect(s.rendered, `${tag} ${s.label} width`).toBeGreaterThanOrEqual(s.intrinsic - 1);
        }
      }
    };

    // Desktop 1400px with default "All departments"
    await setTheme(page, 'light');
    await checkFilters('desktop-default', shell);
    await shot(page, info, 'filters-desktop-default');
    await scan(page, 'filters-desktop-default', '.contacts-shell');

    // Select the long department name and re-check overflow
    await shell.getByRole('combobox', { name: 'Department', exact: true })
      .selectOption({ label: 'Assistant Camera & Digital Imaging Technician Department' });
    await checkFilters('desktop-long-dept', shell);
    await shot(page, info, 'filters-desktop-long-dept');

    // Select unbroken department name
    await shell.getByRole('combobox', { name: 'Department', exact: true })
      .selectOption({ label: 'SupercalifragilisticexpialidociousUnbrokenDepartmentLabelName' });
    await checkFilters('desktop-unbroken-dept', shell);

    // Reset to All departments and test split pane
    await shell.getByRole('combobox', { name: 'Department', exact: true }).selectOption('');
    await btn(page, 'Split right').click();
    await expect(page.locator('.contacts-shell:visible')).toHaveCount(2);
    for (const [i, pane] of (await page.locator('.contacts-shell:visible').all()).entries()) {
      await checkFilters('split-' + i, pane);
    }
    await shot(page, info, 'filters-split-desktop');

    // Test 390px mobile in both themes
    await page.setViewportSize({ width: 390, height: 844 });
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await checkFilters('mobile-390-' + theme, contactsView(page));
      await shot(page, info, 'filters-mobile-390-' + theme);
      await scan(page, 'filters-mobile-390-' + theme, '.contacts-shell');
    }
  } finally { peer.close(); }
});

test('R1 fix 2 (CT2 CT3 CT11): conflict warnings are understandable and actionable across Contacts registers', async ({ page }, info) => {
  const { projectId } = await shotProject(page);
  const peer = await connect(page, projectId);
  try {
    const wA = { writer: 'qa6r2c-alice', clock: 0 };
    const wB = { writer: 'qa6r2c-bob', clock: 0 };
    peer.doc.getMap('characters').set('MIA', { id: 'char-mia', name: 'MIA' });
    peer.doc.getMap('characters').set('BETH', { id: 'char-beth', name: 'BETH' });
    const deptId = addContactRecord(peer.doc, wA, 'ctDepartments', { name: 'Sound' });
    const dept2Id = addContactRecord(peer.doc, wA, 'ctDepartments', { name: 'Camera' });
    const personId = addContactRecord(peer.doc, wA, 'ctPeople', { displayName: 'Alex Rivera', workPhone: '+1 555 0100' });
    const crewId = addContactRecord(peer.doc, wA, 'ctCrew', { personId, departmentId: deptId, job: 'Mixer', startDate: null, endDate: null });
    const castId = addContactRecord(peer.doc, wA, 'ctCasting', { personId, characterId: 'char-mia', kind: 'principal', startDate: null, endDate: null });
    const removedDeptId = addContactRecord(peer.doc, wA, 'ctDepartments', { name: 'Stunts' });
    await peer.flush();

    // Fork two offline replicas from current state and create concurrent writes on every register
    const docA = new Y.Doc();
    const docB = new Y.Doc();
    const state = Y.encodeStateAsUpdate(peer.doc);
    Y.applyUpdate(docA, state);
    Y.applyUpdate(docB, state);
    const vecA = Y.encodeStateVector(docA);
    const vecB = Y.encodeStateVector(docB);

    // 1. Concurrent person workPhone conflict
    editContacts(docA, wA, [['ctPeople', personId, 'workPhone', '+1 555 0111']]);
    editContacts(docB, wB, [['ctPeople', personId, 'workPhone', '+1 555 0222']]);
    // 2. Concurrent department name + placement conflict
    editContacts(docA, wA, [['ctDepartments', deptId, 'name', 'Sound A']]);
    editContacts(docB, wB, [['ctDepartments', deptId, 'name', 'Sound B']]);
    moveDepartment(docA, wA, deptId, undefined);
    moveDepartment(docB, wB, deptId, dept2Id);
    // 3. Concurrent crew job conflict
    editContacts(docA, wA, [['ctCrew', crewId, 'job', 'Sound Mixer']]);
    editContacts(docB, wB, [['ctCrew', crewId, 'job', 'Production Mixer']]);
    // 4. Concurrent cast characterId conflict
    editContacts(docA, wA, [['ctCasting', castId, 'characterId', 'char-mia']]);
    editContacts(docB, wB, [['ctCasting', castId, 'characterId', 'char-beth']]);
    // 5. Hidden record conflict: department removed concurrently while its name has a concurrent conflict
    editContacts(docA, wA, [['ctDepartments', removedDeptId, 'exists', false], ['ctDepartments', removedDeptId, 'name', 'Stunts A']]);
    editContacts(docB, wB, [['ctDepartments', removedDeptId, 'name', 'Stunts B']]);

    Y.applyUpdate(peer.doc, Y.encodeStateAsUpdate(docA, vecA));
    Y.applyUpdate(peer.doc, Y.encodeStateAsUpdate(docB, vecB));
    docA.destroy();
    docB.destroy();
    await peer.flush();

    await command(page, 'Open Contacts');
    const shell = contactsView(page);
    await shell.getByText('Conflicting fields on unavailable records', { exact: true }).click();
    await shell.getByText('Departments', { exact: true }).click();
    await btn(shell, 'Alex Rivera').click();
    await shell.getByText('Field history and aliases', { exact: true }).click();
    await shot(page, info, 'contacts-conflicts-overview');
    await scan(page, 'contacts-conflicts-overview', '.contacts-shell');

    const detailText = await shell.locator('.contacts-detail').innerText();
    const headerText = await shell.locator('header').innerText();
    const deptText = await shell.locator('.contacts-departments').innerText();

    // Check 1: Are warning labels human-readable (not raw camelCase schema keys like workPhone / characterId)?
    expect.soft(detailText, 'person/assignment warnings should not expose raw camelCase schema keys like workPhone or characterId')
      .not.toMatch(/Conflicting (workPhone|characterId|displayName|allowPublicPhone|startDate|departmentId)/);

    // Check 2: Does hidden conflicts identify record type/name and offer an action (not just bare UUID)?
    expect.soft(headerText, 'hidden conflicts should identify the record kind/name rather than only a bare UUID')
      .toMatch(/Department|Stunts/i);

    // Check 3: Can a user resolve a live person field conflict by accepting the winning value without typing a dummy value?
    const phoneInput = shell.getByLabel('Work phone', { exact: true });
    const winningPhone = await phoneInput.inputValue();
    await phoneInput.focus();
    await phoneInput.blur();
    const resolveButtons = shell.locator('.contacts-detail').getByRole('button', { name: /resolve|keep|accept|use/i });
    expect.soft(await resolveButtons.count(), `person conflict on Work phone (${winningPhone}) should offer an action to keep/pick a version`).toBeGreaterThan(0);

    // Check 4: Can a user resolve a live assignment conflict via Edit assignment when keeping the winning value?
    const editCrewBtn = shell.locator('.contacts-detail').getByRole('button', { name: /^Edit / }).last();
    await editCrewBtn.click();
    const editDlg = dlg(page, 'Edit assignment');
    await btn(editDlg, 'Save assignment').click();
    await expect(editDlg).toHaveCount(0);
    const crewAfterSave = projectContacts(peer.doc).crew.find(r => r.id === crewId)!;
    expect.soft(crewAfterSave.warnings.some(w => w.includes('Conflicting')),
      'saving an assignment after reviewing the winning value should resolve its conflict warning').toBe(false);

    // Check 5: Can a user see conflicting values (history) for departments?
    expect.soft(deptText, 'department conflicts should show the conflicting alternatives or history').toMatch(/Sound A|Sound B/);
  } finally { peer.close(); }
});

test('R1 fix 3 (CT5 CT16): copy checkbox stays cleared after source change on recipient and public contact card', async ({ page }, info) => {
  const { projectId } = await shotProject(page);
  const peer = await connect(page, projectId);
  try {
    const writer = { writer: 'qa6r2c-copy', clock: 0 };
    const alex = addContactRecord(peer.doc, writer, 'ctPeople', {
      displayName: 'Alex Rivera', workPhone: '+1 555 0102', workEmail: 'alex@example.test',
      allowPublicPhone: true, allowPublicEmail: true,
    });
    const schedule = createSchedule(peer.doc, writer, 'Production', []);
    createShootDay(peer.doc, writer, schedule, 'Stage Copy', 'America/Toronto', undefined,
      { date: '2026-11-29', generalCall: { minute: 420, dayOffset: 0, fold: null } });
    const sheet = createCallSheet(peer.doc, writer, projectSchedule(peer.doc).days[0]);
    addSheetRow(peer.doc, writer, sheet, 'csRecipients', {
      displayName: 'Alex Sheet', phone: '555-OLD', email: 'old@example.test',
    });
    const pubId = addSheetRow(peer.doc, writer, sheet, 'csPublicContacts', {
      label: 'Prod Office', phone: '555-PUB-OLD', email: 'pub-old@example.test',
    });
    await peer.flush();

    await command(page, 'Open Call Sheets');
    await btn(page.locator('.cs-shell:visible'), 'Stage Copy').click();
    const draft = page.getByRole('region', { name: /^Call sheet draft/ });

    // Part A: Public production contact card compare dialog + permission flip + approval invalidation
    await btn(draft, 'Choose contact for card').click();
    const compare = dlg(page, 'Compare copied contact details');
    await compare.getByRole('combobox', { name: /^Contact/ }).selectOption(alex);
    const copyPhone = compare.getByLabel('Copy phone', { exact: true });
    await copyPhone.check();
    await expect(copyPhone).toBeChecked();

    // Flip allowPublicPhone true -> false -> true (value returns!)
    editContacts(peer.doc, writer, [['ctPeople', alex, 'allowPublicPhone', false]]);
    await expect(compare).toContainText('Directory: Blank');
    await expect(copyPhone).not.toBeChecked();
    editContacts(peer.doc, writer, [['ctPeople', alex, 'allowPublicPhone', true]]);
    await expect(compare).toContainText('Directory: +1 555 0102');
    await expect(copyPhone).not.toBeChecked();

    // Check Copy phone again, accept, then approve public card
    await copyPhone.check();
    await btn(compare, 'Accept selected contact details').click();
    await expect(compare).toHaveCount(0);
    const approveBox = draft.getByLabel('Approve these details for public links');
    await expect(approveBox).not.toBeChecked();
    await approveBox.check();
    await expect(approveBox).toBeChecked();

    // Peer edits public contact phone A -> B -> A -> approval must stay invalidated!
    editCallSheet(peer.doc, writer, [['csPublicContacts', pubId, 'phone', '+1 555 9999']]);
    await expect.poll(() => projectCallSheets(peer.doc).sheets[0].publicContacts[0].approved).toBe(false);
    editCallSheet(peer.doc, writer, [['csPublicContacts', pubId, 'phone', '+1 555 0102']]);
    await expect(approveBox).not.toBeChecked();

    // Part B: Recipient compare dialog: source change A -> B -> A clears checkbox
    await btn(draft, 'Alex Sheet').click();
    await btn(draft, 'Link contact').click();
    await compare.getByRole('combobox', { name: /^Contact/ }).selectOption(alex);
    await compare.getByLabel('Copy phone', { exact: true }).check();
    await expect(compare.getByLabel('Copy phone', { exact: true })).toBeChecked();
    editContacts(peer.doc, writer, [['ctPeople', alex, 'workPhone', '+1 555 0199']]);
    await expect(compare).toContainText('Directory: +1 555 0199');
    await expect(compare.getByLabel('Copy phone', { exact: true })).not.toBeChecked();
    editContacts(peer.doc, writer, [['ctPeople', alex, 'workPhone', '+1 555 0102']]);
    await expect(compare).toContainText('Directory: +1 555 0102');
    await expect(compare.getByLabel('Copy phone', { exact: true })).not.toBeChecked();

    // Focus Accept button, then peer archives the contact while Compare dialog is open
    const acceptBtn = btn(compare, 'Accept selected contact details');
    await acceptBtn.focus();
    await expect(acceptBtn).toBeFocused();
    editContacts(peer.doc, writer, [['ctPeople', alex, 'archived', true]]);
    // builder: Finding #14 keeps the focused primary commit button mounted as focusable-inert (aria-disabled="true") instead of unmounting it on remote archive.
    await expect(acceptBtn).toHaveAttribute('aria-disabled', 'true');
    await shot(page, info, 'compare-dialog-after-remote-archive');
    const activeInDialog = await page.evaluate(() => {
      const dialogEl = document.querySelector('[role="dialog"]');
      return {
        tag: document.activeElement?.tagName,
        inDialog: !!dialogEl && dialogEl.contains(document.activeElement),
        dialogText: dialogEl?.textContent ?? '',
      };
    });
    expect.soft(activeInDialog.inDialog, 'archiving selected contact while Compare dialog is open must keep focus inside the dialog (not drop to ' + activeInDialog.tag + ')').toBe(true);
    expect.soft(activeInDialog.dialogText, 'Compare dialog should explain that the selected contact was archived').toMatch(/archived|unavailable/i);
  } finally { peer.close(); }
});

test('R1 fix 4 (CT13): pane Undo undoes shared notes in gesture order across all five production modules', async ({ page }, info) => {
  const { projectId } = await shotProject(page);
  const peer = await connect(page, projectId);
  try {
    const writer = { writer: 'qa6r2c-undo', clock: 0 };
    const personId = addContactRecord(peer.doc, writer, 'ctPeople', { displayName: 'Undo Person', company: 'Co 1' });
    const schedId = createSchedule(peer.doc, writer, 'Undo Schedule', []);
    const dayId = createShootDay(peer.doc, writer, schedId, 'Undo Day 1', 'America/Toronto', undefined, { date: '2026-11-29' });
    const sheetId = createCallSheet(peer.doc, writer, projectSchedule(peer.doc).days[0]);
    await peer.flush();

    // 1. Contacts: edit Company -> edit Production notes -> pane Undo button undoes notes first, then Company
    await command(page, 'Open Contacts');
    const contacts = contactsView(page);
    await btn(contacts, 'Undo Person').click();
    const notesOnlyCheck = contacts.getByLabel('Production notes', { exact: true });
    const undoBtn = btn(contacts, 'Undo');
    await expect(undoBtn).toHaveAttribute('aria-disabled', 'true');
    // Typing ONLY in notes enables the Undo button
    await notesOnlyCheck.fill('First note');
    await expect.poll(() => peer.doc.getText(contactText(personId)).toString()).toBe('First note');
    await expect(undoBtn).toHaveAttribute('aria-disabled', 'false');
    await undoBtn.click();
    await expect(notesOnlyCheck).toHaveValue('');
    // Interleaved: Company -> Production notes -> Undo undoes notes before Company
    const company = contacts.getByLabel('Company', { exact: true });
    await company.fill('Co 2');
    await company.press('Tab');
    await expect(company).toHaveValue('Co 2');
    await notesOnlyCheck.fill('Interleaved contact note');
    await expect.poll(() => peer.doc.getText(contactText(personId)).toString()).toBe('Interleaved contact note');
    await undoBtn.click();
    await expect(notesOnlyCheck).toHaveValue('');
    await expect(company).toHaveValue('Co 2');
    await undoBtn.click();
    await expect(company).toHaveValue('Co 1');

    // 2. Call Sheets: edit Title -> edit Public notices -> edit Private notes -> pane Undo undoes in reverse order
    await command(page, 'Open Call Sheets');
    await btn(page.locator('.cs-shell:visible'), 'Undo Day 1').click();
    const cs = page.getByRole('region', { name: /^Call sheet draft/ });
    const csTitle = cs.getByLabel('Title', { exact: true });
    await csTitle.fill('Updated Sheet Title');
    await csTitle.press('Tab');
    const pubNotices = cs.getByLabel('Public notices', { exact: true });
    await pubNotices.fill('Public notice v1');
    await expect.poll(() => peer.doc.getText(sheetText(sheetId, 'notices')).toString()).toBe('Public notice v1');
    const privNotes = cs.getByLabel('Private production notes', { exact: true });
    await privNotes.fill('Private note v1');
    await expect.poll(() => peer.doc.getText(sheetText(sheetId, 'privateNotes')).toString()).toBe('Private note v1');
    await cs.getByRole('button', { name: 'Print draft', exact: true }).focus();
    await command(page, 'Undo');
    await expect(privNotes).toHaveValue('');
    await expect(pubNotices).toHaveValue('Public notice v1');
    await expect(csTitle).toHaveValue('Updated Sheet Title');
    await command(page, 'Undo');
    await expect(pubNotices).toHaveValue('');
    await expect(csTitle).toHaveValue('Updated Sheet Title');
    await command(page, 'Undo');
    await expect(csTitle).toHaveValue('Undo Day 1');

    // 3. Shooting Schedule: edit day label -> edit Day notes -> in-pane Undo schedule edit button undoes Day notes first
    await command(page, 'Open Shooting Schedule');
    const sched = page.locator('.schedule-view:visible');
    await sched.getByRole('button', { name: 'Edit day', exact: true }).click();
    const editDay = dlg(page, 'Edit shoot day');
    await editDay.getByLabel('Day label').fill('Undo Day Renamed');
    await btn(editDay, 'Save').click();
    await expect(editDay).toHaveCount(0);
    await sched.locator('.schedule-day button.schedule-select').first().click();
    const dayNotes = sched.getByLabel('Day notes', { exact: true });
    await expect(dayNotes).toBeVisible();
    await dayNotes.fill('Day note v1');
    await expect.poll(() => peer.doc.getText(scheduleNoteRoot(dayId)).toString()).toBe('Day note v1');
    await btn(sched, 'Undo schedule edit').click();
    await expect(dayNotes).toHaveValue('');
    await expect(sched).toContainText('Undo Day Renamed');
    await btn(sched, 'Undo schedule edit').click();
    await expect(sched).toContainText('Undo Day 1');

    // 4. Shot List: create shot -> edit Title -> edit Notes -> pane Undo undoes Notes before Title
    await page.getByRole('tab', { name: 'Coverage', exact: true }).click();
    await createShot(page, 'Shot 1');
    const shotInsp = page.getByRole('region', { name: 'Shot inspector' });
    const shotTitle = shotInsp.getByLabel('Title', { exact: true });
    await shotTitle.fill('Shot 1 Renamed');
    await shotTitle.press('Tab');
    await expect(shotTitle).toHaveValue('Shot 1 Renamed');
    const shotNotes = shotInsp.getByLabel('Notes', { exact: true });
    await shotNotes.fill('Shot note v1');
    await expect(shotNotes).toHaveValue('Shot note v1');
    await shotInsp.getByRole('button', { name: 'Storyboard', exact: true }).focus();
    await command(page, 'Undo');
    await expect(shotNotes).toHaveValue('');
    await expect(shotTitle).toHaveValue('Shot 1 Renamed');
    await command(page, 'Undo');
    await expect(shotTitle).toHaveValue('Shot 1');

    // 5. Storyboard: add blank frame -> edit Caption -> edit Alt -> pane Undo undoes Alt then Caption
    await btn(shotInsp, 'Storyboard').click();
    await expect(page.locator('.sb-view:visible').getByRole('heading', { level: 1 })).toBeVisible();
    const group = page.locator('article.sb-group').first();
    await group.getByRole('button', { name: 'Add blank frame' }).click();
    const frameInsp = page.getByRole('region', { name: 'Frame inspector' });
    const caption = frameInsp.getByLabel('Caption', { exact: true });
    await caption.fill('Caption v1');
    await expect(caption).toHaveValue('Caption v1');
    const alt = frameInsp.getByLabel('Image description (alt text)', { exact: true });
    await alt.fill('Alt v1');
    await expect(alt).toHaveValue('Alt v1');
    await frameInsp.getByRole('button', { name: 'Duplicate frame', exact: true }).focus();
    await command(page, 'Undo');
    await expect(alt).toHaveValue('');
    await expect(caption).toHaveValue('Caption v1');
    await command(page, 'Undo');
    await expect(caption).toHaveValue('');
    await shot(page, info, 'undo-storyboard-verified');
  } finally { peer.close(); }
});

test('R1 fix 1 (CT11): Contacts filters wrap cleanly at 200% native Chromium zoom', async ({}, info) => {
  const profile = await mkdtemp(join(info.project.outputDir, 'r2c-zoom-'));
  try {
    const context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium', viewport: null, args: ['--window-size=1400,900'],
      baseURL: info.project.use.baseURL, serviceWorkers: 'block',
    });
    try {
      const page = context.pages()[0];
      const { projectId } = await shotProject(page);
      const peer = await connect(page, projectId);
      try {
        const writer = { writer: 'qa6r2c-zoom', clock: 0 };
        addContactRecord(peer.doc, writer, 'ctDepartments', { name: 'Camera Department' });
        addContactRecord(peer.doc, writer, 'ctPeople', { displayName: 'Alex Rivera' });
        await peer.flush();
      } finally { peer.close(); }
      await command(page, 'Open Contacts');
      await btn(page, 'Split right').click();
      await expect(page.locator('.contacts-shell:visible')).toHaveCount(2);
      const initialDpr = await page.evaluate(() => devicePixelRatio);
      const settings = await context.newPage();
      await settings.goto('chrome://settings/appearance');
      await settings.getByRole('combobox', { name: 'Page zoom', exact: true }).selectOption({ label: '200%' });
      await settings.close();
      await page.bringToFront();
      await expect.poll(() => page.evaluate(() => devicePixelRatio)).toBe(initialDpr * 2);

      for (const theme of ['light', 'dark'] as const) {
        await setTheme(page, theme);
        const screenshot = info.outputPath('filters-zoom-200-' + theme + '.png');
        const cdp = await context.newCDPSession(page);
        const { data } = await cdp.send('Page.captureScreenshot', { captureBeyondViewport: false });
        await cdp.detach();
        mkdirSync(dirname(screenshot), { recursive: true });
        writeFileSync(screenshot, Buffer.from(data, 'base64'));
        await scan(page, 'zoom-200-' + theme, '.contacts-shell');
        for (const shell of await page.locator('.contacts-shell:visible').all()) {
          expect(await shell.evaluate(n => n.scrollWidth - n.clientWidth)).toBeLessThanOrEqual(1);
        }
      }
    } finally { await context.close(); }
  } finally { await rm(profile, { recursive: true, force: true }); }
});
