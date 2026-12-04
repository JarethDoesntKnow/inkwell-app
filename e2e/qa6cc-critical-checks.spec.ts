import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { HocuspocusProvider } from '@hocuspocus/provider';
import WebSocket from 'ws';
import * as Y from 'yjs';
import {
  addContactRecord,
  editContacts,
  projectContacts,
} from '@inkwell/shared/modules/contacts';
import {
  addSheetRow,
  createCallSheet,
  daySource,
  draftDigest,
  editCallSheet,
  projectCallSheets,
} from '@inkwell/shared/modules/call-sheets';
import {
  createSchedule,
  createShootDay,
  editSchedule,
  projectSchedule,
} from '@inkwell/shared/modules/shooting-schedule';
import { shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block', actionTimeout: 12_000 });

const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const contactsView = (page: Page) => page.locator('.contacts-shell:visible').last();
const scheduleView = (page: Page) => page.locator('.schedule-view:visible').last();
const callSheetDraft = (page: Page) => page.getByRole('region', { name: /^Call sheet draft/ }).last();

async function command(page: Page, name: string) {
  await page.getByRole('button', { name: 'Command palette (Ctrl/Cmd+P)', exact: true }).click();
  const palette = dialog(page, 'Command palette');
  await palette.getByRole('combobox').fill(name);
  await palette.getByRole('option').filter({ hasText: name }).first().click();
  await expect(palette).toHaveCount(0);
}

async function connect(page: Page, projectId: string, document = new Y.Doc()) {
  const session = (await page.context().cookies()).find(cookie => cookie.name === 'inkwell_session')!;
  const provider = new HocuspocusProvider({
    name: 'project:' + projectId,
    url: `ws://localhost:${process.env.E2E_PORT}/collab`,
    token: session.value + ':0',
    document,
    WebSocketPolyfill: WebSocket,
  });
  await expect.poll(() => provider.isSynced, { timeout: 15_000 }).toBe(true);
  return {
    document,
    provider,
    close() {
      provider.destroy();
      document.destroy();
    },
  };
}

async function createPersonUI(page: Page, name: string, phone = '', email = '') {
  await contactsView(page).getByRole('button', { name: 'New person', exact: true }).click();
  const form = dialog(page, 'New person');
  await form.getByLabel('Display name').fill(name);
  if (phone) await form.getByLabel('Work phone').fill(phone);
  if (email) await form.getByLabel('Work email').fill(email);
  await form.getByRole('button', { name: 'Create person', exact: true }).click();
  await expect(form).toHaveCount(0);
  await expect(contactsView(page).getByRole('heading', { name, exact: true })).toBeVisible();
}

async function confirmPermissionModal(page: Page) {
  const modal = dialog(page, 'Change public contact permission');
  const confirmBtn = modal.getByRole('button', { name: 'Confirm permission', exact: true });
  await expect(confirmBtn).toHaveAttribute('aria-disabled', 'false', { timeout: 10_000 });
  await confirmBtn.click();
  await expect(modal).toHaveCount(0);
}

test('Fix 1: archive restore with two tabs, open dialogs (Department, Assignment, Call Sheets Create linked contact) never writes to discarded doc', async ({ page }) => {
  test.setTimeout(90_000);
  const { projectId, docId } = await shotProject(page);
  const sync = await connect(page, projectId);
  const tab2 = await page.context().newPage();
  const writer = { writer: 'qa6cc-fix1', clock: 0 };
  try {
    const personId = addContactRecord(sync.document, writer, 'ctPeople', {
      displayName: 'Alice PreRestore',
      workPhone: '+1-555-0101',
    });
    const deptId = addContactRecord(sync.document, writer, 'ctDepartments', { name: 'Grip' });
    const crewId = addContactRecord(sync.document, writer, 'ctCrew', {
      personId,
      departmentId: deptId,
      job: 'Key Grip',
      startDate: null,
      endDate: null,
    });
    const schId = createSchedule(sync.document, writer, 'Fix1 Schedule', []);
    createShootDay(sync.document, writer, schId, 'Day One', 'America/Toronto', undefined, {
      date: '2026-12-01',
      generalCall: { minute: 420, dayOffset: 0, fold: null },
    });
    const day = projectSchedule(sync.document).days[0];
    const sheetId = createCallSheet(sync.document, writer, day);
    addSheetRow(sync.document, writer, sheetId, 'csRecipients', {
      displayName: 'Unlinked Crew Member',
      department: 'Grip',
      job: 'Dolly Grip',
      phone: '+1-555-0202',
    });
    await expect.poll(() => sync.provider.hasUnsyncedChanges).toBe(false);

    // Save archive BEFORE post-archive edits
    const archivePath = `/api/projects/${projectId}/contacts/archive`;
    const archiveRes = await page.request.get(archivePath);
    expect(archiveRes).toBeOK();
    const archive = await archiveRes.json();

    // Mutate person, department, AND crew after archive so restore genuinely changes review bases
    addContactRecord(sync.document, writer, 'ctPeople', { displayName: 'Ghost After Archive' });
    addContactRecord(sync.document, writer, 'ctDepartments', { name: 'Ghost Dept' });
    editContacts(sync.document, writer, [
      ['ctPeople', personId, 'company', 'PostArchiveCo'],
      ['ctCrew', crewId, 'job', 'Key Grip PostArchive'],
    ]);
    await expect.poll(() => sync.provider.hasUnsyncedChanges).toBe(false);

    // Tab 1: Open Contacts and leave "New department" dialog OPEN across archive restore
    await command(page, 'Open Contacts');
    await expect(contactsView(page)).toContainText('Ghost After Archive');
    await contactsView(page).getByText('Departments', { exact: true }).click();
    await contactsView(page).getByRole('button', { name: 'New department', exact: true }).click();
    const deptDialog = dialog(page, 'New department');
    await deptDialog.getByLabel('Department name').fill('PostRestore Dept');

    // Tab 2: Same project, open Call Sheet draft -> Unlinked Crew Member -> leave "Create linked contact" (New person) dialog OPEN
    await tab2.goto(`/p/${projectId}/d/${docId}`);
    await command(tab2, 'Open Call Sheets');
    await tab2.locator('.cs-shell:visible').getByRole('button', { name: 'Day One', exact: true }).click();
    await callSheetDraft(tab2).getByRole('button', { name: 'Unlinked Crew Member · Dolly Grip', exact: true }).click();
    await callSheetDraft(tab2).getByRole('button', { name: 'Create linked contact', exact: true }).click();
    const createLinkedDialog = dialog(tab2, 'New person');
    await expect(createLinkedDialog).toBeVisible();

    // Trigger archive restore while BOTH dialogs are open in TWO tabs!
    const restoreRes = await page.request.post(archivePath, { data: archive });
    expect(restoreRes).toBeOK();

    // Tab 1: Department dialog sees replacement + changed department basis, warns stale, blocks submit until "Review and continue"
    await expect(deptDialog).toContainText('Contacts were replaced while this dialog was open', { timeout: 15_000 });
    await expect(deptDialog.getByRole('button', { name: 'Create department', exact: true })).toHaveAttribute('aria-disabled', 'true');
    await deptDialog.getByRole('button', { name: 'Review and continue', exact: true }).click();
    await deptDialog.getByLabel('Department name').fill('PostRestore Dept');
    await deptDialog.getByRole('button', { name: 'Create department', exact: true }).click();
    await expect(deptDialog).toHaveCount(0);
    await expect(contactsView(page)).toContainText('PostRestore Dept');
    await expect(contactsView(page)).not.toContainText('Ghost After Archive');

    // Tab 2: If "Create linked contact" closed during replacement, reopen it; either way submitting MUST write into LIVE restored doc
    if (!(await createLinkedDialog.isVisible().catch(() => false))) {
      const recipBtn = callSheetDraft(tab2).getByRole('button', { name: 'Unlinked Crew Member · Dolly Grip', exact: true });
      if (await recipBtn.isVisible().catch(() => false)) await recipBtn.click();
      await callSheetDraft(tab2).getByRole('button', { name: 'Create linked contact', exact: true }).click();
      await expect(createLinkedDialog).toBeVisible();
    }
    await createLinkedDialog.getByRole('button', { name: 'Create person', exact: true }).click();
    await expect(createLinkedDialog).toHaveCount(0);

    // Tab 1 MUST receive the newly created linked contact in the LIVE restored doc!
    await expect(contactsView(page)).toContainText('Unlinked Crew Member', { timeout: 15_000 });

    // Now mutate Key Grip again, open AssignmentForm, and trigger a SECOND restore while open
    await contactsView(page).getByRole('button', { name: 'Alice PreRestore', exact: true }).click();
    await contactsView(page).getByRole('button', { name: /Edit Key Grip/ }).click();
    const assignDialog = dialog(page, 'Edit assignment');
    await expect(assignDialog).toBeVisible();
    await assignDialog.getByLabel('Job').fill('Key Grip Temp Before Restore');
    await assignDialog.getByRole('button', { name: 'Save assignment', exact: true }).click();
    await expect(assignDialog).toHaveCount(0);

    await contactsView(page).getByRole('button', { name: /Edit Key Grip Temp Before Restore/ }).click();
    const assignDialog2 = dialog(page, 'Edit assignment');
    await expect(assignDialog2).toBeVisible();

    // Restore again -> AssignmentForm sees replacement + changed job basis, warns stale!
    expect(await page.request.post(archivePath, { data: archive })).toBeOK();
    await expect(assignDialog2).toContainText('Contacts were replaced while this dialog was open', { timeout: 15_000 });
    await expect(assignDialog2.getByRole('button', { name: 'Save assignment', exact: true })).toHaveAttribute('aria-disabled', 'true');
    await assignDialog2.getByRole('button', { name: 'Review updated assignment', exact: true }).click();
    await assignDialog2.getByLabel('Job').fill('Key Grip Live Restored');
    await assignDialog2.getByRole('button', { name: 'Save assignment', exact: true }).click();
    await expect(assignDialog2).toHaveCount(0);
    await expect(contactsView(page)).toContainText('Key Grip Live Restored');

    // Reload Tab 1 and verify live restored doc persisted the edit (NOT lost in discarded doc!)
    await page.reload();
    await command(page, 'Open Contacts');
    await contactsView(page).getByRole('button', { name: 'Alice PreRestore', exact: true }).click();
    await expect(contactsView(page)).toContainText('Key Grip Live Restored', { timeout: 15_000 });
    await expect(contactsView(page)).not.toContainText('Ghost After Archive');
  } finally {
    sync.close();
    await tab2.close();
  }
});

test('Fix 1: project duplication then opening copy, normal online editing, and reconnect after offline', async ({ page }) => {
  test.setTimeout(90_000);
  const { projectId: origId } = await shotProject(page);
  await command(page, 'Open Contacts');
  await createPersonUI(page, 'Original Alice', '+1-555-ORIG');

  const dupRes = await page.request.post(`/api/projects/${origId}/duplicate`);
  expect(dupRes).toBeOK();
  const { project: copyProject } = await dupRes.json();
  expect(copyProject.id).not.toBe(origId);

  await page.goto(`/p/${copyProject.id}`);
  await command(page, 'Open Contacts');
  await expect(contactsView(page)).toContainText('Original Alice', { timeout: 15_000 });

  await createPersonUI(page, 'Copy Only Bob', '+1-555-COPY');

  await page.context().setOffline(true);
  await expect(contactsView(page)).toContainText('Offline. Changes will sync when you reconnect.', { timeout: 15_000 });
  const phoneInput = contactsView(page).getByRole('textbox', { name: /^Work phone/ });
  await phoneInput.fill('+1-555-COPY-OFFLINE');
  await phoneInput.press('Tab');
  await expect(phoneInput).toHaveValue('+1-555-COPY-OFFLINE');

  await page.context().setOffline(false);
  await expect(contactsView(page)).not.toContainText('Offline. Changes will sync when you reconnect.', { timeout: 15_000 });
  await page.waitForTimeout(1000);

  await page.reload();
  await command(page, 'Open Contacts');
  await contactsView(page).getByRole('button', { name: 'Copy Only Bob', exact: true }).click();
  await expect(contactsView(page).getByRole('textbox', { name: /^Work phone/ })).toHaveValue('+1-555-COPY-OFFLINE', { timeout: 15_000 });

  await page.goto(`/p/${origId}`);
  await command(page, 'Open Contacts');
  await expect(contactsView(page)).toContainText('Original Alice', { timeout: 15_000 });
  await expect(contactsView(page)).not.toContainText('Copy Only Bob');
});

test('Regression BUG: offline editing after sync -> offline -> reload unmounts open Contacts form and wipes user input on WebSocket reconnect ticks', async ({ browser }) => {
  test.setTimeout(90_000);
  const ctx = await browser.newContext({ serviceWorkers: 'allow' });
  const page = await ctx.newPage();
  try {
    const { projectId } = await shotProject(page);
    await page.evaluate(async () => {
      if ('serviceWorker' in navigator) {
        await navigator.serviceWorker.ready;
      }
    });
    await page.reload();
    await expect(page.getByRole('navigation', { name: 'Ribbon' })).toBeVisible({ timeout: 15_000 });

    await command(page, 'Open Contacts');
    await createPersonUI(page, 'Synced Before Offline', '+1-555-SYNCED');
    await expect(page.getByText('Saved & synced')).toBeVisible({ timeout: 15_000 });

    // Go offline and RELOAD the page
    await ctx.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('navigation', { name: 'Ribbon' })).toBeVisible({ timeout: 15_000 });

    // Open Contacts while offline after reload
    await command(page, 'Open Contacts');
    await expect(contactsView(page)).toContainText('Synced Before Offline', { timeout: 15_000 });

    // Open New person dialog and type a name, then wait 2.5s across WebSocket reconnect retry ticks.
    // Regression check: dialog must NOT unmount/remount and wipe the typed value!
    const newBtn = contactsView(page).getByRole('button', { name: 'New person', exact: true });
    await expect(newBtn).toBeVisible({ timeout: 10_000 });
    await newBtn.click();
    const form = dialog(page, 'New person');
    await expect(form).toBeVisible();
    await form.getByLabel('Display name').fill('Created Offline After Reload');
    await page.waitForTimeout(2500);
    await expect(form).toBeVisible();
    await expect(form.getByLabel('Display name')).toHaveValue('Created Offline After Reload');
    await form.getByRole('button', { name: 'Create person', exact: true }).click();
    await expect(form).toHaveCount(0);
    await expect(contactsView(page)).toContainText('Created Offline After Reload');

    await ctx.setOffline(false);
    await expect(contactsView(page)).not.toContainText('Offline. Changes will sync when you reconnect.', { timeout: 20_000 });
    await expect(page.getByText('Saved & synced')).toBeVisible({ timeout: 20_000 });
    await page.reload();
    await command(page, 'Open Contacts');
    await expect(contactsView(page)).toContainText('Created Offline After Reload', { timeout: 15_000 });
    expect(projectId).toBeTruthy();
  } finally {
    await ctx.setOffline(false).catch(() => {});
    await ctx.close();
  }
});

