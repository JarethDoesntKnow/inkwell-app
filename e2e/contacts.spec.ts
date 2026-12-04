import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { HocuspocusProvider } from '@hocuspocus/provider';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { addContactRecord, contactText, editContacts, projectContacts } from '@inkwell/shared/modules/contacts';
import { addSheetRow, createCallSheet, daySource, draftDigest, projectCallSheets } from '@inkwell/shared/modules/call-sheets';
import { createSchedule, createShootDay, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';
import { newUserContext } from './helpers';
import { shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block' });
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const workspace = (page: Page) => page.locator('.contacts-shell:visible').last();
const directory = (project: string) => '/api/projects/' + project + '/contacts/';

async function command(page: Page, name: string) {
  await page.getByRole('button', { name: 'Command palette (Ctrl/Cmd+P)', exact: true }).click();
  const palette = dialog(page, 'Command palette');
  await palette.getByRole('combobox').fill(name);
  await palette.getByRole('option').filter({ hasText: name }).first().click();
  await expect(palette).toHaveCount(0);
}

async function connect(page: Page, project: string, document = new Y.Doc()) {
  const session = (await page.context().cookies()).find(cookie => cookie.name === 'inkwell_session')!;
  const provider = new HocuspocusProvider({
    name: 'project:' + project, url: `ws://localhost:${process.env.E2E_PORT}/collab`,
    token: session.value + ':0', document, WebSocketPolyfill: WebSocket,
  });
  await expect.poll(() => provider.isSynced).toBe(true);
  return { document, provider, close() { provider.destroy(); document.destroy(); } };
}

async function newPerson(page: Page, name: string, phone = '') {
  await workspace(page).getByRole('button', { name: 'New person', exact: true }).click();
  const form = dialog(page, 'New person');
  await form.getByLabel('Display name').fill(name);
  await form.getByLabel('Work phone').fill(phone);
  await form.getByRole('button', { name: 'Create person', exact: true }).click();
  await expect(form).toHaveCount(0);
  await expect(workspace(page).getByRole('heading', { name, exact: true })).toBeVisible();
}

test('CT1 CT2 CT3 CT4 CT11: create cast and crew, reconcile legacy text, merge remote work and undo in split panes', async ({ page, browser }) => {
  const { projectId } = await shotProject(page);
  const owner = await connect(page, projectId);
  const email = crypto.randomUUID() + '@example.test';
  const peer = await newUserContext(browser, 'Contacts editor', email);
  let remote: Awaited<ReturnType<typeof connect>> | undefined;
  const writer = { writer: 'peer', clock: 0 };
  try {
    expect(await page.request.post('/api/projects/' + projectId + '/members', { data: { email, role: 'editor' } })).toBeOK();
    owner.document.getMap('characters').set('MIA', { id: 'char-mia', name: 'MIA', actor: 'Legacy performer' });
    owner.document.getMap('characters').set('BETH', { id: 'char-beth', name: 'BETH' });
    await command(page, 'Open Contacts');
    await expect(workspace(page)).toContainText('All project members can read contact details');
    await workspace(page).getByText('Departments', { exact: true }).click();
    await workspace(page).getByRole('button', { name: 'New department', exact: true }).click();
    const department = dialog(page, 'New department');
    await department.getByLabel('Department name').fill('Sound');
    await department.getByRole('button', { name: 'Create department' }).click();
    await newPerson(page, 'Alex');
    for (const character of ['MIA', 'BETH']) {
      await workspace(page).getByRole('button', { name: 'Assign cast', exact: true }).click();
      const form = dialog(page, 'Assign cast');
      await form.getByRole('combobox', { name: 'Character', exact: true }).selectOption({ label: character });
      if (character === 'MIA') await expect(form).toContainText('Legacy actor text: Legacy performer');
      await form.getByRole('button', { name: character === 'MIA' ? 'Reconcile and assign' : 'Save assignment', exact: true }).click();
      await expect(form).toHaveCount(0);
    }
    await workspace(page).getByRole('button', { name: 'Assign crew', exact: true }).click();
    const crew = dialog(page, 'Assign crew');
    await crew.getByRole('combobox', { name: 'Department', exact: true }).selectOption({ label: 'Sound' });
    await crew.getByLabel('Job').fill('Mixer');
    await crew.getByRole('button', { name: 'Save assignment' }).click();
    await expect(workspace(page)).toContainText('Mixer · Sound');
    await newPerson(page, 'Alex', '+1 555 0134');
    await expect.poll(() => projectContacts(owner.document).people.length).toBe(2);
    expect(owner.document.getMap('characters').get('MIA')).toMatchObject({ actor: 'Legacy performer' });
    remote = await connect(peer.page, projectId);
    const copy = projectContacts(remote.document);
    const assigned = copy.people.find(person => person.workPhone)!;
    const dept = copy.departments[0].id;
    const offline = new Y.Doc();
    try {
      Y.applyUpdate(offline, Y.encodeStateAsUpdate(remote.document));
      const base = Y.encodeStateVector(offline);
      const id = addContactRecord(offline, writer, 'ctCrew', { personId: assigned.id, departmentId: dept, job: 'Boom operator', startDate: null, endDate: null });
      await workspace(page).getByRole('button', { name: 'Merge duplicate', exact: true }).click();
      const merge = dialog(page, 'Merge duplicate contacts');
      await expect(merge).toContainText('Surviving ID');
      await merge.getByRole('button', { name: 'Merge people', exact: true }).click();
      Y.applyUpdate(remote.document, Y.encodeStateAsUpdate(offline, base));
      await expect(workspace(page)).toContainText('Boom operator');
      await workspace(page).getByRole('button', { name: 'Undo', exact: true }).click();
      await expect.poll(() => projectContacts(owner.document).crew.find(row => row.id === id)?.personId).toBe(assigned.id);
      await expect.poll(() => projectContacts(owner.document).people.length).toBe(2);
    } finally { offline.destroy(); }
    await page.getByRole('button', { name: 'Split right', exact: true }).click();
    await expect(page.locator('.contacts-shell:visible')).toHaveCount(2);
    await expect(page.locator('.contacts-detail:visible').getByRole('heading', { name: 'Alex', exact: true })).toHaveCount(2);
    editContacts(remote.document, writer, [['ctPeople', assigned.id, 'workEmail', 'SYNCED@example.test']]);
    const addresses = page.locator('.contacts-detail:visible').getByRole('textbox', { name: /^Work email/ });
    await expect(addresses.first()).toHaveValue('SYNCED@example.test');
    await expect(addresses.last()).toHaveValue('SYNCED@example.test');
  } finally { remote?.close(); owner.close(); await peer.ctx.close(); }
});

test('CT5 CT6 CT7 CT9: linked fields require acceptance, archives keep orphans and published PDF stays fixed', async ({ page, browser }, info) => {
  const { projectId } = await shotProject(page);
  const actor = await connect(page, projectId);
  const writer = { writer: 'fixture', clock: 0 };
  const guest = await browser.newContext();
  try {
    const person = addContactRecord(actor.document, writer, 'ctPeople', {
      displayName: 'Contact Alice', workPhone: '+001-PRIVATE', workEmail: 'DIRECTORY-MAIL',
    });
    actor.document.getText(contactText(person)).insert(0, 'DIRECTORY-NOTES');
    const assignment = addContactRecord(actor.document, writer, 'ctCasting', {
      personId: person, characterId: 'absent-character', kind: 'double', startDate: null, endDate: null,
    });
    const schedule = createSchedule(actor.document, writer, 'Production', []);
    createShootDay(actor.document, writer, schedule, 'Stage', 'America/Toronto', undefined,
      { date: '2026-11-29', generalCall: { minute: 420, dayOffset: 0, fold: null } });
    const day = projectSchedule(actor.document).days[0];
    const sheetId = createCallSheet(actor.document, writer, day);
    const rowId = addSheetRow(actor.document, writer, sheetId, 'csRecipients', {
      contactId: person, displayName: 'Contact Alice', phone: '+001-PRIVATE', call: { minute: 365, dayOffset: 0, fold: null },
    });
    const callSheets = '/api/projects/' + projectId + '/callsheets';
    await expect.poll(() => actor.provider.hasUnsyncedChanges).toBe(false);
    const before = projectCallSheets(actor.document).sheets[0];
    const publication = await page.request.post(callSheets + '/' + sheetId + '/publish', {
      data: { key: crypto.randomUUID(), draftHash: await draftDigest(before), dayHash: daySource(day).sourceHash, acknowledge: true },
    });
    expect(publication).toBeOK();
    const { release } = await publication.json();
    const grant = await page.request.post(callSheets + '/releases/' + release.id + '/grants', { data: { recipientId: rowId } });
    expect(grant).toBeOK();
    const { grant: { url } } = await grant.json();
    const token = url.split('/').at(-1);
    const publicPath = '/api/public/callsheets/' + token;
    const publicJson = await guest.request.get(publicPath + '/view');
    expect(publicJson).toBeOK();
    expect(await publicJson.text()).not.toMatch(/DIRECTORY-MAIL|DIRECTORY-NOTES|001-PRIVATE|absent-character/);
    const pdfText = async (name: string) => {
      const response = await guest.request.get(publicPath + '/pdf');
      expect(response).toBeOK();
      const path = info.outputPath(name + '.pdf');
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, await response.body());
      return execFileSync('pdftotext', [path, '-'], { encoding: 'utf8' });
    };
    const released = await pdfText('published-before');
    expect(released).toContain('06:05');
    await command(page, 'Open Call Sheets');
    await page.locator('.cs-shell:visible').getByRole('button', { name: 'Stage', exact: true }).click();
    const draft = page.getByRole('region', { name: /^Call sheet draft/ });
    await draft.getByRole('button', { name: 'Contact Alice', exact: true }).click();
    editContacts(actor.document, writer, [['ctPeople', person, 'workPhone', '+002-PRIVATE']]);
    await expect(draft).toContainText('Copied details differ');
    await draft.getByRole('button', { name: 'Compare contact details', exact: true }).click();
    const comparison = dialog(page, 'Compare copied contact details');
    await expect(comparison).toContainText('Draft: +001-PRIVATE');
    await expect(comparison).toContainText('Directory: +002-PRIVATE');
    await comparison.getByLabel('Copy phone', { exact: true }).check();
    await comparison.getByRole('button', { name: 'Accept selected contact details' }).click();
    await expect.poll(() => projectCallSheets(actor.document).sheets[0].recipients[0]).toMatchObject({
      id: rowId, phone: '+002-PRIVATE', email: '', call: before.recipients[0].call,
    });
    editContacts(actor.document, writer, [['ctPeople', person, 'archived', true]]);
    await expect(draft).toContainText('Contact archived');
    await expect(draft.getByLabel('Recipient phone')).toHaveValue('+002-PRIVATE');
    expect(await pdfText('published-after')).toBe(released);
    const path = directory(projectId);
    expect(await (await page.request.get(path + 'csv')).text()).not.toContain('Contact Alice');
    const privateCsv = await (await page.request.get(path + 'csv?archived=true&phone=true')).text();
    expect(privateCsv).toContain("+002-PRIVATE");
    expect(privateCsv).not.toMatch(/DIRECTORY-MAIL|DIRECTORY-NOTES/);
    const archive = await (await page.request.get(path + 'archive')).json();
    expect(JSON.stringify(archive)).toContain(assignment);
    expect(JSON.stringify(archive)).toContain('DIRECTORY-NOTES');
    const duplicate = await page.request.post('/api/projects/' + projectId + '/duplicate');
    expect(duplicate).toBeOK();
    const { project } = await duplicate.json();
    const duplicated = await connect(page, project.id);
    try {
      const copied = projectContacts(duplicated.document).casting[0];
      expect(copied.id).not.toBe(assignment);
      expect(copied.warnings).toContain('Missing character');
      expect(projectCallSheets(duplicated.document).sheets[0].recipients[0].contactId).toBe(copied.personId);
    } finally { duplicated.close(); }
    editContacts(actor.document, writer, [['ctPeople', person, 'company', 'AFTER-ARCHIVE']]);
    await expect.poll(() => actor.provider.hasUnsyncedChanges).toBe(false);
    expect(await page.request.post(path + 'archive', { data: archive })).toBeOK();
    const restored = await (await page.request.get(path + 'archive')).text();
    expect(restored).toContain(assignment);
    expect(restored).toContain('DIRECTORY-NOTES');
    expect(restored).not.toContain('AFTER-ARCHIVE');
  } finally { actor.close(); await guest.close(); }
});

test('CT8 CT11: viewer, raw sync, keyboard at 390 px, and axe', async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await command(page, 'Open Contacts');
  await page.setViewportSize({ width: 390, height: 844 });
  await newPerson(page, 'Reader example');
  await workspace(page).getByRole('button', { name: 'Back to directory' }).click();
  const opener = workspace(page).getByRole('button', { name: 'Reader example', exact: true });
  await opener.focus();
  await opener.press('Shift+F10');
  const menuItem = page.getByRole('menuitem', { name: 'Open contact' });
  await expect(menuItem).toBeFocused();
  await menuItem.press('Escape');
  await expect(opener).toBeFocused();
  await opener.press('Shift+F10');
  await menuItem.press('Enter');
  await expect(workspace(page).getByRole('button', { name: 'Back to directory' })).toBeFocused();
  await workspace(page).getByRole('button', { name: 'Back to directory' }).press('Enter');
  await expect(opener).toBeFocused();
  expect((await new AxeBuilder({ page }).include('.contacts-shell').withTags(['wcag2a', 'wcag2aa']).analyze()).violations).toEqual([]);
  const email = crypto.randomUUID() + '@example.test';
  const viewer = await newUserContext(browser, 'Contacts viewer', email);
  let reader: Awaited<ReturnType<typeof connect>> | undefined;
  try {
    expect(await page.request.post('/api/projects/' + projectId + '/members', { data: { email, role: 'viewer' } })).toBeOK();
    await viewer.page.goto('/p/' + projectId + '/d/' + docId);
    await command(viewer.page, 'Open Contacts');
    await expect(workspace(viewer.page)).toContainText('Reader example');
    await expect(workspace(viewer.page).getByRole('button', { name: 'New person', exact: true })).toHaveCount(0);
    expect((await viewer.page.request.post(directory(projectId) + 'archive', { data: {} })).status()).toBe(403);
    reader = await connect(viewer.page, projectId);
    const writer = { writer: 'viewer', clock: 0 };
    const id = addContactRecord(reader.document, writer, 'ctPeople', { displayName: 'Forbidden viewer write' });
    editContacts(reader.document, writer, [['ctPersonForwards', id, 'other', true]]);
    const assignment = addContactRecord(reader.document, writer, 'ctCasting', {
      personId: id, characterId: 'unresolved', kind: 'other', startDate: null, endDate: null,
    });
    await expect.poll(() => reader!.provider.hasUnsyncedChanges).toBe(true);
    const fresh = await connect(page, projectId);
    try { expect(projectContacts(fresh.document).byPerson.has(id)).toBe(false); }
    finally { fresh.close(); }
    const archive = await (await page.request.get(directory(projectId) + 'archive')).text();
    expect(archive).not.toContain(id);
    expect(archive).not.toContain(assignment);
  } finally { reader?.close(); await viewer.ctx.close(); }
});

test('CT17: a failed Contacts view loads on Retry and leaves the screenplay intact', async ({ page }) => {
  await shotProject(page);
  const assets = resolve(process.env.WEB_DIST ?? 'apps/web/dist', 'assets');
  const chunks = readdirSync(assets).filter(name => name.startsWith('View-') && name.endsWith('.js') &&
    readFileSync(resolve(assets, name), 'utf8').includes('contacts-shell'));
  expect(chunks).toHaveLength(1);
  const script = page.locator('.pm-script:visible');
  const before = await script.innerText();
  let attempts = 0;
  let blocked = true;
  await page.route('**/assets/' + chunks[0] + '*', async route => {
    attempts++;
    if (blocked) await route.abort();
    else await route.continue();
  });
  await command(page, 'Open Contacts');
  const retry = page.getByRole('button', { name: 'Retry', exact: true });
  await expect(retry).toBeVisible();
  blocked = false;
  await retry.press('Enter');
  await expect(workspace(page)).toContainText('No contacts yet.');
  expect(attempts).toBeGreaterThanOrEqual(2);
  await page.getByRole('tab', { name: 'Coverage', exact: true }).click();
  await expect(script).toHaveText(before, { useInnerText: true });
});
