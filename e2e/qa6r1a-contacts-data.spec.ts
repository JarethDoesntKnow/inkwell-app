import { expect, test, type Page } from '@playwright/test';
import { HocuspocusProvider } from '@hocuspocus/provider';
import WebSocket from 'ws';
import * as Y from 'yjs';
import {
  addContactRecord, collectContacts, contactText, editContacts, mergeContacts, projectContacts,
  updateContactAssignment,
} from '@inkwell/shared/modules/contacts';
import { addSheetRow, createCallSheet, daySource, draftDigest, projectCallSheets } from '@inkwell/shared/modules/call-sheets';
import { createSchedule, createShootDay, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';
import { shotProject } from './fixtures/shots';
import { newUserContext } from './helpers';

test.use({ serviceWorkers: 'block', actionTimeout: 10_000 });
const contacts = (page: Page) => page.locator('.contacts-shell:visible');
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const writer = (id: string) => ({ writer: id, clock: 0 });

async function openModule(page: Page, name: string) {
  await button(page, 'Command palette (Ctrl/Cmd+P)').click();
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByRole('combobox').fill(name);
  await palette.getByRole('option').filter({ hasText: name }).first().click();
  await expect(palette).toHaveCount(0);
}

async function connect(page: Page, project: string, generation = '0') {
  const session = (await page.context().cookies()).find(cookie => cookie.name === 'inkwell_session')!;
  const doc = new Y.Doc();
  const provider = new HocuspocusProvider({
    name: 'project:' + project, document: doc, url: 'ws://localhost:' + process.env.E2E_PORT + '/collab',
    token: session.value + ':' + generation, WebSocketPolyfill: WebSocket,
  });
  try {
    await expect.poll(() => provider.isSynced).toBe(true);
    return { doc, flush: () => expect.poll(() => provider.hasUnsyncedChanges).toBe(false),
      close() { provider.destroy(); doc.destroy(); } };
  } catch (error) { provider.destroy(); doc.destroy(); throw error; }
}

async function setSocket(page: Page, projectId: string, offline: boolean) {
  await page.evaluate(({ projectId, offline }) => {
    type Transport = { disconnect(): void; connect(): Promise<void>; savedConnect?: () => Promise<void> };
    const globals = globalThis as unknown as {
      __inkConns: Map<string, { provider: { configuration: { websocketProvider: Transport } } }>;
    };
    const transport = globals.__inkConns.get('project:' + projectId)!.provider.configuration.websocketProvider;
    if (offline) {
      transport.savedConnect = transport.connect;
      transport.connect = async () => {};
      transport.disconnect();
    } else {
      transport.connect = transport.savedConnect!;
      delete transport.savedConnect;
      void transport.connect();
    }
  }, { projectId, offline });
}

test('offline field edits are accepted and visibly flagged, and focused undo keeps the other editor’s write', async ({ page, browser }, info) => {
  const { projectId, docId } = await shotProject(page);
  const probe = await connect(page, projectId);
  const editorEmail = crypto.randomUUID() + '@example.test';
  const editor = await newUserContext(browser, 'Offline contact editor', editorEmail);
  try {
    expect(await page.request.post('/api/projects/' + projectId + '/members', { data: { email: editorEmail, role: 'editor' } })).toBeOK();
    const id = addContactRecord(probe.doc, writer('fixture'), 'ctPeople', { displayName: 'Alex', workPhone: '100' });
    await probe.flush();
    await editor.page.goto('/p/' + projectId + '/d/' + docId);
    for (const actor of [page, editor.page]) {
      await openModule(actor, 'Open Contacts');
      await contacts(actor).getByRole('button', { name: 'Alex', exact: true }).click();
      await expect(contacts(actor).getByLabel('Work phone', { exact: true })).toHaveValue('100');
    }
    await setSocket(editor.page, projectId, true);
    await editor.ctx.setOffline(true);
    await expect(contacts(editor.page)).toContainText('Offline. Changes will sync');
    const offlinePhone = contacts(editor.page).getByLabel('Work phone', { exact: true });
    await offlinePhone.fill('200');
    await offlinePhone.press('Tab');
    const onlinePhone = contacts(page).getByLabel('Work phone', { exact: true });
    await onlinePhone.fill('300');
    await onlinePhone.press('Tab');
    await expect.poll(() => projectContacts(probe.doc).byPerson.get(id)?.workPhone).toBe('300');
    await editor.ctx.setOffline(false);
    await setSocket(editor.page, projectId, false);
    // builder: Finding #11 formats conflict warnings in the UI using human-readable field labels ("Conflicting work phone").
    for (const actor of [page, editor.page]) await expect(contacts(actor)).toContainText('Conflicting work phone');
    await contacts(page).getByText('Field history and aliases', { exact: true }).click();
    // builder: Finding #11 formats field history labels in the UI using human-readable names ("Work phone"); target its summary to avoid matching the form label.
    await contacts(page).locator('summary').filter({ hasText: /^Work phone$/ }).click();
    await expect(contacts(page).getByText(/^200 · Writer/)).toBeVisible();
    await expect(contacts(page).getByText(/^300 · Writer/)).toBeVisible();
    await page.screenshot({ path: info.outputPath('offline-field-conflict.png') });
    await offlinePhone.press('Control+z');
    await expect(onlinePhone).toHaveValue('300');
    // builder: Finding #11 formats conflict warnings in the UI using human-readable field labels ("Conflicting work phone").
    await expect(contacts(page)).not.toContainText('Conflicting work phone');
    await expect.poll(() => projectContacts(probe.doc).byPerson.get(id)?.fields.get('workPhone')?.map(version => version.v))
      .toEqual(['300', '100']);
  } finally { probe.close(); await editor.ctx.close(); }
});

test('saving a cast date in a stale form preserves a peer’s cast role and the assignment ID', async ({ page }, info) => {
  const { projectId } = await shotProject(page);
  const peer = await connect(page, projectId);
  const replica = writer('peer');
  try {
    const legacy = { id: 'char-mia', name: 'MIA', actor: 'Performer as entered' };
    peer.doc.getMap('characters').set('MIA', legacy);
    const person = addContactRecord(peer.doc, replica, 'ctPeople', { displayName: 'Alex' });
    const sameName = addContactRecord(peer.doc, replica, 'ctPeople', { displayName: 'Alex' });
    await peer.flush();
    await openModule(page, 'Open Contacts');
    await contacts(page).getByText('Characters and legacy actor text', { exact: true }).click();
    await button(page, 'Reconcile MIA').click();
    const reconciliation = page.getByRole('dialog', { name: 'Assign cast' });
    const picker = reconciliation.getByRole('combobox', { name: 'Person', exact: true });
    await expect(picker).toHaveValue('');
    await expect(picker.getByRole('option', { name: /^Alex ·/ })).toHaveCount(2);
    await reconciliation.getByRole('button', { name: 'Reconcile and assign' }).click();
    await expect(reconciliation).toBeVisible();
    expect(projectContacts(peer.doc).casting).toHaveLength(0);
    await picker.selectOption(person);
    await reconciliation.getByRole('button', { name: 'Reconcile and assign' }).click();
    await expect.poll(() => projectContacts(peer.doc).casting.length).toBe(1);
    const [assignment] = projectContacts(peer.doc).casting;
    expect(assignment.storedPersonId).toBe(person);
    expect(projectContacts(peer.doc).byPerson.has(sameName)).toBe(true);
    await contacts(page).getByRole('combobox', { name: 'Roles', exact: true }).selectOption('cast');
    await contacts(page).getByRole('button', { name: 'Alex', exact: true }).click();
    await button(page, 'Edit MIA').click();
    const form = page.getByRole('dialog', { name: 'Edit assignment' });
    await form.getByLabel('Start date').fill('2026-12-02');
    updateContactAssignment(peer.doc, replica, 'ctCasting', assignment.id, { kind: 'double' });
    await expect(contacts(page).getByText('· double', { exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath('stale-assignment-form.png') });
    await form.getByRole('button', { name: 'Save assignment' }).click();
    await expect.poll(() => projectContacts(peer.doc).casting[0]?.startDate).toBe('2026-12-02');
    expect(peer.doc.getMap('characters').get('MIA')).toEqual(legacy);
    expect(projectContacts(peer.doc).casting).toMatchObject([{ id: assignment.id, kind: 'double', startDate: '2026-12-02' }]);
  } finally { peer.close(); }
});

test('link, merge, refresh and archive preserve two recipient rows, personalized times and released content', async ({ page, browser }) => {
  const { projectId } = await shotProject(page);
  const peer = await connect(page, projectId);
  const guest = await browser.newContext();
  const replica = writer('fixture');
  const api = '/api/projects/' + projectId + '/callsheets';
  try {
    const a = addContactRecord(peer.doc, replica, 'ctPeople', { displayName: 'Directory Alex' }, undefined, 'a');
    const b = addContactRecord(peer.doc, replica, 'ctPeople', { displayName: 'Directory Alex', workPhone: '+555' }, undefined, 'b');
    const schedule = createSchedule(peer.doc, replica, 'Production', []);
    createShootDay(peer.doc, replica, schedule, 'Contact stage', 'America/Toronto', undefined,
      { date: '2026-11-29', generalCall: { minute: 420, dayOffset: 0, fold: null } });
    const day = projectSchedule(peer.doc).days[0];
    const sheet = createCallSheet(peer.doc, replica, day);
    const row = addSheetRow(peer.doc, replica, sheet, 'csRecipients', {
      displayName: 'Local Alex', phone: '+111', call: { minute: 365, dayOffset: 0, fold: null },
    });
    const other = addSheetRow(peer.doc, replica, sheet, 'csRecipients', {
      displayName: 'Other Alex', contactId: a, call: { minute: 390, dayOffset: 0, fold: null },
    });
    const current = () => projectCallSheets(peer.doc).sheets[0];
    const before = current();
    await peer.flush();
    const published = await page.request.post(api + '/' + sheet + '/publish', {
      data: { key: crypto.randomUUID(), draftHash: await draftDigest(before), dayHash: daySource(day).sourceHash, acknowledge: true },
    });
    expect(published).toBeOK();
    const { release } = await published.json();
    const granted = await page.request.post(api + '/releases/' + release.id + '/grants', { data: { recipientId: row } });
    expect(granted).toBeOK();
    const { grant } = await granted.json();
    const share = '/api/public/callsheets/' + grant.url.split('/').at(-1) + '/view';
    const released = await guest.request.get(share);
    expect(released).toBeOK();
    const frozen = await released.json();
    await openModule(page, 'Open Call Sheets');
    await page.locator('.cs-shell:visible').getByRole('button', { name: 'Contact stage', exact: true }).click();
    await button(page, 'Local Alex').click();
    const compare = page.getByRole('dialog', { name: 'Compare copied contact details' });
    await button(page, 'Link contact').click();
    const picker = compare.getByRole('combobox', { name: 'Contact', exact: true });
    await expect(picker).toHaveValue('');
    await picker.selectOption(b);
    await button(page, 'Accept selected contact details').click();
    await expect.poll(() => current().recipients.find(item => item.id === row)?.contactId).toBe(b);
    const linked = current();
    mergeContacts(peer.doc, replica, b, a);
    await expect(page.getByText(/Linked contact: Directory Alex/)).toBeVisible();
    expect(current()).toEqual(linked);
    await button(page, 'Compare contact details').click();
    await compare.getByLabel('Copy phone', { exact: true }).check();
    await button(page, 'Accept selected contact details').click();
    await expect.poll(() => current().recipients.find(item => item.id === row)?.phone).toBe('+555');
    editContacts(peer.doc, replica, [['ctPeople', a, 'archived', true]]);
    await expect(page.getByText('Contact archived', { exact: true })).toBeVisible();
    expect(current().recipients.map(({ id, call, contactId }) => ({ id, call, contactId }))).toEqual(
      before.recipients.map(({ id, call, contactId }) => ({ id, call, contactId: id === other ? contactId : b })),
    );
    expect(await (await guest.request.get(share)).json()).toEqual(frozen);

    const duplicate = await page.request.post('/api/projects/' + projectId + '/duplicate');
    expect(duplicate).toBeOK();
    const { project } = await duplicate.json();
    const copy = await connect(page, project.id);
    try {
      const copiedSheet = projectCallSheets(copy.doc).sheets[0];
      const copyApi = '/api/projects/' + project.id + '/callsheets';
      const history = await page.request.get(copyApi + '/' + copiedSheet.id + '/releases');
      expect(history).toBeOK();
      const { releases } = await history.json();
      expect(releases).toMatchObject([{ sheetId: copiedSheet.id, copied: true }]);
      expect(releases[0].id).not.toBe(release.id);
      const grantsUrl = copyApi + '/releases/' + releases[0].id + '/grants';
      const grants = await page.request.get(grantsUrl);
      expect(grants).toBeOK();
      expect(await grants.json()).toEqual({ grants: [] });
      expect((await page.request.post(grantsUrl, { data: { recipientId: null } })).status()).toBe(404);
    } finally { copy.close(); }
  } finally { peer.close(); await guest.close(); }
});

test('refresh requires fresh approval when the compared directory value changes and returns', async ({ page }, info) => {
  const { projectId } = await shotProject(page);
  const peer = await connect(page, projectId);
  const replica = writer('peer');
  try {
    const id = addContactRecord(peer.doc, replica, 'ctPeople', { displayName: 'Alex', workPhone: '+222' });
    const schedule = createSchedule(peer.doc, replica, 'Production', []);
    createShootDay(peer.doc, replica, schedule, 'Refresh stage', 'America/Toronto');
    const sheet = createCallSheet(peer.doc, replica, projectSchedule(peer.doc).days[0]);
    addSheetRow(peer.doc, replica, sheet, 'csRecipients', { displayName: 'Local Alex', contactId: id, phone: '+111' });
    await peer.flush();
    await openModule(page, 'Open Call Sheets');
    await page.locator('.cs-shell:visible').getByRole('button', { name: 'Refresh stage', exact: true }).click();
    await button(page, 'Local Alex').click();
    await button(page, 'Compare contact details').click();
    const copy = page.getByLabel('Copy phone', { exact: true });
    await copy.check();
    editContacts(peer.doc, replica, [['ctPeople', id, 'workPhone', '+333']]);
    await expect(page.getByText('Directory: +333', { exact: true })).toBeVisible();
    await expect(copy).not.toBeChecked();
    editContacts(peer.doc, replica, [['ctPeople', id, 'workPhone', '+222']]);
    await expect(page.getByText('Directory: +222', { exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath('stale-refresh-selection.png') });
    await button(page, 'Accept selected contact details').click();
    await expect(page.getByLabel('Recipient phone', { exact: true })).toHaveValue('+111');
  } finally { peer.close(); }
});

test('private restore and duplication preserve contact aliases, tombstones and dangling links across Call Sheets', async ({ page }) => {
  const { projectId, docId } = await shotProject(page);
  const peer = await connect(page, projectId);
  const replica = writer('fixture');
  const archiveUrl = '/api/projects/' + projectId + '/contacts/archive';
  try {
    const survivor = addContactRecord(peer.doc, replica, 'ctPeople', { displayName: 'Alex' }, undefined, 'a');
    const alias = addContactRecord(peer.doc, replica, 'ctPeople', { displayName: 'Alex' }, undefined, 'b');
    const deleted = addContactRecord(peer.doc, replica, 'ctPeople', { displayName: 'Deleted contact' });
    peer.doc.getText(contactText(alias)).insert(0, 'Private alias note 6r1a');
    peer.doc.getText(contactText(deleted)).insert(0, 'Private tombstone note 6r1a');
    mergeContacts(peer.doc, replica, survivor, alias);
    const missing = 'unknown-contact';
    const ids = [alias, deleted, missing];
    const assignments = ids.map((personId, index) => addContactRecord(peer.doc, replica, 'ctCasting', {
      personId, characterId: index === 2 ? 'missing-two' : 'missing-one',
      kind: ['principal', 'double', 'voice'][index], startDate: null, endDate: null,
    }));
    editContacts(peer.doc, replica, [['ctPeople', deleted, 'exists', false]]);
    const schedule = createSchedule(peer.doc, replica, 'Production', []);
    createShootDay(peer.doc, replica, schedule, 'Copy stage', 'America/Toronto');
    const sheet = createCallSheet(peer.doc, replica, projectSchedule(peer.doc).days[0]);
    const rows = ids.map((contactId, index) => addSheetRow(peer.doc, replica, sheet, 'csRecipients', {
      contactId, displayName: 'Local ' + index, call: { minute: 360 + index, dayOffset: 0, fold: null },
    }));
    await peer.flush();

    const archiveResult = await page.request.get(archiveUrl);
    expect(archiveResult).toBeOK();
    const archive = await archiveResult.json();
    const script = await page.request.get('/api/docs/' + docId + '/export/json');
    expect(script).toBeOK();
    expect(await script.text()).not.toMatch(/Private alias note 6r1a|Private tombstone note 6r1a|"contacts"/);
    for (const options of ['?phone=true', '?unknown=true', '?phone=true&phone=true']) {
      expect((await page.request.get(archiveUrl + options)).status()).toBe(400);
    }
    editContacts(peer.doc, replica, [['ctPeople', survivor, 'company', 'Diverged since archive']]);
    await peer.flush();
    expect(await page.request.post(archiveUrl, { data: archive })).toBeOK();
    expect(await (await page.request.get(archiveUrl)).json()).toEqual(archive);

    const duplicate = await page.request.post('/api/projects/' + projectId + '/duplicate');
    expect(duplicate).toBeOK();
    const { project } = await duplicate.json();
    const copied = await connect(page, project.id);
    try {
      const data = projectContacts(copied.doc);
      const recipients = projectCallSheets(copied.doc).sheets[0].recipients;
      expect(data.people).toHaveLength(1);
      const byRole = ['principal', 'double', 'voice'].map(kind => data.casting.find(row => row.kind === kind)!);
      for (const [index, assignment] of byRole.entries()) {
        const recipient = recipients.find(row => row.displayName === 'Local ' + index)!;
        expect(assignment.id).not.toBe(assignments[index]);
        expect(assignment.storedPersonId).not.toBe(ids[index]);
        expect(assignment.characterId).not.toMatch(/^missing-/);
        expect(assignment.warnings).toContain('Missing character');
        expect(recipient).toMatchObject({ contactId: assignment.storedPersonId, call: { minute: 360 + index } });
        expect(recipient.id).not.toBe(rows[index]);
      }
      expect(byRole[0].characterId).toBe(byRole[1].characterId);
      expect(byRole[0].personId).toBe(data.people[0].id);
      expect(data.people[0].notes).toEqual([{ id: byRole[0].storedPersonId, text: 'Private alias note 6r1a', invalid: false }]);
      expect(data.tombstones).toEqual([{ id: byRole[1].storedPersonId, displayName: 'Deleted contact' }]);
      expect(collectContacts(copied.doc).texts).toContainEqual([contactText(byRole[1].storedPersonId!), 'Private tombstone note 6r1a']);
      expect(byRole.slice(1).every(row => row.warnings.includes('Missing person'))).toBe(true);
    } finally { copied.close(); }
  } finally { peer.close(); }
});

test('directory Undo includes the latest production note edit before older person changes', async ({ page }) => {
  const { projectId } = await shotProject(page);
  const peer = await connect(page, projectId);
  try {
    const id = addContactRecord(peer.doc, writer('fixture'), 'ctPeople', { displayName: 'Alex', company: 'Initial company' });
    await peer.flush();
    await openModule(page, 'Open Contacts');
    await contacts(page).getByRole('button', { name: 'Alex', exact: true }).click();
    const company = contacts(page).getByLabel('Company', { exact: true });
    await company.fill('Updated company');
    await company.press('Tab');
    const notes = contacts(page).getByLabel('Production notes', { exact: true });
    await notes.fill('New production note');
    await expect.poll(() => peer.doc.getText(contactText(id)).toString()).toBe('New production note');
    await button(page, 'Undo').click();
    await expect(company).toHaveValue('Updated company');
    await expect(notes).toHaveValue('');
  } finally { peer.close(); }
});

test('a private Contacts restore drops queued Contacts edits and replays a queued Schedule edit', async ({ page }) => {
  const { projectId } = await shotProject(page);
  const probe = await connect(page, projectId);
  const replica = writer('fixture');
  const archiveUrl = '/api/projects/' + projectId + '/contacts/archive';
  try {
    const id = addContactRecord(probe.doc, replica, 'ctPeople', { displayName: 'Alex', company: 'Archived company' });
    probe.doc.getText(contactText(id)).insert(0, 'Archived production notes');
    const schedule = createSchedule(probe.doc, replica, 'Production', []);
    createShootDay(probe.doc, replica, schedule, 'Original stage', 'America/Toronto');
    await probe.flush();
    const archive = await (await page.request.get(archiveUrl)).json();
    await openModule(page, 'Open Shooting Schedule');
    await expect(page.locator('.schedule-day:visible').getByRole('heading', { name: 'Original stage', exact: true })).toBeVisible();
    await openModule(page, 'Open Contacts');
    await contacts(page).getByRole('button', { name: 'Alex', exact: true }).click();
    await expect(contacts(page).getByLabel('Company', { exact: true })).toHaveValue('Archived company');

    await setSocket(page, projectId, true);
    await page.context().setOffline(true);
    await expect(contacts(page)).toContainText('Offline. Changes will sync');
    const company = contacts(page).getByLabel('Company', { exact: true });
    await company.fill('Queued company');
    await company.press('Tab');
    await contacts(page).getByLabel('Production notes', { exact: true }).fill('Queued production notes');
    await page.getByRole('tab', { name: /^(Shooting Schedule|Production)$/ }).click();
    await page.locator('.schedule-day:visible').getByRole('button', { name: 'Edit day' }).click();
    const day = page.getByRole('dialog', { name: 'Edit shoot day' });
    await day.getByLabel('Day label').fill('Queued stage');
    await day.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.locator('.schedule-day:visible').getByRole('heading', { name: 'Queued stage', exact: true })).toBeVisible();

    await page.context().setOffline(false);
    expect(await page.request.post(archiveUrl, { data: archive })).toBeOK();
    await setSocket(page, projectId, false);
    const generation = () => page.evaluate(id => localStorage.getItem('inkwell:generation:project:' + id) ?? '0', projectId);
    await expect.poll(generation, { timeout: 20_000 }).not.toBe('0');
    const fresh = await connect(page, projectId, await generation());
    try {
      await expect.poll(() => projectSchedule(fresh.doc).days[0]?.label, { timeout: 20_000 }).toBe('Queued stage');
      expect(projectContacts(fresh.doc).byPerson.get(id)).toMatchObject({
        company: 'Archived company', notes: [{ id, text: 'Archived production notes', invalid: false }],
      });
    } finally { fresh.close(); }
  } finally { probe.close(); }
});