test('Fix 2: quick A->B->A project switches, switching while offline, and Recipient picker inside a Call Sheet stay strictly isolated', async ({ page }) => {
  test.setTimeout(90_000);
  const { projectId: projA } = await shotProject(page);
  const syncA = await connect(page, projA);
  const writer = { writer: 'qa6cc-fix2', clock: 0 };
  let syncB: Awaited<ReturnType<typeof connect>> | undefined;
  try {
    addContactRecord(syncA.document, writer, 'ctPeople', {
      displayName: 'SENTINEL_PROJ_A_ALICE',
      workPhone: '+1-555-AAA-0001',
    });
    await expect.poll(() => syncA.provider.hasUnsyncedChanges).toBe(false);

    const createB = await page.request.post('/api/projects', { data: { name: 'QA6CC Project B' } });
    expect(createB).toBeOK();
    const { project: projectB } = await createB.json();
    const projB = projectB.id as string;

    syncB = await connect(page, projB);
    addContactRecord(syncB.document, writer, 'ctPeople', {
      displayName: 'SENTINEL_PROJ_B_BOB',
      workPhone: '+1-555-BBB-0002',
    });
    const schB = createSchedule(syncB.document, writer, 'Sched B', []);
    createShootDay(syncB.document, writer, schB, 'Day B1', 'America/Toronto', undefined, {
      date: '2026-12-05',
      generalCall: { minute: 420, dayOffset: 0, fold: null },
    });
    const dayB = projectSchedule(syncB.document).days[0];
    const sheetB = createCallSheet(syncB.document, writer, dayB);
    addSheetRow(syncB.document, writer, sheetB, 'csRecipients', {
      displayName: 'Picker Target Crew',
      department: 'Camera',
      job: 'AC',
    });
    await expect.poll(() => syncB.provider.hasUnsyncedChanges).toBe(false);

    // Quick project switches A -> B -> A -> B
    await command(page, 'Open Contacts');
    await expect(contactsView(page)).toContainText('SENTINEL_PROJ_A_ALICE');

    await page.goto(`/p/${projB}`);
    await page.goto(`/p/${projA}`);
    await page.goto(`/p/${projB}`);
    await command(page, 'Open Contacts');
    await expect(contactsView(page)).toContainText('SENTINEL_PROJ_B_BOB', { timeout: 15_000 });
    await expect(contactsView(page)).not.toContainText('SENTINEL_PROJ_A_ALICE');

    // Create a contact in B and verify it NEVER leaks into A
    await createPersonUI(page, 'ONLY_IN_B_CHARLIE');
    await expect.poll(() => projectContacts(syncB!.document).people.some(p => p.displayName === 'ONLY_IN_B_CHARLIE')).toBe(true);
    expect(projectContacts(syncA.document).people.some(p => p.displayName === 'ONLY_IN_B_CHARLIE')).toBe(false);

    // Switch to A online, then go offline and switch to B in-app -> A's contacts must NEVER appear under B
    await page.goto(`/p/${projA}`);
    await command(page, 'Open Contacts');
    await expect(contactsView(page)).toContainText('SENTINEL_PROJ_A_ALICE', { timeout: 15_000 });

    await page.context().setOffline(true);
    const switcher = page.getByRole('button', { name: /Project|Switch project|QA6CC/i }).first();
    if (await switcher.isVisible({ timeout: 2_000 }).catch(() => false)) {
      await switcher.click();
      const projBOption = page.getByRole('menuitem', { name: /QA6CC Project B/ }).or(page.getByRole('button', { name: /QA6CC Project B/ })).first();
      if (await projBOption.isVisible({ timeout: 2_000 }).catch(() => false)) {
        await projBOption.click();
        await expect(page.locator('body')).not.toContainText('SENTINEL_PROJ_A_ALICE');
        await command(page, 'Open Contacts');
        await expect(page.locator('body')).not.toContainText('SENTINEL_PROJ_A_ALICE');
      }
    }
    await page.context().setOffline(false);

    // Open Call Sheet in Project B -> Recipient picker ("Compare copied contact details") must NEVER list Project A's contact
    await page.goto(`/p/${projB}`);
    await command(page, 'Open Call Sheets');
    await page.locator('.cs-shell:visible').getByRole('button', { name: 'Day B1', exact: true }).click();
    await callSheetDraft(page).getByRole('button', { name: 'Picker Target Crew · AC', exact: true }).click();
    await callSheetDraft(page).getByRole('button', { name: 'Link contact', exact: true }).click();
    const picker = dialog(page, 'Compare copied contact details');
    await expect(picker).toBeVisible();
    const optionsText = await picker.locator('select').innerText();
    expect(optionsText).toContain('SENTINEL_PROJ_B_BOB');
    expect(optionsText).not.toContain('SENTINEL_PROJ_A_ALICE');
  } finally {
    await page.context().setOffline(false).catch(() => {});
    syncB?.close();
    syncA.close();
  }
});

