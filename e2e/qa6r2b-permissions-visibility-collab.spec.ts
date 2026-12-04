import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type APIResponse, type Page, type TestInfo } from '@playwright/test';
import { HocuspocusProvider, MessageType, type onMessageParameters } from '@hocuspocus/provider';
import WebSocket from 'ws';
import * as Y from 'yjs';
import {
  addContactRecord, contactText, departmentOrder, editContacts, mergeContacts, projectContacts,
  refreshDepartmentPositions, updateContactAssignment,
} from '@inkwell/shared/modules/contacts';
import {
  addSheetRow, createCallSheet, daySource, draftDigest, editCallSheet, projectCallSheets, publicContactBasis,
  sheetText,
} from '@inkwell/shared/modules/call-sheets';
import { createSchedule, createShootDay, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';
import { newUserContext } from './helpers';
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

async function pdfText(response: APIResponse, info: TestInfo, label: string) {
  expect(response).toBeOK();
  const file = info.outputPath(label + '.pdf');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, await response.body());
  expect(execFileSync('pdfinfo', ['-url', file], { encoding: 'utf8' }).trim()).toBe('Page  Type          URL');
  return execFileSync('pdftotext', [file, '-'], { encoding: 'utf8' });
}

test('CT11 CT16: permission, archive restore, publish, share, and release archive dialogs stay focusable-inert while loading and retry on failure', async ({ page }, info) => {
  const { projectId } = await shotProject(page);
  const actor = await sync(page, projectId);
  const writer = { writer: 'qa6r2b-dialogs', clock: 0 };
  const { document } = actor;
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));

  try {
    const person = addContactRecord(document, writer, 'ctPeople', {
      displayName: 'Dialog Tester',
      workPhone: '+1-555-0199',
    });
    const schedule = createSchedule(document, writer, 'Dialog Prod', []);
    createShootDay(document, writer, schedule, 'Dialog Stage', 'America/Toronto', undefined, {
      date: '2026-11-29',
      generalCall: { minute: 420, dayOffset: 0, fold: null },
    });
    const day = projectSchedule(document).days[0];
    const sheetId = createCallSheet(document, writer, day);
    addSheetRow(document, writer, sheetId, 'csRecipients', { displayName: 'Dialog Tester', contactId: person });
    await actor.flush();

    // 1. Permission confirmation: loading -> focusable & inert -> 503 failure -> retry -> succeeds + ABA staleness
    await open(page, 'Open Contacts');
    await contacts(page).getByRole('button', { name: 'Dialog Tester', exact: true }).click();
    let releaseCalls = 0;
    let resumeReleases!: () => void;
    const heldReleases = new Promise<void>(resolve => { resumeReleases = resolve; });
    await page.route('**/api/projects/' + projectId + '/callsheets/releases', async route => {
      releaseCalls++;
      if (releaseCalls === 1) {
        await heldReleases;
        await route.fulfill({ status: 503, json: { error: 'Temporary outage' } });
      } else {
        await route.continue();
      }
    });

    const permToggle = contacts(page).getByLabel('Allow phone on approved public contact cards');
    await permToggle.click();
    const permDialog = dialog(page, 'Change public contact permission');
    const permConfirm = permDialog.getByRole('button', { name: 'Confirm permission' });
    await expect(permDialog.getByRole('status')).toHaveText('Checking published releases…');
    await expect(permConfirm).toHaveAttribute('aria-disabled', 'true');
    await permConfirm.focus();
    await expect(permConfirm).toBeFocused();
    await permConfirm.press('Enter');
    await expect(permDialog).toBeVisible();
    expect(projectContacts(document).byPerson.get(person)?.allowPublicPhone).toBe(false);
    await permDialog.screenshot({ path: info.outputPath('dialog-permission-loading.png') });

    resumeReleases();
    await expect(permDialog.getByRole('status')).toHaveText('Release count is unavailable.');
    await expect(permConfirm).toHaveAttribute('aria-disabled', 'true');
    await permConfirm.focus();
    await expect(permConfirm).toBeFocused();
    await permConfirm.press('Enter');
    await expect(permDialog).toBeVisible();

    await permDialog.getByRole('button', { name: 'Retry release count' }).click();
    await expect(permDialog.getByRole('status')).toHaveText('This project has 0 published releases.');
    await expect(permConfirm).toHaveAttribute('aria-disabled', 'false');
    await permConfirm.click();
    await expect(permDialog).toHaveCount(0);
    await expect.poll(() => projectContacts(document).byPerson.get(person)?.allowPublicPhone).toBe(true);
    await page.unroute('**/api/projects/' + projectId + '/callsheets/releases');

    // Verify ABA permission staleness while dialog is open
    await permToggle.click();
    await expect(permDialog.getByRole('status')).toHaveText('This project has 0 published releases.');
    editContacts(document, writer, [['ctPeople', person, 'allowPublicPhone', false]]);
    editContacts(document, writer, [['ctPeople', person, 'allowPublicPhone', true]]);
    await expect(permDialog.getByRole('alert')).toContainText('permission changed while you reviewed it');
    await expect(permConfirm).toHaveAttribute('aria-disabled', 'true');
    await permConfirm.focus();
    await permConfirm.press('Enter');
    await expect(permDialog).toBeVisible();
    await permDialog.getByRole('button', { name: 'Close', exact: true }).click();

    // 2. Archive restore dialog: focusable & inert while empty/in-flight -> 503 failure -> retry succeeds
    const archiveJson = await (await page.request.get('/api/projects/' + projectId + '/contacts/archive')).text();
    const archivePath = info.outputPath('contacts-archive.json');
    mkdirSync(dirname(archivePath), { recursive: true });
    writeFileSync(archivePath, archiveJson);

    let archivePosts = 0;
    let resumeArchive!: () => void;
    const heldArchive = new Promise<void>(resolve => { resumeArchive = resolve; });
    await page.route('**/api/projects/' + projectId + '/contacts/archive', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      archivePosts++;
      if (archivePosts === 1) {
        await heldArchive;
        await route.fulfill({ status: 503, json: { error: 'Archive write failed' } });
      } else {
        await route.continue();
      }
    });

    await contacts(page).getByRole('button', { name: 'Private archive', exact: true }).click();
    const archDialog = dialog(page, 'Private Contacts archive');
    const restoreBtn = archDialog.getByRole('button', { name: 'Restore Contacts from archive' });
    await expect(restoreBtn).toHaveAttribute('aria-disabled', 'true');
    await restoreBtn.focus();
    await expect(restoreBtn).toBeFocused();
    await restoreBtn.press('Enter');
    expect(archivePosts).toBe(0);

    await archDialog.getByLabel('Contacts archive').setInputFiles(archivePath);
    await expect(archDialog).toContainText('Selected archive: contacts-archive.json');
    await expect(restoreBtn).toHaveAttribute('aria-disabled', 'false');
    await restoreBtn.click();
    await expect(archDialog.getByRole('status')).toHaveText('Restoring Contacts…');
    await expect(restoreBtn).toHaveAttribute('aria-disabled', 'true');
    await restoreBtn.focus();
    await expect(restoreBtn).toBeFocused();
    await restoreBtn.press('Enter');
    expect(archivePosts).toBe(1);

    resumeArchive();
    await expect(archDialog.getByRole('alert')).toContainText('Archive write failed');
    await expect(restoreBtn).toHaveAttribute('aria-disabled', 'false');
    const restoreOk = page.waitForResponse(res => res.url().endsWith('/contacts/archive') && res.request().method() === 'POST');
    await restoreBtn.click();
    expect((await restoreOk).status()).toBe(200);
    expect(archivePosts).toBe(2);
    await expect(archDialog).toBeVisible();
    await archDialog.getByRole('button', { name: 'Close', exact: true }).click();
    await page.unroute('**/api/projects/' + projectId + '/contacts/archive');

    // 3. Publish dialog: offline wait -> focusable & inert -> in-flight focusable & inert -> 503 -> retry succeeds
    await open(page, 'Open Call Sheets');
    await page.locator('.cs-shell:visible').getByRole('button', { name: 'Dialog Stage', exact: true }).click();
    await page.getByRole('button', { name: 'Publish…', exact: true }).click();
    const pubDialog = dialog(page, 'Publish call sheet');
    const pubBtn = pubDialog.getByRole('button', { name: 'Publish release' });
    // Warnings exist (weather unavailable / set address) -> inert until acknowledged
    await expect(pubBtn).toHaveAttribute('aria-disabled', 'true');
    await pubBtn.focus();
    await expect(pubBtn).toBeFocused();
    await pubDialog.getByLabel('Acknowledge remaining warnings').check();
    await expect(pubBtn).toHaveAttribute('aria-disabled', 'false');

    // Simulate going offline while publish dialog is open
    await page.evaluate(pid => {
      type Socket = { connect(): Promise<void>; disconnect(): void; resume?: () => Promise<void> };
      const state = globalThis as unknown as { __inkConns: Map<string, { provider: { configuration: { websocketProvider: Socket } } }> };
      const socket = state.__inkConns.get('project:' + pid)!.provider.configuration.websocketProvider;
      socket.resume = socket.connect;
      socket.connect = async () => {};
      socket.disconnect();
    }, projectId);
    await expect(pubDialog.getByRole('status')).toContainText('Waiting for the draft and day source to sync');
    await expect(pubBtn).toHaveAttribute('aria-disabled', 'true');
    await pubBtn.focus();
    await expect(pubBtn).toBeFocused();

    // Reconnect and verify in-flight + 503 retry
    await page.evaluate(pid => {
      type Socket = { connect(): Promise<void>; resume?: () => Promise<void> };
      const state = globalThis as unknown as { __inkConns: Map<string, { provider: { configuration: { websocketProvider: Socket } } }> };
      const socket = state.__inkConns.get('project:' + pid)!.provider.configuration.websocketProvider;
      socket.connect = socket.resume!;
      void socket.connect();
    }, projectId);
    await expect(pubBtn).toHaveAttribute('aria-disabled', 'false');

    let pubPosts = 0;
    let resumePub!: () => void;
    const heldPub = new Promise<void>(resolve => { resumePub = resolve; });
    await page.route('**/api/projects/' + projectId + '/callsheets/' + sheetId + '/publish', async route => {
      pubPosts++;
      if (pubPosts === 1) {
        await heldPub;
        await route.fulfill({ status: 503, json: { error: 'Publish unavailable' } });
      } else {
        await route.continue();
      }
    });

    await pubBtn.click();
    await expect(pubBtn).toHaveAttribute('aria-disabled', 'true');
    await expect(pubBtn).toHaveAttribute('aria-busy', 'true');
    await pubBtn.focus();
    await expect(pubBtn).toBeFocused();
    await pubBtn.press('Enter');
    expect(pubPosts).toBe(1);

    resumePub();
    await expect(pubDialog.getByRole('alert')).toContainText('Publish unavailable');
    await expect(pubBtn).toHaveAttribute('aria-disabled', 'false');
    await pubBtn.click();
    await expect(pubDialog).toHaveCount(0);
    await expect(page.getByRole('region', { name: /^Call sheet release/ })).toBeVisible();
    await page.unroute('**/api/projects/' + projectId + '/callsheets/' + sheetId + '/publish');

    // 4. Share dialog: loading grants -> focusable & inert -> 503 -> Retry loading links -> create link 503 -> retry succeeds
    let grantGets = 0;
    let grantPosts = 0;
    let resumeGrantGet!: () => void;
    const heldGrantGet = new Promise<void>(resolve => { resumeGrantGet = resolve; });
    await page.route('**/api/projects/' + projectId + '/callsheets/releases/*/grants', async route => {
      if (route.request().method() === 'GET') {
        grantGets++;
        if (grantGets === 1) {
          await heldGrantGet;
          await route.fulfill({ status: 503, json: { error: 'Links unavailable' } });
        } else {
          await route.continue();
        }
      } else if (route.request().method() === 'POST') {
        grantPosts++;
        if (grantPosts === 1) {
          await route.fulfill({ status: 503, json: { error: 'Could not create link' } });
        } else {
          await route.continue();
        }
      } else {
        await route.continue();
      }
    });

    await page.getByRole('button', { name: 'Manage links…', exact: true }).click();
    const shareDialog = dialog(page, 'Call sheet links');
    const createLink = shareDialog.getByRole('button', { name: 'Create link' });
    await expect(shareDialog.getByRole('status')).toHaveText('Loading links…');
    await expect(createLink).toHaveAttribute('aria-disabled', 'true');
    await createLink.focus();
    await expect(createLink).toBeFocused();
    await createLink.press('Enter');
    expect(grantPosts).toBe(0);

    resumeGrantGet();
    await expect(shareDialog.getByRole('alert')).toContainText('Links unavailable');
    await expect(createLink).toHaveAttribute('aria-disabled', 'true');
    await shareDialog.screenshot({ path: info.outputPath('dialog-share-failed.png') });
    await shareDialog.getByRole('button', { name: 'Retry loading links' }).click();
    await expect(createLink).toHaveAttribute('aria-disabled', 'false');

    await createLink.click();
    await expect(shareDialog.getByRole('alert')).toContainText('Could not create link');
    await createLink.click();
    await expect(shareDialog.getByRole('status')).toContainText('Link created.');
    await shareDialog.getByRole('button', { name: 'Close', exact: true }).click();
    await page.unroute('**/api/projects/' + projectId + '/callsheets/releases/*/grants');

    // 5. Release archive dialog: in-flight focusable & inert -> 503 -> retry succeeds
    let archiveDeletes = 0;
    let resumeDelete!: () => void;
    const heldDelete = new Promise<void>(resolve => { resumeDelete = resolve; });
    await page.route('**/api/projects/' + projectId + '/callsheets/releases/*', async route => {
      if (route.request().method() !== 'DELETE') return route.continue();
      archiveDeletes++;
      if (archiveDeletes === 1) {
        await heldDelete;
        await route.fulfill({ status: 503, json: { error: 'Archive release failed' } });
      } else {
        await route.continue();
      }
    });

    await page.getByRole('button', { name: 'Archive release…', exact: true }).click();
    const relArchDialog = dialog(page, 'Archive release');
    const relArchBtn = relArchDialog.getByRole('button', { name: 'Archive and revoke links' });
    await relArchBtn.click();
    await expect(relArchBtn).toHaveAttribute('aria-disabled', 'true');
    await relArchBtn.focus();
    await expect(relArchBtn).toBeFocused();
    await relArchBtn.press('Enter');
    expect(archiveDeletes).toBe(1);

    resumeDelete();
    await expect(relArchDialog.getByRole('alert')).toContainText('Archive release failed');
    await expect(relArchBtn).toHaveAttribute('aria-disabled', 'false');
    await relArchBtn.click();
    await expect(relArchDialog).toHaveCount(0);
    await expect(page.getByRole('region', { name: /^Call sheet release/ })).toContainText('Archived');
    await page.unroute('**/api/projects/' + projectId + '/callsheets/releases/*');

    expect(errors).toEqual([]);
  } finally {
    actor.close();
  }
});

