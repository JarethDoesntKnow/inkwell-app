import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { HocuspocusProvider } from '@hocuspocus/provider';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { addContactRecord, projectContacts, updateContactAssignment } from '@inkwell/shared/modules/contacts';
import { createCallSheet, editCallSheet, projectCallSheets } from '@inkwell/shared/modules/call-sheets';
import { createSchedule, createShootDay, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';
import { shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block', actionTimeout: 8_000 });

const contacts = (page: Page) => page.locator('.contacts-shell:visible');
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });

async function open(page: Page, name: string) {
  await page.getByRole('button', { name: 'Command palette (Ctrl/Cmd+P)', exact: true }).click();
  const palette = dialog(page, 'Command palette');
  await palette.getByRole('combobox').fill(name);
  await palette.getByRole('option').filter({ hasText: name }).first().click();
  await expect(palette).toHaveCount(0);
}

async function sync(page: Page, projectId: string) {
  const session = (await page.context().cookies()).find(cookie => cookie.name === 'inkwell_session')!;
  const document = new Y.Doc();
  const provider = new HocuspocusProvider({
    name: 'project:' + projectId,
    url: 'ws://localhost:' + process.env.E2E_PORT + '/collab',
    token: session.value + ':0',
    document,
    WebSocketPolyfill: WebSocket,
  });
  const close = () => { provider.destroy(); document.destroy(); };
  try {
    await expect.poll(() => provider.isSynced).toBe(true);
  } catch (error) {
    close();
    throw error;
  }
  return { document, provider, close, flush: () => expect.poll(() => provider.hasUnsyncedChanges).toBe(false) };
}

test('Bug 1: Retry release count in Permission dialog keeps focus inside the modal while reloading', async ({ page }) => {
  const { projectId } = await shotProject(page);
  const actor = await sync(page, projectId);
  try {
    addContactRecord(actor.document, { writer: 'qa6r2b-bug1', clock: 0 }, 'ctPeople', { displayName: 'Retry Focus Person' });
    await actor.flush();

    let calls = 0;
    let resumeRetry!: () => void;
    const heldRetry = new Promise<void>(resolve => { resumeRetry = resolve; });
    await page.route('**/api/projects/' + projectId + '/callsheets/releases', async route => {
      calls++;
      if (calls === 1) await route.fulfill({ status: 503, json: { error: 'Unavailable' } });
      else { await heldRetry; await route.continue(); }
    });

    await open(page, 'Open Contacts');
    await contacts(page).getByRole('button', { name: 'Retry Focus Person', exact: true }).click();
    await contacts(page).getByLabel('Allow phone on approved public contact cards').click();

    const perm = dialog(page, 'Change public contact permission');
    const retryBtn = perm.getByRole('button', { name: 'Retry release count' });
    await retryBtn.focus();
    await expect(retryBtn).toBeFocused();
    await retryBtn.press('Enter');
    await expect(perm.getByRole('status')).toHaveText('Checking published releases…');

    const activeInsideDialog = await perm.evaluate(el => el.contains(document.activeElement));
    resumeRetry();
    expect(activeInsideDialog, 'Activating Retry release count must not drop focus out of the modal to document.body').toBe(true);
  } finally {
    actor.close();
  }
});

test('Bug 2: Retry loading links in ShareDialog keeps focus inside the modal while reloading', async ({ page }) => {
  const { projectId } = await shotProject(page);
  const actor = await sync(page, projectId);
  const writer = { writer: 'qa6r2b-bug2', clock: 0 };
  try {
    const schedule = createSchedule(actor.document, writer, 'Prod', []);
    createShootDay(actor.document, writer, schedule, 'Stage', 'America/Toronto', undefined, {
      date: '2026-11-29', generalCall: { minute: 420, dayOffset: 0, fold: null },
    });
    const day = projectSchedule(actor.document).days[0];
    const sheetId = createCallSheet(actor.document, writer, day);
    await actor.flush();

    await open(page, 'Open Call Sheets');
    await page.locator('.cs-shell:visible').getByRole('button', { name: 'Stage', exact: true }).click();
    await page.getByRole('button', { name: 'Publish…', exact: true }).click();
    const pub = dialog(page, 'Publish call sheet');
    await pub.getByLabel('Acknowledge remaining warnings').check();
    await pub.getByRole('button', { name: 'Publish release' }).click();
    await expect(page.getByRole('region', { name: /^Call sheet release/ })).toBeVisible();

    let calls = 0;
    let resumeRetry!: () => void;
    const heldRetry = new Promise<void>(resolve => { resumeRetry = resolve; });
    await page.route('**/api/projects/' + projectId + '/callsheets/releases/*/grants', async route => {
      calls++;
      if (calls === 1) await route.fulfill({ status: 503, json: { error: 'Unavailable' } });
      else { await heldRetry; await route.continue(); }
    });

    await page.getByRole('button', { name: 'Manage links…', exact: true }).click();
    const share = dialog(page, 'Call sheet links');
    const retryBtn = share.getByRole('button', { name: 'Retry loading links' });
    await retryBtn.focus();
    await expect(retryBtn).toBeFocused();
    await retryBtn.press('Enter');
    await expect(share.getByRole('status')).toHaveText('Loading links…');

    const activeInsideDialog = await share.evaluate(el => el.contains(document.activeElement));
    resumeRetry();
    expect(activeInsideDialog, 'Activating Retry loading links must not drop focus out of the modal to document.body').toBe(true);
    expect(sheetId).toBeTruthy();
  } finally {
    actor.close();
  }
});