test('Fix 3: public call sheet JSON, HTML, and PDF never expose unapproved phone/email sentinels across edit, change-back, toggle, archive restore, and duplication', async ({ page, browser }, info) => {
  test.setTimeout(90_000);
  const { projectId } = await shotProject(page);
  const sync = await connect(page, projectId);
  const guest = await browser.newContext();
  const writer = { writer: 'qa6cc-fix3', clock: 0 };

  const SENTINEL_UNAPPROVED_PHONE = '+1-555-UNAPPROVED-9911';
  const SENTINEL_UNAPPROVED_EMAIL = 'secret-unapproved-9922@example.test';
  const SENTINEL_REVOKED_PHONE = '+1-555-REVOKED-9933';
  const SENTINEL_EDITED_UNAPPROVED_PHONE = '+1-555-EDITED-UNAPPROVED-9955';
  const SENTINEL_APPROVED_EMAIL = 'ok-approved-9944@example.test';

  try {
    addContactRecord(sync.document, writer, 'ctPeople', {
      displayName: 'Revoked Contact',
      workPhone: SENTINEL_REVOKED_PHONE,
      workEmail: SENTINEL_UNAPPROVED_EMAIL,
    });
    addContactRecord(sync.document, writer, 'ctPeople', {
      displayName: 'Mixed Contact',
      workPhone: SENTINEL_UNAPPROVED_PHONE,
      workEmail: SENTINEL_APPROVED_EMAIL,
    });
    await expect.poll(() => sync.provider.hasUnsyncedChanges).toBe(false);

    await command(page, 'Open Contacts');
    await contactsView(page).getByRole('button', { name: 'Revoked Contact', exact: true }).click();
    const phonePermCheck = contactsView(page).getByLabel('Allow phone on approved public contact cards');

    // Approve SENTINEL_REVOKED_PHONE
    await phonePermCheck.click();
    await confirmPermissionModal(page);
    await expect(phonePermCheck).toBeChecked();

    // Edit phone to SENTINEL_EDITED_UNAPPROVED_PHONE -> MUST immediately lose public eligibility!
    const phoneBox = contactsView(page).getByRole('textbox', { name: /^Work phone/ });
    await phoneBox.fill(SENTINEL_EDITED_UNAPPROVED_PHONE);
    await phoneBox.press('Tab');
    await expect(phonePermCheck).not.toBeChecked();

    // Edit back to SENTINEL_REVOKED_PHONE (which WAS approved) -> re-matches approved value, then explicitly toggle OFF
    await phoneBox.fill(SENTINEL_REVOKED_PHONE);
    await phoneBox.press('Tab');
    await expect(phonePermCheck).toBeChecked();

    await phonePermCheck.click();
    await confirmPermissionModal(page);
    await expect(phonePermCheck).not.toBeChecked();

    // Approve Mixed Contact email ONLY, toggle off/on, and approve old phone then edit to new unapproved phone
    await contactsView(page).getByRole('button', { name: 'Back to directory', exact: true }).click();
    await contactsView(page).getByRole('button', { name: 'Mixed Contact', exact: true }).click();
    const emailPermCheck = contactsView(page).getByLabel('Allow email on approved public contact cards');
    await emailPermCheck.click();
    await confirmPermissionModal(page);
    await expect(emailPermCheck).toBeChecked();

    await emailPermCheck.click();
    await confirmPermissionModal(page);
    await expect(emailPermCheck).not.toBeChecked();

    await emailPermCheck.click();
    await confirmPermissionModal(page);
    await expect(emailPermCheck).toBeChecked();

    const mixedPhonePerm = contactsView(page).getByLabel('Allow phone on approved public contact cards');
    await mixedPhonePerm.click();
    await confirmPermissionModal(page);
    await expect(mixedPhonePerm).toBeChecked();
    const mixedPhoneBox = contactsView(page).getByRole('textbox', { name: /^Work phone/ });
    await mixedPhoneBox.fill(SENTINEL_EDITED_UNAPPROVED_PHONE);
    await mixedPhoneBox.press('Tab');
    await expect(mixedPhonePerm).not.toBeChecked();

    // Create Schedule + Shoot Day + Call Sheet with public production contacts
    const schId = createSchedule(sync.document, writer, 'Fix3 Sched', []);
    createShootDay(sync.document, writer, schId, 'Public Day', 'America/Toronto', undefined, {
      date: '2026-12-10',
      generalCall: { minute: 420, dayOffset: 0, fold: null },
    });
    const day = projectSchedule(sync.document).days[0];
    const sheetId = createCallSheet(sync.document, writer, day);
    addSheetRow(sync.document, writer, sheetId, 'csPublicContacts', { label: 'Office Desk' });
    addSheetRow(sync.document, writer, sheetId, 'csPublicContacts', { label: 'Unit Desk' });
    await expect.poll(() => sync.provider.hasUnsyncedChanges).toBe(false);

    // Link BOTH contacts via UI Public production contacts -> "Choose contact for card"
    await command(page, 'Open Call Sheets');
    await page.locator('.cs-shell:visible').getByRole('button', { name: 'Public Day', exact: true }).click();
    const chooseBtns = callSheetDraft(page).getByRole('button', { name: 'Choose contact for card', exact: true });
    await expect(chooseBtns).toHaveCount(2);

    // Card 1 -> link Revoked Contact (neither phone nor email approved!)
    await chooseBtns.nth(0).click();
    const cmp1 = dialog(page, 'Compare copied contact details');
    const revOption = await cmp1.locator('select option', { hasText: 'Revoked Contact' }).getAttribute('value');
    await cmp1.locator('select').selectOption(revOption!);
    await expect(cmp1).not.toContainText(SENTINEL_REVOKED_PHONE);
    await expect(cmp1).not.toContainText(SENTINEL_UNAPPROVED_EMAIL);
    await cmp1.getByRole('button', { name: 'Accept selected contact details', exact: true }).click();
    await expect(cmp1).toHaveCount(0);

    // Card 2 -> link Mixed Contact (ONLY email approved; edited phone MUST NOT appear!)
    await chooseBtns.nth(0).click();
    const cmp2 = dialog(page, 'Compare copied contact details');
    const mixedOption = await cmp2.locator('select option', { hasText: 'Mixed Contact' }).getAttribute('value');
    await cmp2.locator('select').selectOption(mixedOption!);
    await expect(cmp2).toContainText(SENTINEL_APPROVED_EMAIL);
    await expect(cmp2).not.toContainText(SENTINEL_EDITED_UNAPPROVED_PHONE);
    await expect(cmp2).not.toContainText(SENTINEL_UNAPPROVED_PHONE);
    await cmp2.getByLabel('Copy email', { exact: true }).check();
    await cmp2.getByRole('button', { name: 'Accept selected contact details', exact: true }).click();
    await expect(cmp2).toHaveCount(0);

    // Approve both public contact cards on the call sheet
    const approveChecks = callSheetDraft(page).getByLabel('Approve these details for public links');
    await approveChecks.nth(0).check();
    await approveChecks.nth(1).check();
    await expect.poll(() => projectCallSheets(sync.document).sheets[0].publicContacts.every(c => c.approved)).toBe(true);

    // Publish release and create public link
    const sheetSnap = projectCallSheets(sync.document).sheets[0];
    const pubRes = await page.request.post(`/api/projects/${projectId}/callsheets/${sheetId}/publish`, {
      data: {
        key: crypto.randomUUID(),
        draftHash: await draftDigest(sheetSnap),
        dayHash: daySource(day).sourceHash,
        acknowledge: true,
      },
    });
    expect(pubRes).toBeOK();
    const { release } = await pubRes.json();
    const grantRes = await page.request.post(`/api/projects/${projectId}/callsheets/releases/${release.id}/grants`, {
      data: {},
    });
    expect(grantRes).toBeOK();
    const { grant: { url } } = await grantRes.json();
    const token = url.split('/').at(-1)!;

    // 1. Public JSON
    const jsonRes = await guest.request.get(`/api/public/callsheets/${token}/view`);
    expect(jsonRes).toBeOK();
    const jsonText = await jsonRes.text();
    expect(jsonText).toContain(SENTINEL_APPROVED_EMAIL);
    expect(jsonText).not.toContain(SENTINEL_UNAPPROVED_PHONE);
    expect(jsonText).not.toContain(SENTINEL_UNAPPROVED_EMAIL);
    expect(jsonText).not.toContain(SENTINEL_REVOKED_PHONE);
    expect(jsonText).not.toContain(SENTINEL_EDITED_UNAPPROVED_PHONE);

    // 2. Public HTML
    const guestPage = await guest.newPage();
    await guestPage.goto(`/call-sheet/${token}`);
    await expect(guestPage.locator('body')).toContainText(SENTINEL_APPROVED_EMAIL, { timeout: 15_000 });
    const htmlText = await guestPage.locator('body').innerText();
    expect(htmlText).not.toContain(SENTINEL_UNAPPROVED_PHONE);
    expect(htmlText).not.toContain(SENTINEL_UNAPPROVED_EMAIL);
    expect(htmlText).not.toContain(SENTINEL_REVOKED_PHONE);
    expect(htmlText).not.toContain(SENTINEL_EDITED_UNAPPROVED_PHONE);
    await guestPage.close();

    // 3. Public PDF
    const pdfRes = await guest.request.get(`/api/public/callsheets/${token}/pdf`);
    expect(pdfRes).toBeOK();
    const pdfPath = info.outputPath('qa6cc-public-fix3.pdf');
    mkdirSync(dirname(pdfPath), { recursive: true });
    writeFileSync(pdfPath, await pdfRes.body());
    const pdfText = execFileSync('pdftotext', [pdfPath, '-'], { encoding: 'utf8' });
    expect(pdfText).toContain(SENTINEL_APPROVED_EMAIL);
    expect(pdfText).not.toContain(SENTINEL_UNAPPROVED_PHONE);
    expect(pdfText).not.toContain(SENTINEL_UNAPPROVED_EMAIL);
    expect(pdfText).not.toContain(SENTINEL_REVOKED_PHONE);
    expect(pdfText).not.toContain(SENTINEL_EDITED_UNAPPROVED_PHONE);

    // 4. Archive restore & project duplication preserve strict value-bound eligibility
    const archiveRes = await page.request.get(`/api/projects/${projectId}/contacts/archive`);
    expect(archiveRes).toBeOK();
    const archive = await archiveRes.json();
    expect(await page.request.post(`/api/projects/${projectId}/contacts/archive`, { data: archive })).toBeOK();

    const dupRes = await page.request.post(`/api/projects/${projectId}/duplicate`);
    expect(dupRes).toBeOK();
    const { project: copyProj } = await dupRes.json();
    const copySync = await connect(page, copyProj.id);
    try {
      const copyDir = projectContacts(copySync.document);
      const copyRevoked = copyDir.people.find(p => p.displayName === 'Revoked Contact')!;
      const copyMixed = copyDir.people.find(p => p.displayName === 'Mixed Contact')!;
      expect(copyRevoked.allowPublicPhone).toBe(false);
      expect(copyRevoked.allowPublicEmail).toBe(false);
      expect(copyMixed.allowPublicPhone).toBe(false);
      expect(copyMixed.allowPublicEmail).toBe(true);
    } finally {
      copySync.close();
    }
  } finally {
    sync.close();
    await guest.close();
  }
});