test('CT6 CT16: public call sheet JSON, HTML, and PDF enforce approval-basis ABA invalidation and exclude sentinels', async ({ page, browser }, info) => {
  const { projectId } = await shotProject(page);
  const actor = await sync(page, projectId);
  const guest = await browser.newContext();
  const publicPage = await guest.newPage();
  const writer = { writer: 'qa6r2b-public', clock: 0 };
  const { document } = actor;
  const approvedPhone = '+1-555-0188';
  const tempPhone = '+1-555-0177';
  const sentinels = /PRIVATE-EMAIL-R2|PRIVATE-NOTES-R2|PRIVATE-COMPANY-R2|PRIVATE-SHEET-NOTES-R2|PRIVATE-RECIPIENT-PHONE-R2|PRIVATE-OTHER-INSTR-R2/;

  try {
    const person = addContactRecord(document, writer, 'ctPeople', {
      displayName: 'Line Producer R2',
      workPhone: approvedPhone,
      workEmail: 'PRIVATE-EMAIL-R2@example.test',
      company: 'PRIVATE-COMPANY-R2',
      allowPublicPhone: true,
      allowPublicEmail: false,
    });
    document.getText(contactText(person)).insert(0, 'PRIVATE-NOTES-R2');
    const schedule = createSchedule(document, writer, 'R2 Prod', []);
    createShootDay(document, writer, schedule, 'Stage R2', 'America/Toronto', undefined, {
      date: '2026-11-29',
      generalCall: { minute: 420, dayOffset: 0, fold: null },
    });
    const day = projectSchedule(document).days[0];
    const sheetId = createCallSheet(document, writer, day);
    document.getText(sheetText(sheetId, 'privateNotes')).insert(0, 'PRIVATE-SHEET-NOTES-R2');
    const recipient = addSheetRow(document, writer, sheetId, 'csRecipients', {
      displayName: 'Line Producer R2',
      contactId: person,
      phone: 'PRIVATE-RECIPIENT-PHONE-R2',
      email: 'PRIVATE-EMAIL-R2@example.test',
    });
    const other = addSheetRow(document, writer, sheetId, 'csRecipients', { displayName: 'Second Crew R2' });
    document.getText(sheetText(other, 'instructions')).insert(0, 'PRIVATE-OTHER-INSTR-R2');
    const card = addSheetRow(document, writer, sheetId, 'csPublicContacts', { contactId: person });
    await actor.flush();

    await open(page, 'Open Call Sheets');
    await page.locator('.cs-shell:visible').getByRole('button', { name: 'Stage R2', exact: true }).click();
    const draft = page.getByRole('region', { name: /^Call sheet draft/ });
    const cardGroup = draft.getByRole('group', { name: 'Contact 1', exact: true });
    await cardGroup.getByRole('button', { name: 'Compare contact details' }).click();
    const compare = dialog(page, 'Compare copied contact details');
    await expect(compare).toContainText(approvedPhone);
    await expect(compare).not.toContainText('PRIVATE-EMAIL-R2');
    await compare.getByLabel('Copy name', { exact: true }).check();
    await compare.getByLabel('Copy phone', { exact: true }).check();
    await compare.getByRole('button', { name: 'Accept selected contact details' }).click();

    const approveBox = draft.getByLabel('Approve these details for public links');
    await approveBox.check();
    await expect.poll(() => projectCallSheets(document).sheets[0].publicContacts[0].approved).toBe(true);
    await actor.flush();

    const publishGrant = async (recipientId: string | null) => {
      const sheet = projectCallSheets(document).sheets.find(s => s.id === sheetId)!;
      const pubRes = await page.request.post('/api/projects/' + projectId + '/callsheets/' + sheetId + '/publish', {
        data: { key: crypto.randomUUID(), draftHash: await draftDigest(sheet), dayHash: daySource(day).sourceHash, acknowledge: true },
      });
      expect(pubRes).toBeOK();
      const { release } = await pubRes.json();
      const grantRes = await page.request.post('/api/projects/' + projectId + '/callsheets/releases/' + release.id + '/grants', {
        data: { recipientId },
      });
      expect(grantRes).toBeOK();
      const { grant } = await grantRes.json();
      return { url: grant.url as string, api: '/api/public/callsheets/' + grant.url.split('/').at(-1) };
    };

    // Release 1 (approved): JSON, HTML, PDF show approved phone and zero sentinels
    const r1 = await publishGrant(recipient);
    const r1Json = await guest.request.get(r1.api + '/view');
    expect(r1Json).toBeOK();
    expect(r1Json.headers()['cache-control']).toContain('no-store');
    const r1Body = await r1Json.json();
    expect(r1Body.data.contacts).toEqual([{ label: 'Line Producer R2', phone: approvedPhone, email: '' }]);
    expect(JSON.stringify(r1Body)).not.toMatch(sentinels);
    expect(JSON.stringify(r1Body)).not.toContain(person);

    const htmlRes = await publicPage.goto(r1.url);
    expect(htmlRes?.headers()['cache-control']).toContain('no-store');
    expect(htmlRes?.headers()['referrer-policy']).toBe('no-referrer');
    expect(htmlRes?.headers()['x-robots-tag']).toContain('noindex');
    await expect(publicPage.getByRole('main')).toContainText(approvedPhone);
    expect(await publicPage.content()).not.toMatch(sentinels);
    await expect(publicPage.locator('a[href^="tel:"], a[href^="mailto:"]')).toHaveCount(0);
    await publicPage.screenshot({ path: info.outputPath('public-sheet-r1.png') });

    const r1Pdf = await pdfText(await guest.request.get(r1.api + '/pdf'), info, 'public-r1');
    expect(r1Pdf).toContain(approvedPhone);
    expect(r1Pdf).not.toMatch(sentinels);

    // Recipient substitution query parameter must fail closed (400 strict option rejection) without leaking data
    const badParamRes = await guest.request.get(r1.api + '/view?recipient=' + other);
    expect(badParamRes.status()).toBe(400);
    const badParamText = await badParamRes.text();
    expect(badParamText).not.toMatch(sentinels);
    expect(badParamText).not.toContain(approvedPhone);

    // Round 1 ABA approval-basis invalidation: phone changes and returns under a new op ID
    editCallSheet(document, writer, [['csPublicContacts', card, 'phone', tempPhone]]);
    editCallSheet(document, writer, [['csPublicContacts', card, 'phone', approvedPhone]]);
    await expect(approveBox).not.toBeChecked();
    await actor.flush();

    // Release 2 (unapproved after ABA): JSON, HTML, PDF omit phone AND all sentinels
    const r2 = await publishGrant(null);
    const r2Json = await guest.request.get(r2.api + '/view');
    expect(r2Json).toBeOK();
    const r2Body = await r2Json.json();
    expect(r2Body.data.contacts).toEqual([]);
    expect(JSON.stringify(r2Body)).not.toContain(approvedPhone);
    expect(JSON.stringify(r2Body)).not.toMatch(sentinels);

    await publicPage.goto(r2.url);
    await expect(publicPage.getByRole('main')).toContainText('Release 2');
    expect(await publicPage.content()).not.toContain(approvedPhone);
    expect(await publicPage.content()).not.toMatch(sentinels);

    const r2Pdf = await pdfText(await guest.request.get(r2.api + '/pdf'), info, 'public-r2');
    expect(r2Pdf).not.toContain(approvedPhone);
    expect(r2Pdf).not.toMatch(sentinels);

    // Release 1 remains immutable
    expect((await (await guest.request.get(r1.api + '/view')).json()).data.contacts)
      .toEqual([{ label: 'Line Producer R2', phone: approvedPhone, email: '' }]);
  } finally {
    actor.close();
    await guest.close();
  }
});