test('Bug 3: confirming the winning value in Edit assignment resolves a concurrent assignment conflict', async ({ page }) => {
  const { projectId } = await shotProject(page);
  const actor = await sync(page, projectId);
  const wA = { writer: 'qa6r2b-assign-a', clock: 0 };
  const wB = { writer: 'qa6r2b-assign-b', clock: 0 };
  try {
    const person = addContactRecord(actor.document, wA, 'ctPeople', { displayName: 'Grip Lead' });
    const dept = addContactRecord(actor.document, wA, 'ctDepartments', { name: 'Grip' });
    const crew = addContactRecord(actor.document, wA, 'ctCrew', { personId: person, departmentId: dept, job: 'Grip' });

    const offline = new Y.Doc();
    Y.applyUpdate(offline, Y.encodeStateAsUpdate(actor.document));
    const sv = Y.encodeStateVector(offline);
    updateContactAssignment(actor.document, wA, 'ctCrew', crew, { job: 'Key Grip' });
    updateContactAssignment(offline, wB, 'ctCrew', crew, { job: 'Best Boy Grip' });
    Y.applyUpdate(actor.document, Y.encodeStateAsUpdate(offline, sv));
    offline.destroy();
    await actor.flush();

    expect(projectContacts(actor.document).crew[0].warnings).toContain('Conflicting job');

    await open(page, 'Open Contacts');
    await contacts(page).getByRole('button', { name: 'Grip Lead', exact: true }).click();
    await expect(contacts(page)).toContainText('Conflicting job');

    await contacts(page).getByRole('button', { name: /^Edit / }).click();
    const form = dialog(page, 'Edit assignment');
    await form.getByRole('button', { name: 'Save assignment' }).click();
    await expect(form).toHaveCount(0);

    await expect(contacts(page)).not.toContainText('Conflicting job');
  } finally {
    actor.close();
  }
});

test('Bug 4: PublishDialog resets warning acknowledgment after an ABA sheet edit arriving in one batch', async ({ page }) => {
  const { projectId } = await shotProject(page);
  const actor = await sync(page, projectId);
  const w = { writer: 'qa6r2b-pub-aba', clock: 0 };
  try {
    const schedule = createSchedule(actor.document, w, 'Prod', []);
    createShootDay(actor.document, w, schedule, 'Stage ABA', 'America/Toronto', undefined, {
      date: '2026-11-29', generalCall: { minute: 420, dayOffset: 0, fold: null },
    });
    const day = projectSchedule(actor.document).days[0];
    const sheetId = createCallSheet(actor.document, w, day);
    await actor.flush();

    await open(page, 'Open Call Sheets');
    await page.locator('.cs-shell:visible').getByRole('button', { name: 'Stage ABA', exact: true }).click();
    await page.getByRole('button', { name: 'Publish…', exact: true }).click();
    const pub = dialog(page, 'Publish call sheet');
    const ack = pub.getByLabel('Acknowledge remaining warnings');
    await ack.check();
    await expect(ack).toBeChecked();

    // Peer edits sheet title away and back in one offline sync batch (two new ops, same final value)
    const originalTitle = projectCallSheets(actor.document).sheets.find(s => s.id === sheetId)!.title;
    const offline = new Y.Doc();
    Y.applyUpdate(offline, Y.encodeStateAsUpdate(actor.document));
    const sv = Y.encodeStateVector(offline);
    editCallSheet(offline, { writer: 'qa6r2b-peer', clock: 10 }, [['csSheets', sheetId, 'title', 'Temp Title']]);
    editCallSheet(offline, { writer: 'qa6r2b-peer', clock: 12 }, [['csSheets', sheetId, 'title', originalTitle]]);
    Y.applyUpdate(actor.document, Y.encodeStateAsUpdate(offline, sv));
    offline.destroy();
    await actor.flush();

    await expect(ack, 'Intervening ABA edit on the draft must invalidate prior PublishDialog acknowledgment').not.toBeChecked();
  } finally {
    actor.close();
  }
});

test('Bug 5: Private Contacts archive restore preserves the "Contacts restored." confirmation across document replacement', async ({ page }, info) => {
  const { projectId } = await shotProject(page);
  const actor = await sync(page, projectId);
  try {
    addContactRecord(actor.document, { writer: 'qa6r2b-bug5', clock: 0 }, 'ctPeople', { displayName: 'Archive Restore Target' });
    await actor.flush();

    const archiveJson = await (await page.request.get('/api/projects/' + projectId + '/contacts/archive')).text();
    const archivePath = info.outputPath('bug5-archive.json');
    mkdirSync(dirname(archivePath), { recursive: true });
    writeFileSync(archivePath, archiveJson);

    await open(page, 'Open Contacts');
    await contacts(page).getByRole('button', { name: 'Private archive', exact: true }).click();
    const archDialog = dialog(page, 'Private Contacts archive');
    await archDialog.getByLabel('Contacts archive').setInputFiles(archivePath);
    await expect(archDialog).toContainText('Selected archive: bug5-archive.json');

    const restoreDone = page.waitForResponse(res => res.url().endsWith('/contacts/archive') && res.request().method() === 'POST');
    await archDialog.getByRole('button', { name: 'Restore Contacts from archive' }).click();
    expect((await restoreDone).status()).toBe(200);

    await expect(archDialog).toBeVisible();
    await expect(archDialog.getByRole('status')).toHaveText('Contacts restored.');
  } finally {
    actor.close();
  }
});