test('Fix 4: Permission dialog goes stale on phone/email/permission changes while open and confirming writes exact shown value', async ({ page }) => {
  test.setTimeout(90_000);
  const { projectId } = await shotProject(page);
  const sync = await connect(page, projectId);
  const repA = { writer: 'qa6cc-fix4-a', clock: 0 };
  const repB = { writer: 'qa6cc-fix4-b', clock: 0 };

  try {
    const personId = addContactRecord(sync.document, repA, 'ctPeople', {
      displayName: 'Perm Stale Alice',
      workPhone: '+1-555-PERM-ORIG',
      workEmail: 'perm-orig@example.test',
    });
    await expect.poll(() => sync.provider.hasUnsyncedChanges).toBe(false);

    await command(page, 'Open Contacts');
    await contactsView(page).getByRole('button', { name: 'Perm Stale Alice', exact: true }).click();

    // Part A: Phone changes while dialog open -> goes stale
    await contactsView(page).getByLabel('Allow phone on approved public contact cards').click();
    const permDialog = dialog(page, 'Change public contact permission');
    await expect(permDialog.getByRole('button', { name: 'Confirm permission', exact: true })).toHaveAttribute('aria-disabled', 'false');

    editContacts(sync.document, repB, [['ctPeople', personId, 'workPhone', '+1-555-PERM-PEER']]);
    await expect(permDialog).toContainText('The permission changed while you reviewed it', { timeout: 10_000 });
    await expect(permDialog.getByRole('button', { name: 'Confirm permission', exact: true })).toHaveAttribute('aria-disabled', 'true');
    await permDialog.getByRole('button', { name: 'Close', exact: true }).click();

    // Part A2: Phone changes A -> B -> A while dialog open -> STILL goes stale because operationId changed!
    await contactsView(page).getByLabel('Allow phone on approved public contact cards').click();
    const permDialogAba = dialog(page, 'Change public contact permission');
    await expect(permDialogAba.getByRole('button', { name: 'Confirm permission', exact: true })).toHaveAttribute('aria-disabled', 'false');
    editContacts(sync.document, repB, [['ctPeople', personId, 'workPhone', '+1-555-TEMP-MID']]);
    editContacts(sync.document, repB, [['ctPeople', personId, 'workPhone', '+1-555-PERM-PEER']]);
    await expect(permDialogAba).toContainText('The permission changed while you reviewed it', { timeout: 10_000 });
    await expect(permDialogAba.getByRole('button', { name: 'Confirm permission', exact: true })).toHaveAttribute('aria-disabled', 'true');
    await permDialogAba.getByRole('button', { name: 'Close', exact: true }).click();

    // Reopen -> confirm writes EXACT shown value into publicPhoneApproved register
    await contactsView(page).getByLabel('Allow phone on approved public contact cards').click();
    await confirmPermissionModal(page);
    await expect.poll(() =>
      projectContacts(sync.document).byPerson.get(personId)?.fields.get('publicPhoneApproved')?.[0]?.v
    ).toBe('+1-555-PERM-PEER');

    // Part B: Permission changes while email dialog is open -> goes stale
    await contactsView(page).getByLabel('Allow email on approved public contact cards').click();
    const emailDialog = dialog(page, 'Change public contact permission');
    editContacts(sync.document, repB, [
      ['ctPeople', personId, 'allowPublicEmail', true],
      ['ctPeople', personId, 'publicEmailApproved', 'perm-orig@example.test'],
    ]);
    await expect(emailDialog).toContainText('The permission changed while you reviewed it', { timeout: 10_000 });
    await expect(emailDialog.getByRole('button', { name: 'Confirm permission', exact: true })).toHaveAttribute('aria-disabled', 'true');
    await emailDialog.getByRole('button', { name: 'Close', exact: true }).click();
  } finally {
    sync.close();
  }
});