test('CT8: viewer cannot write by UI, HTTP, or raw sync including conflict-resolution supersedes writes and live demotion', async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  const root = '/api/projects/' + projectId;
  const ownerSync = await sync(page, projectId);
  const viewerMail = crypto.randomUUID() + '@example.test';
  const demoteMail = crypto.randomUUID() + '@example.test';
  const viewer = await newUserContext(browser, 'Viewer R2', viewerMail);
  const demoted = await newUserContext(browser, 'Demoted Editor R2', demoteMail);
  let viewerSync: Awaited<ReturnType<typeof sync>> | undefined;
  let demoteSync: Awaited<ReturnType<typeof sync>> | undefined;
  const wA = { writer: 'qa6r2b-a', clock: 0 };
  const wB = { writer: 'qa6r2b-b', clock: 0 };
  const { document } = ownerSync;

  try {
    expect(await page.request.post(root + '/members', { data: { email: viewerMail, role: 'viewer' } })).toBeOK();
    const addedDemote = await page.request.post(root + '/members', { data: { email: demoteMail, role: 'editor' } });
    expect(addedDemote).toBeOK();

    // Seed records with real concurrent conflicts across merged aliases, departments, crew, and call sheets
    const p1 = addContactRecord(document, wA, 'ctPeople', { displayName: 'Conflict Target', workPhone: '100' });
    const p2 = addContactRecord(document, wA, 'ctPeople', { displayName: 'Conflict Target', workPhone: '200' });
    const dept = addContactRecord(document, wA, 'ctDepartments', { name: 'Camera' });
    const crew = addContactRecord(document, wA, 'ctCrew', { personId: p1, departmentId: dept, job: 'AC' });
    const schedule = createSchedule(document, wA, 'Prod', []);
    createShootDay(document, wA, schedule, 'Stage', 'America/Toronto', undefined, {
      date: '2026-11-29', generalCall: { minute: 420, dayOffset: 0, fold: null },
    });
    const sheetId = createCallSheet(document, wA, projectSchedule(document).days[0]);
    const card = addSheetRow(document, wA, sheetId, 'csPublicContacts', { contactId: p1, label: 'Conflict Target', phone: '100' });
    mergeContacts(document, wA, p1, p2);

    // Inject concurrent conflict heads via offline peer doc
    const peerDoc = new Y.Doc();
    Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(document));
    const sv = Y.encodeStateVector(peerDoc);
    editContacts(document, wA, [['ctPeople', p1, 'workPhone', '300'], ['ctDepartments', dept, 'name', 'Camera A']]);
    updateContactAssignment(document, wA, 'ctCrew', crew, { job: '1st AC' });
    editContacts(peerDoc, wB, [['ctPeople', p2, 'workPhone', '400'], ['ctDepartments', dept, 'name', 'Camera B']]);
    updateContactAssignment(peerDoc, wB, 'ctCrew', crew, { job: '2nd AC' });
    Y.applyUpdate(document, Y.encodeStateAsUpdate(peerDoc, sv));
    peerDoc.destroy();
    await ownerSync.flush();

    const survivor = projectContacts(document).people[0].id;
    expect(projectContacts(document).byPerson.get(survivor)?.warnings).toContain('Conflicting workPhone');
    expect(projectContacts(document).crew[0].warnings).toContain('Conflicting job');

    const baselineContacts = await (await page.request.get(root + '/contacts/archive')).json();
    const baselineSheets = await (await page.request.get(root + '/callsheets/archive')).json();

    // Viewer UI check
    await viewer.page.goto('/p/' + projectId + '/d/' + docId);
    await open(viewer.page, 'Open Contacts');
    const vView = contacts(viewer.page);
    await vView.getByRole('button', { name: 'Conflict Target', exact: true }).click();
    // builder: Finding #11 formats conflict warnings in the UI using human-readable field labels ("Conflicting work phone").
    await expect(vView).toContainText('Conflicting work phone');
    await expect(vView.getByRole('textbox', { name: /^Work phone/ })).toHaveAttribute('readonly', '');
    await expect(vView.getByLabel('Allow phone on approved public contact cards')).toBeDisabled();
    for (const btn of ['New person', 'Assign cast', 'Assign crew', 'Undo', 'Archive person', 'Merge duplicate']) {
      await expect(vView.getByRole('button', { name: btn, exact: true })).toHaveCount(0);
    }

    // Viewer HTTP writes denied
    expect((await viewer.page.request.post(root + '/contacts/archive', { data: baselineContacts })).status()).toBe(403);
    expect((await viewer.page.request.post(root + '/callsheets/archive', { data: baselineSheets })).status()).toBe(403);
    expect((await viewer.page.request.post(root + '/callsheets/' + sheetId + '/publish', { data: {} })).status()).toBe(403);

    // Viewer raw sync updates including conflict-resolution supersedes writes
    viewerSync = await sync(viewer.page, projectId);
    const vDoc = viewerSync.document;
    const vw = { writer: 'qa6r2b-viewer', clock: 50 };
    const basis = publicContactBasis(projectCallSheets(vDoc).registers.get('csPublicContacts')!, card);
    const deptBasis = departmentOrder(vDoc).basis;
    const attempts = [
      () => editContacts(vDoc, vw, [['ctPeople', survivor, 'workPhone', 'VIEWER-RESOLVED']]),
      () => editContacts(vDoc, vw, [['ctDepartments', dept, 'name', 'Viewer Dept']]),
      () => updateContactAssignment(vDoc, vw, 'ctCrew', crew, { job: 'Viewer Resolved AC' }),
      () => refreshDepartmentPositions(vDoc, vw, deptBasis),
      () => vDoc.getText(contactText(survivor)).insert(0, 'VIEWER-NOTE'),
      () => editCallSheet(vDoc, vw, [
        ['csPublicContacts', card, 'approved', true],
        ['csPublicContacts', card, 'approval', { label: 'Conflict Target', phone: '100', email: '', basis }],
      ]),
    ];
    const statuses: number[] = [];
    const onMsg = ({ message }: onMessageParameters) => {
      message.readVarString();
      if (message.readVarUint() === MessageType.SyncStatus) statuses.push(message.readVarUint());
    };
    viewerSync.provider.on('message', onMsg);
    for (const [i, mutate] of attempts.entries()) {
      mutate();
      await expect.poll(() => statuses.length).toBe(i + 1);
    }
    viewerSync.provider.off('message', onMsg);
    expect(statuses).toEqual(attempts.map(() => 0));

    // Live demotion of an active editor socket before sending a conflict-resolution write
    demoteSync = await sync(demoted.page, projectId);
    const members = await (await page.request.get(root + '/members')).json() as { members: { id: string; email: string }[] };
    const demoteUser = members.members.find(m => m.email === demoteMail)!;
    expect(await page.request.patch(root + '/members/' + demoteUser.id, { data: { role: 'viewer' } })).toBeOK();
    await new Promise(resolve => setTimeout(resolve, 200));

    const demoteStatuses: number[] = [];
    const onDemoteMsg = ({ message }: onMessageParameters) => {
      message.readVarString();
      if (message.readVarUint() === MessageType.SyncStatus) demoteStatuses.push(message.readVarUint());
    };
    demoteSync.provider.on('message', onDemoteMsg);
    editContacts(demoteSync.document, { writer: 'qa6r2b-demoted', clock: 99 }, [['ctPeople', survivor, 'workPhone', 'DEMOTED-RESOLVE']]);
    await expect.poll(() => demoteStatuses.length).toBe(1);
    demoteSync.provider.off('message', onDemoteMsg);
    expect(demoteStatuses).toEqual([0]);

    // Server archives are completely untouched
    expect(await (await page.request.get(root + '/contacts/archive')).json()).toEqual(baselineContacts);
    expect(await (await page.request.get(root + '/callsheets/archive')).json()).toEqual(baselineSheets);
  } finally {
    viewerSync?.close();
    demoteSync?.close();
    ownerSync.close();
    await viewer.ctx.close();
    await demoted.ctx.close();
  }
});

