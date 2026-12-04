import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type APIResponse, type Page, type TestInfo } from '@playwright/test';
import { HocuspocusProvider, MessageType, type onMessageParameters } from '@hocuspocus/provider';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { addContactRecord, contactText, editContacts, mergeContacts, projectContacts } from '@inkwell/shared/modules/contacts';
import { addSheetRow, createCallSheet, daySource, draftDigest, projectCallSheets } from '@inkwell/shared/modules/call-sheets';
import { createSchedule, createShootDay, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';
import { newUserContext } from './helpers';
import { shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block', actionTimeout: 7_000 });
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
    name: 'project:' + projectId, url: 'ws://localhost:' + process.env.E2E_PORT + '/collab',
    token: session.value + ':0', document, WebSocketPolyfill: WebSocket,
  });
  const close = () => { provider.destroy(); document.destroy(); };
  try { await expect.poll(() => provider.isSynced).toBe(true); }
  catch (error) { close(); throw error; }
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

test('CT6 CT7 CT16: directory, private exports, per-sheet approval, public formats and revocation', async ({ page, browser }, info) => {
  const { projectId } = await shotProject(page);
  const actor = await sync(page, projectId);
  const guest = await browser.newContext();
  const publicPage = await guest.newPage();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  publicPage.on('pageerror', error => errors.push(error.message));
  const writer = { writer: 'qa6r1b', clock: 0 };
  const { document } = actor;
  const displayName = 'QA Card Name';
  const initialPhone = '+1-555-0116';
  const phone = '+1-555-0169';
  const email = 'qa-private-mail@example.test';
  const privateFields = /qa-private-mail|QA-PRIVATE-NOTES|QA-PRIVATE-COMPANY|QA-PRIVATE-JOB|QA-PRIVATE-DEPT|555-0116/;
  const root = '/api/projects/' + projectId;
  const sheets = root + '/callsheets';
  try {
    const person = addContactRecord(document, writer, 'ctPeople', {
      displayName, workPhone: initialPhone, workEmail: email, company: 'QA-PRIVATE-COMPANY', allowPublicPhone: true,
    });
    document.getText(contactText(person)).insert(0, 'QA-PRIVATE-NOTES');
    const department = addContactRecord(document, writer, 'ctDepartments', { name: 'QA-PRIVATE-DEPT' });
    addContactRecord(document, writer, 'ctCrew', { personId: person, departmentId: department, job: 'QA-PRIVATE-JOB' });
    const casting = addContactRecord(document, writer, 'ctCasting', {
      personId: person, characterId: '__proto__', kind: 'double', startDate: '2026-11-30',
    });
    editContacts(document, writer, [['ctCasting', casting, 'endDate', '2026-11-29']]);
    const schedule = createSchedule(document, writer, 'Production', []);
    createShootDay(document, writer, schedule, 'QA Stage', 'America/Toronto', undefined,
      { date: '2026-11-29', generalCall: { minute: 420, dayOffset: 0, fold: null } });
    const day = projectSchedule(document).days[0];
    const sheetId = createCallSheet(document, writer, day);
    addSheetRow(document, writer, sheetId, 'csRecipients', { displayName, contactId: person, phone: initialPhone, email });
    addSheetRow(document, writer, sheetId, 'csPublicContacts', { contactId: person });
    await actor.flush();
    await open(page, 'Open Contacts');
    await contacts(page).getByRole('button', { name: displayName, exact: true }).click();
    await expect(contacts(page).getByRole('textbox', { name: /^Production notes/ })).toHaveValue('QA-PRIVATE-NOTES');
    await expect(contacts(page).getByRole('textbox', { name: /^Work email/ })).toHaveValue(email);
    await expect(contacts(page)).toContainText('Reversed date range');
    await expect(contacts(page).locator('a[href^="mailto:"], a[href^="tel:"]')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('directory.png') });

    const exports = root + '/contacts/';
    const defaultCsv = await (await page.request.get(exports + 'csv')).text();
    expect(defaultCsv).toContain(displayName);
    expect(defaultCsv).not.toMatch(/555-0116|qa-private-mail/);
    const optedCsv = await (await page.request.get(exports + 'csv?phone=true&email=true')).text();
    expect(optedCsv).toContain(initialPhone);
    expect(optedCsv).toContain(email);
    expect(optedCsv).not.toMatch(/QA-PRIVATE-NOTES|QA-PRIVATE-COMPANY/);
    const defaultPdf = await pdfText(await page.request.get(exports + 'pdf'), info, 'member-default');
    expect(defaultPdf).toContain(displayName);
    expect(defaultPdf).not.toMatch(/555-0116|qa-private-mail/);
    const optedPdf = await pdfText(await page.request.get(exports + 'pdf?phone=true&email=true'), info, 'member-opt-in');
    expect(optedPdf).toContain(initialPhone);
    expect(optedPdf).toContain(email);
    expect(optedPdf).not.toMatch(/QA-PRIVATE-NOTES|QA-PRIVATE-COMPANY/);

    const publish = async () => {
      const sheet = projectCallSheets(document).sheets.find(item => item.id === sheetId)!;
      const reply = await page.request.post(sheets + '/' + sheetId + '/publish', {
        data: { key: crypto.randomUUID(), draftHash: await draftDigest(sheet), dayHash: daySource(day).sourceHash, acknowledge: true },
      });
      expect(reply).toBeOK();
      const { release } = await reply.json();
      const link = await page.request.post(sheets + '/releases/' + release.id + '/grants', { data: { recipientId: null } });
      expect(link).toBeOK();
      const { grant } = await link.json();
      return { url: grant.url as string, path: '/api/public/callsheets/' + grant.url.split('/').at(-1) };
    };

    await open(page, 'Open Call Sheets');
    await page.locator('.cs-shell:visible').getByRole('button', { name: 'QA Stage', exact: true }).click();
    const draft = page.getByRole('region', { name: /^Call sheet draft/ });
    await draft.getByRole('button', { name: displayName, exact: true }).click();
    await draft.locator('.cs-detail').getByRole('button', { name: 'Compare contact details' }).click();
    const privatePicker = dialog(page, 'Compare copied contact details');
    await expect(privatePicker).toContainText('Directory: ' + email);
    await expect(privatePicker).toContainText('Directory: ' + initialPhone);
    await expect(privatePicker.locator('a[href^="mailto:"], a[href^="tel:"]')).toHaveCount(0);
    await privatePicker.getByRole('button', { name: 'Close', exact: true }).click();
    const card = draft.getByRole('group', { name: 'Contact 1', exact: true });
    await card.getByRole('button', { name: 'Compare contact details' }).click();
    const compare = dialog(page, 'Compare copied contact details');
    await expect(compare).toContainText(initialPhone);
    await expect(compare).not.toContainText(email);
    await compare.getByLabel('Copy phone', { exact: true }).check();
    // builder: Round 3 item 3 fails closed on unapproved public phone changes, so explicitly approve the updated phone to test CT16 selection reset and public publishing.
    editContacts(document, writer, [['ctPeople', person, 'workPhone', phone], ['ctPeople', person, 'allowPublicPhone', true]]);
    await expect(compare).toContainText(phone);
    await expect(compare.getByLabel('Copy phone', { exact: true })).not.toBeChecked();
    await compare.getByLabel('Copy name', { exact: true }).check();
    await compare.getByLabel('Copy phone', { exact: true }).check();
    await compare.getByRole('button', { name: 'Accept selected contact details' }).click();
    await expect.poll(() => projectCallSheets(document).sheets[0].publicContacts[0])
      .toMatchObject({ label: displayName, phone, approved: false });
    const unapproved = await publish();
    const unapprovedResponse = await guest.request.get(unapproved.path + '/view');
    expect(unapprovedResponse).toBeOK();
    expect((await unapprovedResponse.json()).data.contacts).toEqual([]);
    await publicPage.goto(unapproved.url);
    await expect(publicPage.getByRole('main')).toContainText('Release 1');
    expect(await publicPage.content()).not.toMatch(privateFields);
    expect(await publicPage.content()).not.toContain(phone);
    const unapprovedPdf = await pdfText(await guest.request.get(unapproved.path + '/pdf'), info, 'public-unapproved');
    expect(unapprovedPdf).not.toMatch(privateFields);
    expect(unapprovedPdf).not.toContain(phone);
    const approval = draft.getByLabel('Approve these details for public links');
    await approval.check();
    await expect.poll(() => projectCallSheets(document).sheets[0].publicContacts[0].approved).toBe(true);
    const approved = await publish();
    const json = await guest.request.get(approved.path + '/view');
    expect(json).toBeOK();
    const response = await json.json();
    expect(response.data.contacts).toEqual([{ label: displayName, phone, email: '' }]);
    expect(JSON.stringify(response)).not.toMatch(privateFields);
    expect(JSON.stringify(response)).not.toContain(person);
    await publicPage.goto(approved.url);
    await expect(publicPage.getByRole('main')).toContainText(phone);
    expect(await publicPage.content()).not.toMatch(privateFields);
    await expect(publicPage.locator('a[href^="tel:"], a[href^="mailto:"]')).toHaveCount(0);
    await expect(publicPage.getByRole('link').filter({ hasText: phone })).toHaveCount(0);
    const publicPdf = await pdfText(await guest.request.get(approved.path + '/pdf'), info, 'public-approved');
    expect(publicPdf).toContain(phone);
    expect(publicPdf).not.toMatch(privateFields);
    await publicPage.screenshot({ path: info.outputPath('public.png') });

    await open(page, 'Open Contacts');
    const listPerson = contacts(page).getByRole('button', { name: displayName, exact: true });
    if (!(await contacts(page).getByLabel('Allow phone on approved public contact cards').isVisible())) {
      await listPerson.click();
    }
    await contacts(page).getByLabel('Allow phone on approved public contact cards').click();
    const permission = dialog(page, 'Change public contact permission');
    await expect(permission.getByRole('status')).toHaveText('This project has 2 published releases.');
    await permission.screenshot({ path: info.outputPath('permission.png') });
    await permission.getByRole('button', { name: 'Confirm permission' }).click();
    await expect.poll(() => projectContacts(document).byPerson.get(person)?.allowPublicPhone).toBe(false);
    expect(await guest.request.get(approved.path + '/view')).toBeOK();
    await contacts(page).getByLabel('Allow phone on approved public contact cards').click();
    await permission.getByText('Open releases to manage links').click();
    await permission.getByRole('button', { name: /^Manage links for release 2/ }).click();
    await page.getByRole('button', { name: 'Manage links…' }).click();
    await dialog(page, 'Call sheet links').getByRole('button', { name: 'Revoke General link' }).click();
    await expect.poll(async () => (await guest.request.get(approved.path + '/view')).status()).toBe(404);
    expect(await guest.request.get(unapproved.path + '/view')).toBeOK();
    expect(errors).toEqual([]);
  } finally { actor.close(); await guest.close(); }
});