test('Fix 4 BUG: clicking "Keep current public phone permission: Allowed" opens a permanently stale Permission dialog', async ({ page }) => {
  test.setTimeout(90_000);
  const { projectId } = await shotProject(page);
  const sync = await connect(page, projectId);
  const repA = { writer: 'qa6cc-fix4b-a', clock: 0 };

  try {
    const personId = addContactRecord(sync.document, repA, 'ctPeople', {
      displayName: 'Keep Allowed Conflict',
      workPhone: '+1-555-KEEP-ALLOW',
    });
    const fork = new Y.Doc();
    try {
      Y.applyUpdate(fork, Y.encodeStateAsUpdate(sync.document));
      editContacts(sync.document, repA, [['ctPeople', personId, 'allowPublicPhone', false]]);
      editContacts(fork, { writer: 'qa6cc-fix4b-z', clock: 50 }, [
        ['ctPeople', personId, 'allowPublicPhone', true],
        ['ctPeople', personId, 'publicPhoneApproved', '+1-555-KEEP-ALLOW'],
      ]);
      Y.applyUpdate(sync.document, Y.encodeStateAsUpdate(fork));
    } finally {
      fork.destroy();
    }
    await expect.poll(() => sync.provider.hasUnsyncedChanges).toBe(false);

    await command(page, 'Open Contacts');
    await contactsView(page).getByRole('button', { name: 'Keep Allowed Conflict', exact: true }).click();

    const keepAllowedBtn = contactsView(page).getByRole('button', { name: /Keep current public phone permission: Allowed/ });
    await expect(keepAllowedBtn).toBeVisible({ timeout: 10_000 });
    await keepAllowedBtn.click();

    const conflictPermDialog = dialog(page, 'Change public contact permission');
    await expect(conflictPermDialog).toBeVisible();
    // Nothing changed while the user reviewed it — dialog MUST allow confirming to resolve the conflict!
    await expect(conflictPermDialog).not.toContainText('The permission changed while you reviewed it');
    await expect(conflictPermDialog.getByRole('button', { name: 'Confirm permission', exact: true })).toHaveAttribute('aria-disabled', 'false');
  } finally {
    sync.close();
  }
});