test('CT3: two coordinators editing concurrently with one offline converge across fields, merged aliases, and notes', async ({ page, browser }, info) => {
  const { projectId, docId } = await shotProject(page);
  const root = '/api/projects/' + projectId;
  const ownerSync = await sync(page, projectId);
  const peerMail = crypto.randomUUID() + '@example.test';
  const peer = await newUserContext(browser, 'Offline Coord R2', peerMail);
  let peerSync: Awaited<ReturnType<typeof sync>> | undefined;
  const seed = { writer: 'qa6r2b-seed', clock: 0 };
  const { document } = ownerSync;

  try {
    expect(await page.request.post(root + '/members', { data: { email: peerMail, role: 'editor' } })).toBeOK();
    const p1 = addContactRecord(document, seed, 'ctPeople', { displayName: 'Taylor', workPhone: '555-0001' });
    const p2 = addContactRecord(document, seed, 'ctPeople', { displayName: 'Taylor', workPhone: '555-0002' });
    const dept = addContactRecord(document, seed, 'ctDepartments', { name: 'Electric' });
    addContactRecord(document, seed, 'ctCrew', { personId: p1, departmentId: dept, job: 'Electrician' });
    await ownerSync.flush();

    peerSync = await sync(peer.page, projectId);
    await open(page, 'Open Contacts');
    await peer.page.goto('/p/' + projectId + '/d/' + docId);
    await open(peer.page, 'Open Contacts');

    const ownerView = contacts(page);
    const peerView = contacts(peer.page);

    // Open the two duplicate Taylor records on owner (first) and peer (second)
    await ownerView.getByRole('button', { name: 'Taylor', exact: true }).first().click();
    await peerView.getByRole('button', { name: 'Taylor', exact: true }).nth(1).click();
    await expect(peerView.getByRole('textbox', { name: /^Work phone/ })).toBeEditable();

    // Take peer offline
    await peer.page.evaluate(pid => {
      type Socket = { connect(): Promise<void>; disconnect(): void; resume?: () => Promise<void> };
      const state = globalThis as unknown as { __inkConns: Map<string, { provider: { configuration: { websocketProvider: Socket } } }> };
      const socket = state.__inkConns.get('project:' + pid)!.provider.configuration.websocketProvider;
      socket.resume = socket.connect;
      socket.connect = async () => {};
      socket.disconnect();
    }, projectId);
    await expect(peerView).toContainText('Offline. Changes will sync when you reconnect.');

    // Offline peer edits second Taylor's phone, email, and notes
    const peerPhone = peerView.getByRole('textbox', { name: /^Work phone/ });
    await peerPhone.fill('555-OFFLINE');
    await peerPhone.press('Tab');
    const peerEmail = peerView.getByRole('textbox', { name: /^Work email/ });
    await peerEmail.fill('offline-taylor@example.test');
    await peerEmail.press('Tab');
    await peerView.getByRole('textbox', { name: /^Production notes/ }).fill('Offline note.');

    // Online owner merges the two Taylors, edits phone concurrently, and writes notes
    await ownerView.getByRole('button', { name: 'Merge duplicate', exact: true }).click();
    await dialog(page, 'Merge duplicate contacts').getByRole('button', { name: 'Merge people', exact: true }).click();
    await expect.poll(() => projectContacts(document).people.length).toBe(1);
    const ownerPhone = ownerView.getByRole('textbox', { name: /^Work phone/ });
    await ownerPhone.fill('555-ONLINE');
    await ownerPhone.press('Tab');
    await ownerView.getByRole('textbox', { name: /^Production notes/ }).fill('Online note.');

    // Reconnect offline peer
    await peer.page.evaluate(pid => {
      type Socket = { connect(): Promise<void>; resume?: () => Promise<void> };
      const state = globalThis as unknown as { __inkConns: Map<string, { provider: { configuration: { websocketProvider: Socket } } }> };
      const socket = state.__inkConns.get('project:' + pid)!.provider.configuration.websocketProvider;
      socket.connect = socket.resume!;
      void socket.connect();
    }, projectId);

    // Wait for convergence on both browsers
    await expect(ownerView.getByRole('textbox', { name: /^Work email/ })).toHaveValue('offline-taylor@example.test');
    // builder: Finding #11 formats conflict warnings in the UI using human-readable field labels ("Conflicting work phone").
    await expect(ownerView).toContainText('Conflicting work phone');
    await expect(peerView).toContainText('Conflicting work phone');
    await expect(ownerView).toContainText('Notes from merged contact');
    await page.screenshot({ path: info.outputPath('collab-converged.png') });

    await expect.poll(() => {
      const a = projectContacts(document).people[0];
      const b = projectContacts(peerSync!.document).people[0];
      return a && b && a.id === b.id && a.workPhone === b.workPhone && a.workEmail === b.workEmail &&
        JSON.stringify(a.warnings) === JSON.stringify(b.warnings) &&
        a.notes.map(n => n.text).sort().join('|') === b.notes.map(n => n.text).sort().join('|');
    }).toBe(true);

    // Resolving the phone conflict on the merged survivor clears warnings on both browsers
    await ownerPhone.fill('555-RESOLVED');
    await ownerPhone.press('Tab');
    // builder: Finding #11 formats conflict warnings in the UI using human-readable field labels ("Conflicting work phone").
    await expect(ownerView).not.toContainText('Conflicting work phone');
    await expect(peerView).not.toContainText('Conflicting work phone');
    await expect(peerView.getByRole('textbox', { name: /^Work phone/ })).toHaveValue('555-RESOLVED');
    expect(p2).toBeTruthy();
  } finally {
    peerSync?.close();
    ownerSync.close();
    await peer.ctx.close();
  }
});