test('CT8 and collaboration: viewer mutation denials and concurrent coordinator reconnect', async ({ page, browser }, info) => {
  const { projectId, docId } = await shotProject(page);
  const root = '/api/projects/' + projectId;
  const people = await sync(page, projectId);
  const email = crypto.randomUUID() + '@example.test';
  const peerMail = crypto.randomUUID() + '@example.test';
  const viewer = await newUserContext(browser, 'Viewer QA', email);
  const editor = await newUserContext(browser, 'Coordinator QA', peerMail);
  let viewerSync: Awaited<ReturnType<typeof sync>> | undefined;
  let editorSync: Awaited<ReturnType<typeof sync>> | undefined;
  const writer = { writer: 'qa6r1b-owner', clock: 0 };
  const { document } = people;
  try {
    for (const member of [{ email, role: 'viewer' }, { email: peerMail, role: 'editor' }]) {
      expect(await page.request.post(root + '/members', { data: member })).toBeOK();
    }
    const person = addContactRecord(document, writer, 'ctPeople', { displayName: 'QA Primary', workPhone: 'QA-ORIGINAL-PHONE' });
    document.getText(contactText(person)).insert(0, 'QA-VIEWER-NOTES');
    const other = addContactRecord(document, writer, 'ctPeople', { displayName: 'QA Archived', archived: true });
    const first = addContactRecord(document, writer, 'ctDepartments', { name: 'QA Sound' });
    const second = addContactRecord(document, writer, 'ctDepartments', { name: 'QA Camera' });
    await people.flush();
    const archivePath = root + '/contacts/archive';
    const original = await (await page.request.get(archivePath)).json();
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const result = await viewer.page.request.fetch(archivePath, { method, data: original });
      expect(result.status()).toBe(method === 'POST' ? 403 : 404);
    }
    await viewer.page.goto('/p/' + projectId + '/d/' + docId);
    await open(viewer.page, 'Open Contacts');
    const view = contacts(viewer.page);
    await view.getByRole('button', { name: 'QA Primary', exact: true }).click();
    await expect(view.getByRole('textbox', { name: /^Work phone/ })).toHaveValue('QA-ORIGINAL-PHONE');
    await expect(view.getByRole('textbox', { name: /^Work phone/ })).toHaveAttribute('readonly', '');
    const viewerNotes = view.getByRole('textbox', { name: /^Production notes/ });
    await expect(viewerNotes).toHaveValue('QA-VIEWER-NOTES');
    await expect(viewerNotes).not.toBeEditable();
    for (const name of ['Merge duplicate', 'Archive person']) {
      await expect(view.getByRole('button', { name, exact: true })).toHaveCount(0);
    }
    await view.getByRole('button', { name: 'Back to directory' }).click({ timeout: 5_000 });
    await view.locator('.contacts-departments > summary').click({ timeout: 5_000 });
    await expect(view.getByRole('textbox', { name: /^Department name/ }).first()).toBeVisible();
    for (const name of ['New person', 'Assign cast', 'Assign crew', 'New department']) {
      await expect(view.getByRole('button', { name, exact: true })).toHaveCount(0);
    }
    // builder: WCAG 2.5.3 label-in-name (Finding #12) changed Move button accessible names to "Move earlier/later: <Dept>".
    await expect(view.getByRole('button', { name: /^Move (earlier|later): / })).toHaveCount(0);
    await view.getByLabel('Show archived').check();
    await view.getByRole('button', { name: 'QA Archived · Archived', exact: true }).click();
    await expect(view.getByRole('button', { name: 'Restore person', exact: true })).toHaveCount(0);
    await view.getByRole('button', { name: 'Private archive', exact: true }).click();
    await expect(dialog(viewer.page, 'Private Contacts archive').getByText('Restore Contacts', { exact: true })).toHaveCount(0);
    await viewer.page.screenshot({ path: info.outputPath('viewer.png'), animations: 'disabled' });

    viewerSync = await sync(viewer.page, projectId);
    const unauth = viewerSync.document;
    const vw = { writer: 'qa6r1b-viewer', clock: 0 };
    const denied = [
      () => addContactRecord(unauth, vw, 'ctCrew', { personId: person, departmentId: first, job: 'Forbidden crew' }),
      () => addContactRecord(unauth, vw, 'ctCasting', { personId: person, characterId: 'missing', kind: 'voice' }),
      () => mergeContacts(unauth, vw, person, other),
      () => editContacts(unauth, vw, [['ctDepartments', second, 'placement', { parentId: null, rank: 'a1' }]]),
      () => editContacts(unauth, vw, [['ctPeople', person, 'archived', true]]),
      () => editContacts(unauth, vw, [['ctPeople', other, 'archived', false]]),
    ];
    const denials: number[] = [];
    const receive = ({ message }: onMessageParameters) => {
      message.readVarString();
      if (message.readVarUint() === MessageType.SyncStatus) denials.push(message.readVarUint());
    };
    viewerSync.provider.on('message', receive);
    for (const [index, mutate] of denied.entries()) {
      mutate();
      await expect.poll(() => denials.length).toBe(index + 1);
    }
    viewerSync.provider.off('message', receive);
    expect(denials).toEqual([0, 0, 0, 0, 0, 0]);
    expect(await (await page.request.get(archivePath)).json()).toEqual(original);

    editorSync = await sync(editor.page, projectId);
    await editor.page.goto('/p/' + projectId + '/d/' + docId);
    await open(editor.page, 'Open Contacts');
    const peerDirectory = contacts(editor.page);
    await peerDirectory.getByRole('button', { name: 'QA Primary', exact: true }).click();
    await expect(peerDirectory.getByRole('textbox', { name: /^Work email/ })).toBeEditable();
    await editor.page.evaluate(projectId => {
      type Socket = { connect(): Promise<void>; disconnect(): void; resume?: () => Promise<void> };
      const state = globalThis as unknown as { __inkConns: Map<string, { provider: { configuration: { websocketProvider: Socket } } }> };
      const socket = state.__inkConns.get('project:' + projectId)!.provider.configuration.websocketProvider;
      socket.resume = socket.connect;
      socket.connect = async () => {};
      socket.disconnect();
    }, projectId);
    const peerEmail = peerDirectory.getByRole('textbox', { name: /^Work email/ });
    await peerEmail.fill('qa-offline@example.test');
    await peerEmail.press('Tab');
    await peerDirectory.getByRole('button', { name: 'Assign crew', exact: true }).click();
    const assignment = dialog(editor.page, 'Assign crew');
    await assignment.getByRole('combobox', { name: 'Department', exact: true }).selectOption({ label: 'QA Sound' });
    await assignment.getByLabel('Job').fill('Offline sound');
    await assignment.getByRole('button', { name: 'Save assignment' }).click();
    await expect(peerDirectory).toContainText('Offline sound');
    expect(projectContacts(document).byPerson.get(person)?.workEmail).toBe('');
    expect(projectContacts(document).crew).toHaveLength(0);
    await open(page, 'Open Contacts');
    await contacts(page).getByRole('button', { name: 'QA Primary', exact: true }).click();
    const phone = contacts(page).getByRole('textbox', { name: /^Work phone/ });
    await phone.fill('QA-ONLINE-PHONE');
    await phone.press('Tab');
    await expect.poll(() => projectContacts(document).byPerson.get(person)?.workPhone).toBe('QA-ONLINE-PHONE');
    await editor.page.evaluate(projectId => {
      type Socket = { connect(): Promise<void>; resume: () => Promise<void> };
      const state = globalThis as unknown as { __inkConns: Map<string, { provider: { configuration: { websocketProvider: Socket } } }> };
      const socket = state.__inkConns.get('project:' + projectId)!.provider.configuration.websocketProvider;
      socket.connect = socket.resume;
      void socket.connect();
    }, projectId);
    await expect.poll(() => projectContacts(document).byPerson.get(person)?.workEmail).toBe('qa-offline@example.test');
    await expect(peerDirectory.getByRole('textbox', { name: /^Work phone/ })).toHaveValue('QA-ONLINE-PHONE');
    await expect(contacts(page)).toContainText('Offline sound');
    for (const replica of [document, editorSync.document]) {
      const state = projectContacts(replica);
      expect(state.byPerson.get(person)).toMatchObject({ workPhone: 'QA-ONLINE-PHONE', workEmail: 'qa-offline@example.test', archived: false });
      expect(state.crew.map(row => row.job)).toEqual(['Offline sound']);
    }
  } finally { viewerSync?.close(); editorSync?.close(); people.close(); await viewer.ctx.close(); await editor.ctx.close(); }
});