test('Fix 5: forms never overwrite untouched fields with unseen peer values in Contacts, Call Sheets, and Shooting Schedule', async ({ page }) => {
  test.setTimeout(90_000);
  const { projectId } = await shotProject(page);
  const sync = await connect(page, projectId);
  const repA = { writer: 'qa6cc-fix5-a', clock: 0 };
  const repB = { writer: 'qa6cc-fix5-b', clock: 0 };

  try {
    const personId = addContactRecord(sync.document, repA, 'ctPeople', { displayName: 'Form Guard Person' });
    const deptId = addContactRecord(sync.document, repA, 'ctDepartments', { name: 'Sound' });
    const crewId = addContactRecord(sync.document, repA, 'ctCrew', {
      personId,
      departmentId: deptId,
      job: 'Boom Base',
      startDate: '2026-07-01',
      endDate: '2026-07-05',
    });

    const schId = createSchedule(sync.document, repA, 'Fix5 Schedule', []);
    const dayId = createShootDay(sync.document, repA, schId, 'Day 1', 'America/Toronto', undefined, {
      date: '2026-12-12',
      unit: 'Main Unit',
      generalCall: { minute: 420, dayOffset: 0, fold: null },
    });
    const dayObj = projectSchedule(sync.document).days[0];
    const sheetId = createCallSheet(sync.document, repA, dayObj);

    const fork = new Y.Doc();
    try {
      Y.applyUpdate(fork, Y.encodeStateAsUpdate(sync.document));
      editContacts(sync.document, repA, [['ctCrew', crewId, 'job', 'Boom Op A']]);
      editContacts(fork, repB, [['ctCrew', crewId, 'job', 'Boom Op B']]);

      editSchedule(sync.document, repA, [['scDays', dayId, 'unit', 'Unit A']]);
      editSchedule(fork, repB, [['scDays', dayId, 'unit', 'Unit B']]);

      editCallSheet(sync.document, repA, [['csSheets', sheetId, 'title', 'Title A']]);
      editCallSheet(fork, repB, [['csSheets', sheetId, 'title', 'Title B']]);

      Y.applyUpdate(sync.document, Y.encodeStateAsUpdate(fork));
    } finally {
      fork.destroy();
    }
    await expect.poll(() => sync.provider.hasUnsyncedChanges).toBe(false);

    // 1. Contacts AssignmentForm
    await command(page, 'Open Contacts');
    await contactsView(page).getByRole('button', { name: 'Form Guard Person', exact: true }).click();
    await contactsView(page).getByRole('button', { name: /Edit Boom Op/ }).click();
    const assignDialog = dialog(page, 'Edit assignment');
    await expect(assignDialog).toBeVisible();

    editContacts(sync.document, repB, [['ctCrew', crewId, 'job', 'Peer Unseen Mixer']]);
    await expect.poll(() => projectContacts(sync.document).crew.find(r => r.id === crewId)?.job).toBe('Peer Unseen Mixer');

    await assignDialog.getByLabel('End date').fill('2026-07-09');
    await assignDialog.getByRole('button', { name: 'Save assignment', exact: true }).click();
    await expect(assignDialog).toHaveCount(0);

    await expect.poll(() => projectContacts(sync.document).crew.find(r => r.id === crewId)).toMatchObject({
      job: 'Peer Unseen Mixer',
      endDate: '2026-07-09',
    });

    // 2. Call Sheets TextField
    await command(page, 'Open Call Sheets');
    await page.locator('.cs-shell:visible').getByRole('button', { name: /Title/ }).click();
    const titleInput = callSheetDraft(page).getByLabel('Title', { exact: true });
    await titleInput.focus();
    editCallSheet(sync.document, repB, [['csSheets', sheetId, 'title', 'Peer Unseen Title']]);
    await expect(titleInput).toHaveValue('Peer Unseen Title', { timeout: 10_000 });
    await titleInput.press('Enter');
    await page.waitForTimeout(300);
    expect(projectCallSheets(sync.document).sheets[0].title).toBe('Peer Unseen Title');

    // 3. Shooting Schedule Edit shoot day
    await command(page, 'Open Shooting Schedule');
    await scheduleView(page).getByRole('button', { name: 'Day 1', exact: true }).click();
    await scheduleView(page).getByRole('button', { name: 'Edit day', exact: true }).click();
    const dayDialog = dialog(page, 'Edit shoot day');
    await expect(dayDialog).toBeVisible();

    editSchedule(sync.document, repB, [['scDays', dayId, 'unit', 'Peer Unseen Unit']]);
    await expect.poll(() => projectSchedule(sync.document).days.find(d => d.id === dayId)?.unit).toBe('Peer Unseen Unit');

    await dayDialog.getByLabel('Day label').fill('Day 1 Renamed');
    await dayDialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dayDialog).toHaveCount(0);

    await expect.poll(() => projectSchedule(sync.document).days.find(d => d.id === dayId)).toMatchObject({
      label: 'Day 1 Renamed',
      unit: 'Peer Unseen Unit',
    });
  } finally {
    sync.close();
  }
});

