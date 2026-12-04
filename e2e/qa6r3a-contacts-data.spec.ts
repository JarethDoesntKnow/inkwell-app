import { expect, test, type Page } from '@playwright/test';
import { HocuspocusProvider } from '@hocuspocus/provider';
import WebSocket from 'ws';
import * as Y from 'yjs';
import {
  addContactRecord, contactText, editContacts, mergeContacts, projectContacts,
} from '@inkwell/shared/modules/contacts';
import {
  addSheetRow, createCallSheet, projectCallSheets,
} from '@inkwell/shared/modules/call-sheets';
import { createSchedule, createShootDay, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';
import { newUserContext } from './helpers';
import { shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block', actionTimeout: 12_000 });

const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const workspace = (page: Page) => page.locator('.contacts-shell:visible').last();

async function command(page: Page, name: string) {
  await page.getByRole('button', { name: 'Command palette (Ctrl/Cmd+P)', exact: true }).click();
  const palette = dialog(page, 'Command palette');
  await palette.getByRole('combobox').fill(name);
  await palette.getByRole('option').filter({ hasText: name }).first().click();
  await expect(palette).toHaveCount(0);
}

async function connect(page: Page, project: string, document = new Y.Doc(), generation = 0) {
  const session = (await page.context().cookies()).find(cookie => cookie.name === 'inkwell_session')!;
  const provider = new HocuspocusProvider({
    name: 'project:' + project,
    url: `ws://localhost:${process.env.E2E_PORT}/collab`,
    token: session.value + ':' + generation,
    document,
    WebSocketPolyfill: WebSocket,
  });
  await expect.poll(() => provider.isSynced).toBe(true);
  return {
    document,
    provider,
    async flush() { await expect.poll(() => provider.hasUnsyncedChanges).toBe(false); },
    close() { provider.destroy(); document.destroy(); },
  };
}

test('CT1 CT2 CT3 CT4 CT13 CT16: Keep/Use conflict resolution with undo (live & unavailable), merge disclosure + reset, alias field undo, and character reconciliation', async ({ page, browser }, info) => {
  const { projectId } = await shotProject(page);
  const email = crypto.randomUUID() + '@example.test';
  const peer = await newUserContext(browser, 'QA R3 Peer', email);
  expect(await page.request.post('/api/projects/' + projectId + '/members', { data: { email, role: 'editor' } })).toBeOK();

  const ownerDoc = await connect(page, projectId);
  let peerDoc: Awaited<ReturnType<typeof connect>> | undefined;
  try {
    const wA = { writer: 'qa6r3a-owner', clock: 0 };
    const wB = { writer: 'qa6r3a-peer', clock: 0 };
    ownerDoc.document.getMap('characters').set('CHAR-1', { id: 'CHAR-1', name: 'NORA', actor: 'Legacy Nora Actor', description: '' });

    const p1 = addContactRecord(ownerDoc.document, wA, 'ctPeople', {
      displayName: 'Riley', workPhone: '+1-555-PUBLIC', allowPublicPhone: true, archived: false,
    }, undefined, 'p-01');
    const p2 = addContactRecord(ownerDoc.document, wA, 'ctPeople', {
      displayName: 'Riley', workPhone: '+1-555-PRIVATE', allowPublicPhone: false, archived: false,
    }, undefined, 'p-02');
    const pHidden = addContactRecord(ownerDoc.document, wA, 'ctPeople', {
      displayName: 'Ghost Contact', workPhone: '+1-555-0000',
    }, undefined, 'p-03');
    const dept = addContactRecord(ownerDoc.document, wA, 'ctDepartments', { name: 'Grip' });
    const crew = addContactRecord(ownerDoc.document, wA, 'ctCrew', {
      personId: p1, departmentId: dept, job: 'Key Grip', startDate: null, endDate: null,
    });
    await ownerDoc.flush();

    peerDoc = await connect(peer.page, projectId);
    // Create concurrent conflicts on p1.company, dept.name, crew.job, and pHidden (exists + displayName)
    const snapA = new Y.Doc(), snapB = new Y.Doc();
    try {
      Y.applyUpdate(snapA, Y.encodeStateAsUpdate(ownerDoc.document));
      Y.applyUpdate(snapB, Y.encodeStateAsUpdate(peerDoc.document));
      const vecA = Y.encodeStateVector(snapA), vecB = Y.encodeStateVector(snapB);
      editContacts(snapA, { writer: 'qa6r3a-owner', clock: 50 }, [
        ['ctPeople', p1, 'company', 'Alpha Pictures'],
        ['ctDepartments', dept, 'name', 'Grip Alpha'],
        ['ctCrew', crew, 'job', 'Key Grip Alpha'],
        ['ctPeople', pHidden, 'exists', false],
        ['ctPeople', pHidden, 'displayName', 'Ghost Removed'],
      ]);
      editContacts(snapB, { writer: 'qa6r3a-peer', clock: 10 }, [
        ['ctPeople', p1, 'company', 'Beta Pictures'],
        ['ctDepartments', dept, 'name', 'Grip Beta'],
        ['ctCrew', crew, 'job', 'Key Grip Beta'],
        ['ctPeople', pHidden, 'exists', true],
        ['ctPeople', pHidden, 'displayName', 'Ghost Edited'],
      ]);
      Y.applyUpdate(ownerDoc.document, Y.encodeStateAsUpdate(snapA, vecA));
      Y.applyUpdate(peerDoc.document, Y.encodeStateAsUpdate(snapB, vecB));
    } finally { snapA.destroy(); snapB.destroy(); }
    await ownerDoc.flush();
    await peerDoc.flush();

    await command(page, 'Open Contacts');
    const view = workspace(page);

    // 1. Unavailable record conflict resolution + undo
    await view.getByText('Conflicting fields on unavailable records', { exact: true }).click();
    await expect(view).toContainText('Person · Ghost Removed');
    await expect(view).toContainText('Conflicting removal status');
    await page.screenshot({ path: info.outputPath('qa6r3a-hidden-conflicts.png') });

    // Restore unavailable record via Keep/Use ("Use removal status: Active")
    await view.getByRole('button', { name: /Use removal status: Active/i }).click();
    await expect.poll(() => projectContacts(ownerDoc.document).byPerson.has(pHidden)).toBe(true);
    // Undo restores the hidden conflict
    await view.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(() => projectContacts(ownerDoc.document).hiddenConflicts.some(h => h.id === pHidden)).toBe(true);

    // 2. Department Keep/Use conflict resolution + undo
    await view.locator('.contacts-departments > summary').click();
    await expect(view).toContainText('Conflicting name');
    await view.getByRole('button', { name: /Use name: Grip Beta/i }).click();
    await expect.poll(() => projectContacts(ownerDoc.document).byDepartment.get(dept)?.name).toBe('Grip Beta');
    await expect.poll(() => projectContacts(ownerDoc.document).byDepartment.get(dept)?.warnings).toEqual([]);
    await view.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(() => projectContacts(ownerDoc.document).byDepartment.get(dept)?.warnings).toContain('Conflicting name');

    // 3. Open Riley (p1), resolve company conflict via Keep/Use + undo, resolve crew job conflict via Keep/Use
    await view.getByRole('button', { name: 'Riley', exact: true }).first().click();
    await expect(view).toContainText('Conflicting company');
    await page.screenshot({ path: info.outputPath('qa6r3a-person-conflicts.png') });
    await view.getByRole('button', { name: /Use company: Beta Pictures/i }).click();
    await expect.poll(() => projectContacts(ownerDoc.document).byPerson.get(p1)?.company).toBe('Beta Pictures');
    await expect.poll(() => projectContacts(ownerDoc.document).byPerson.get(p1)?.warnings).not.toContain('Conflicting company');
    await view.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(() => projectContacts(ownerDoc.document).byPerson.get(p1)?.warnings).toContain('Conflicting company');

    // Resolve crew job conflict via Keep/Use
    await view.getByRole('button', { name: /Use job: Key Grip Beta/i }).click();
    await expect.poll(() => projectContacts(ownerDoc.document).crew.find(r => r.id === crew)?.job).toBe('Key Grip Beta');
    await expect.poll(() => projectContacts(ownerDoc.document).crew.find(r => r.id === crew)?.warnings).not.toContain('Conflicting job');

    // 4. Merge preview discloses all fields and resets allowPublicPhone because surviving phone is p2's private phone
    await view.getByRole('button', { name: 'Merge duplicate', exact: true }).click();
    const mergeDlg = dialog(page, 'Merge duplicate contacts');
    await expect(mergeDlg).toContainText('Archived status');
    await expect(mergeDlg).toContainText('Public phone permission');
    await expect(mergeDlg).toContainText('Allowed / Off → Off');
    await page.screenshot({ path: info.outputPath('qa6r3a-merge-preview.png') });
    await mergeDlg.getByRole('button', { name: 'Merge people', exact: true }).click();
    await expect(mergeDlg).toHaveCount(0);
    await expect.poll(() => projectContacts(ownerDoc.document).byPerson.get(p1)?.aliases).toEqual([p1, p2]);
    expect(projectContacts(ownerDoc.document).byPerson.get(p1)?.allowPublicPhone).toBe(false);

    // 5. Character reconciliation preserves legacy actor text
    await view.getByRole('button', { name: 'Back to directory', exact: true }).click();
    await view.getByText('Characters and legacy actor text', { exact: true }).click();
    await view.getByRole('button', { name: 'Reconcile NORA', exact: true }).click();
    const assignDlg = dialog(page, 'Assign cast');
    await expect(assignDlg).toContainText('Legacy actor text: Legacy Nora Actor');
    await assignDlg.getByRole('combobox', { name: 'Person', exact: true }).selectOption(p1);
    await assignDlg.getByRole('button', { name: 'Reconcile and assign', exact: true }).click();
    await expect(assignDlg).toHaveCount(0);
    await expect.poll(() => projectContacts(ownerDoc.document).casting.length).toBe(1);
    expect(ownerDoc.document.getMap('characters').get('CHAR-1')).toMatchObject({ actor: 'Legacy Nora Actor' });
  } finally {
    ownerDoc.close();
    peerDoc?.close();
    await peer.ctx.close();
  }
});

test('CT5 CT9 CT14 CT15: private archive restore persists confirmation across replacement and project duplication preserves merged aliases, notes, tombstones, and Call Sheet recipient overrides', async ({ page }, info) => {
  const { projectId } = await shotProject(page);
  const ownerDoc = await connect(page, projectId);
  try {
    const w = { writer: 'qa6r3a-port', clock: 0 };
    const p1 = addContactRecord(ownerDoc.document, w, 'ctPeople', { displayName: 'Morgan', workPhone: '+1-555-1001' }, undefined, 'm-01');
    const p2 = addContactRecord(ownerDoc.document, w, 'ctPeople', { displayName: 'Morgan', workPhone: '+1-555-1002' }, undefined, 'm-02');
    const pRemoved = addContactRecord(ownerDoc.document, w, 'ctPeople', { displayName: 'Old Crew' }, undefined, 'm-03');
    editContacts(ownerDoc.document, w, [['ctPeople', pRemoved, 'exists', false]]);
    ownerDoc.document.getText(contactText(p1)).insert(0, 'Survivor note');
    ownerDoc.document.getText(contactText(p2)).insert(0, 'Alias note');
    mergeContacts(ownerDoc.document, w, p1, p2);

    const schedId = createSchedule(ownerDoc.document, w, 'Main', []);
    const dayId = createShootDay(ownerDoc.document, w, schedId, 'Stage Day', 'America/Toronto', undefined, { date: '2026-12-01' });
    const day = projectSchedule(ownerDoc.document).days.find(d => d.id === dayId)!;
    const sheetId = createCallSheet(ownerDoc.document, w, day);
    addSheetRow(ownerDoc.document, w, sheetId, 'csRecipients', {
      displayName: 'Morgan Copied',
      contactId: p2,
      phone: '+1-555-1002',
      call: { minute: 420, dayOffset: 0, fold: null },
    });
    await ownerDoc.flush();

    // Strict option check (CT15): unknown and duplicate query params rejected
    const badOpt = await page.request.get(`/api/projects/${projectId}/contacts/csv?unknown=1`);
    expect(badOpt.status()).toBe(400);
    const dupOpt = await page.request.get(`/api/projects/${projectId}/contacts/csv?phone=1&phone=1`);
    expect(dupOpt.status()).toBe(400);

    // Download private archive
    const archiveRes = await page.request.get(`/api/projects/${projectId}/contacts/archive`);
    expect(archiveRes.ok()).toBe(true);
    const archiveJson = await archiveRes.text();

    // Mutate live Contacts before restoring
    editContacts(ownerDoc.document, w, [['ctPeople', p1, 'company', 'Temporary Mutated Co']]);
    await ownerDoc.flush();

    // Open Contacts and restore via UI Private archive dialog; verify "Contacts restored." persists across doc replacement
    await command(page, 'Open Contacts');
    const view = workspace(page);
    await view.getByRole('button', { name: 'Private archive', exact: true }).click();
    const archDlg = dialog(page, 'Private Contacts archive');
    await archDlg.getByLabel('Contacts archive').setInputFiles({
      name: 'contacts.json',
      mimeType: 'application/json',
      buffer: Buffer.from(archiveJson),
    });
    await expect(archDlg).toContainText('Selected archive: contacts.json');
    await archDlg.getByRole('button', { name: 'Restore Contacts from archive', exact: true }).click();
    await expect(archDlg.getByRole('status')).toHaveText('Contacts restored.');
    await page.screenshot({ path: info.outputPath('qa6r3a-archive-restored.png') });
    await page.keyboard.press('Escape');
    await expect(archDlg).toHaveCount(0);

    // Verify restored state via server archive endpoint (project generation advanced to 1 after restore)
    const afterRestoreRes = await page.request.get(`/api/projects/${projectId}/contacts/archive`);
    expect(afterRestoreRes.ok()).toBe(true);
    expect(await afterRestoreRes.json()).toEqual(JSON.parse(archiveJson));

    // Duplicate project via API and verify Contacts + Call Sheets share remapped contact IDs
    const dupRes = await page.request.post(`/api/projects/${projectId}/duplicate`, { data: { name: 'QA R3 Duplicate' } });
    expect(dupRes.ok()).toBe(true);
    const { project: dupProject } = await dupRes.json() as { project: { id: string } };
    const dupDoc = await connect(page, dupProject.id);
    try {
      const dupDir = projectContacts(dupDoc.document);
      const dupSheets = projectCallSheets(dupDoc.document);
      expect(dupDir.people).toHaveLength(1);
      expect(dupDir.people[0].id).not.toBe(p1);
      expect(dupDir.people[0].aliases).toHaveLength(2);
      expect(dupDir.tombstones).toHaveLength(1);
      expect(dupDir.people[0].notes.map(n => n.text).sort()).toEqual(['Alias note', 'Survivor note']);
      const recip = dupSheets.sheets[0].recipients[0];
      expect(recip.call).toEqual({ minute: 420, dayOffset: 0, fold: null });
      expect(dupDir.resolution.get(recip.contactId!)).toBe(dupDir.people[0].id);
    } finally { dupDoc.close(); }
  } finally {
    ownerDoc.close();
  }
});