test('public permission shows the release count before allowing confirmation', async ({ page }, info) => {
  const { projectId } = await shotProject(page);
  const actor = await sync(page, projectId);
  let resume!: () => void;
  const held = new Promise<void>(resolve => { resume = resolve; });
  const releases = '**/api/projects/' + projectId + '/callsheets/releases';
  await page.route(releases, async route => { await held; await route.continue(); });
  try {
    addContactRecord(actor.document, { writer: 'qa6r1b', clock: 0 }, 'ctPeople', {
      displayName: 'QA Pending Release Count', allowPublicPhone: true,
    });
    await actor.flush();
    await open(page, 'Open Contacts');
    await contacts(page).getByRole('button', { name: 'QA Pending Release Count', exact: true }).click();
    await contacts(page).getByLabel('Allow phone on approved public contact cards').click();
    const permission = dialog(page, 'Change public contact permission');
    await expect(permission.getByRole('status')).toHaveText('Checking published releases…');
    await permission.screenshot({ path: info.outputPath('pending-count.png') });
    const confirm = permission.getByRole('button', { name: 'Confirm permission' });
    if (await confirm.isEnabled()) {
      await confirm.click();
      await expect.poll(() => projectContacts(actor.document).people[0].allowPublicPhone, {
        message: 'Public phone permission must stay unchanged until the release count is shown',
        timeout: 1_500,
      }).toBe(true);
    }
    resume();
    await expect(permission.getByRole('status')).toHaveText('This project has 0 published releases.');
    await expect(confirm).toBeEnabled();
  } finally { resume(); actor.close(); }
});