test('Fix 6: Keep/Use on crew department resolves both department and placement consistently on live and unavailable records', async ({ page }) => {
  test.setTimeout(90_000);
  const { projectId } = await shotProject(page);
  const sync = await connect(page, projectId);
  const repA = { writer: 'qa6cc-fix6-a', clock: 0 };
  const repB = { writer: 'qa6cc-fix6-b', clock: 0 };

  try {
    const personId = addContactRecord(sync.document, repA, 'ctPeople', { displayName: 'Crew Conflict Jordan' });
    const deptA = addContactRecord(sync.document, repA, 'ctDepartments', { name: 'Camera' });
    const deptB = addContactRecord(sync.document, repA, 'ctDepartments', { name: 'Lighting' });
    const liveCrewId = addContactRecord(sync.document, repA, 'ctCrew', {
      personId, departmentId: deptA, job: 'Live Operator', startDate: null, endDate: null,
    });
    const hiddenCrewId = addContactRecord(sync.document, repA, 'ctCrew', {
      personId, departmentId: deptA, job: 'Hidden Best Boy', startDate: null, endDate: null,
    });

    const fork = new Y.Doc();
    try {
      Y.applyUpdate(fork, Y.encodeStateAsUpdate(sync.document));
      editContacts(sync.document, repA, [
        ['ctCrew', liveCrewId, 'departmentId', deptA],
        ['ctCrew', liveCrewId, 'placement', { parentId: deptA, rank: 'a0LiveA' }],
        ['ctCrew', hiddenCrewId, 'exists', false],
        ['ctCrew', hiddenCrewId, 'departmentId', deptA],
        ['ctCrew', hiddenCrewId, 'placement', { parentId: deptA, rank: 'a0HiddenA' }],
      ]);
      editContacts(fork, repB, [
        ['ctCrew', liveCrewId, 'departmentId', deptB],
        ['ctCrew', liveCrewId, 'placement', { parentId: deptB, rank: 'a0LiveB' }],
        ['ctCrew', hiddenCrewId, 'departmentId', deptB],
        ['ctCrew', hiddenCrewId, 'placement', { parentId: deptB, rank: 'a0HiddenB' }],
      ]);
      Y.applyUpdate(sync.document, Y.encodeStateAsUpdate(fork));
    } finally {
      fork.destroy();
    }
    await expect.poll(() => sync.provider.hasUnsyncedChanges).toBe(false);

    await command(page, 'Open Contacts');
    await contactsView(page).getByRole('button', { name: 'Crew Conflict Jordan', exact: true }).click();
    await contactsView(page).getByText('Conflicting fields on unavailable records', { exact: true }).click();

    const liveRow = contactsView(page).locator('[data-contact-assignment]').filter({ hasText: 'Live Operator' });
    await liveRow.getByRole('button', { name: /Use department: Camera|Keep current department: Camera/ }).click();
    await expect.poll(() => {
      const proj = projectContacts(sync.document);
      const row = proj.crew.find(r => r.id === liveCrewId);
      return row ? { dept: row.departmentId, warnings: row.warnings } : null;
    }).toEqual({ dept: deptA, warnings: [] });

    const hiddenDetails = contactsView(page).locator('details').filter({ hasText: 'Conflicting fields on unavailable records' });
    await hiddenDetails.getByRole('button', { name: /Use department: Camera|Keep current department: Camera/ }).click();
    await expect.poll(() =>
      projectContacts(sync.document).hiddenConflicts.some(item => item.map === 'ctCrew' && item.id === hiddenCrewId)
    ).toBe(false);
  } finally {
    sync.close();
  }
});

test('Fix 6 BUG: raw order values (Position <rank>) must NOT be displayed for conflicting placement on live or unavailable crew records', async ({ page }) => {
  test.setTimeout(90_000);
  const { projectId } = await shotProject(page);
  const sync = await connect(page, projectId);
  const repA = { writer: 'qa6cc-fix6b-a', clock: 0 };
  const repB = { writer: 'qa6cc-fix6b-b', clock: 0 };

  try {
    const personId = addContactRecord(sync.document, repA, 'ctPeople', { displayName: 'Raw Rank Jordan' });
    const deptA = addContactRecord(sync.document, repA, 'ctDepartments', { name: 'Camera' });
    const deptB = addContactRecord(sync.document, repA, 'ctDepartments', { name: 'Lighting' });
    const liveCrewId = addContactRecord(sync.document, repA, 'ctCrew', {
      personId, departmentId: deptA, job: 'Live Operator', startDate: null, endDate: null,
    });
    const hiddenCrewId = addContactRecord(sync.document, repA, 'ctCrew', {
      personId, departmentId: deptA, job: 'Hidden Best Boy', startDate: null, endDate: null,
    });

    const rawRankLiveA = 'a0LiveSentinelA';
    const rawRankLiveB = 'a0LiveSentinelB';
    const rawRankHiddenA = 'a0HiddenSentinelA';
    const rawRankHiddenB = 'a0HiddenSentinelB';

    const fork = new Y.Doc();
    try {
      Y.applyUpdate(fork, Y.encodeStateAsUpdate(sync.document));
      editContacts(sync.document, repA, [
        ['ctCrew', liveCrewId, 'departmentId', deptA],
        ['ctCrew', liveCrewId, 'placement', { parentId: deptA, rank: rawRankLiveA }],
        ['ctCrew', hiddenCrewId, 'exists', false],
        ['ctCrew', hiddenCrewId, 'departmentId', deptA],
        ['ctCrew', hiddenCrewId, 'placement', { parentId: deptA, rank: rawRankHiddenA }],
      ]);
      editContacts(fork, repB, [
        ['ctCrew', liveCrewId, 'departmentId', deptB],
        ['ctCrew', liveCrewId, 'placement', { parentId: deptB, rank: rawRankLiveB }],
        ['ctCrew', hiddenCrewId, 'departmentId', deptB],
        ['ctCrew', hiddenCrewId, 'placement', { parentId: deptB, rank: rawRankHiddenB }],
      ]);
      Y.applyUpdate(sync.document, Y.encodeStateAsUpdate(fork));
    } finally {
      fork.destroy();
    }
    await expect.poll(() => sync.provider.hasUnsyncedChanges).toBe(false);

    await command(page, 'Open Contacts');
    await contactsView(page).getByRole('button', { name: 'Raw Rank Jordan', exact: true }).click();
    await contactsView(page).getByText('Conflicting fields on unavailable records', { exact: true }).click();

    const workspaceText = await contactsView(page).innerText();
    expect(workspaceText).not.toContain(rawRankLiveA);
    expect(workspaceText).not.toContain(rawRankLiveB);
    expect(workspaceText).not.toContain(rawRankHiddenA);
    expect(workspaceText).not.toContain(rawRankHiddenB);
  } finally {
    sync.close();
  }
});
