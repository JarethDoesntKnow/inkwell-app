import { expect, test, type Page } from '@playwright/test';
import { HocuspocusProvider } from '@hocuspocus/provider';
import WebSocket from 'ws';
import * as Y from 'yjs';
import {
  addContactRecord, contactText, editContacts, mergeContacts, projectContacts,
} from '@inkwell/shared/modules/contacts';
import {
  addSheetRow, createCallSheet, daySource, draftDigest, editCallSheet, projectCallSheets,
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

async function connect(page: Page, project: string, document = new Y.Doc()) {
  const session = (await page.context().cookies()).find(cookie => cookie.name === 'inkwell_session')!;
  const provider = new HocuspocusProvider({
    name: 'project:' + project,
    url: `ws://localhost:${process.env.E2E_PORT}/collab`,
    token: session.value + ':0',
    document,
    WebSocketPolyfill: WebSocket,
  });
  await expect.poll(() => provider.isSynced).toBe(true);
  return { document, provider, close() { provider.destroy(); document.destroy(); } };
}

test('CT1 CT2 CT3 CT4 CT13 CT16: conflict warnings on registers, merge-class supersede, concurrent dept reorder+rename, stale permission invalidation, and pane Undo after remote merge', async ({ page, browser }, info) => {
  const { projectId, docId } = await shotProject(page);
  const email = crypto.randomUUID() + '@example.test';
  const peer = await newUserContext(browser, 'QA Peer', email);
  expect(await page.request.post('/api/projects/' + projectId + '/members', { data: { email, role: 'editor' } })).toBeOK();

  const ownerDoc = await connect(page, projectId);
  let peerDoc: Awaited<ReturnType<typeof connect>> | undefined;
  try {
    const wA = { writer: 'owner-sync', clock: 0 };
    const wB = { writer: 'peer-sync', clock: 0 };
    const personA = addContactRecord(ownerDoc.document, wA, 'ctPeople', {
      displayName: 'Alex Mercer', workPhone: '+1-555-0100', company: 'North Studio',
    }, undefined, 'p-alpha');
    const personB = addContactRecord(ownerDoc.document, wA, 'ctPeople', {
      displayName: 'Alex M.', workPhone: '+1-555-0200',
    }, undefined, 'p-beta');
    const dept1 = addContactRecord(ownerDoc.document, wA, 'ctDepartments', { name: 'Camera' });
    const dept2 = addContactRecord(ownerDoc.document, wA, 'ctDepartments', { name: 'Sound' });
    const crewId = addContactRecord(ownerDoc.document, wA, 'ctCrew', {
      personId: personA, departmentId: dept1, job: 'Operator', startDate: null, endDate: null,
    });
    await expect.poll(() => ownerDoc.provider.hasUnsyncedChanges).toBe(false);

    // Create concurrent conflicts on person workPhone, department name, and crew job via offline snapshots.
    peerDoc = await connect(peer.page, projectId);
    const snapA = new Y.Doc(), snapB = new Y.Doc();
    try {
      Y.applyUpdate(snapA, Y.encodeStateAsUpdate(ownerDoc.document));
      Y.applyUpdate(snapB, Y.encodeStateAsUpdate(peerDoc.document));
      const vecA = Y.encodeStateVector(snapA), vecB = Y.encodeStateVector(snapB);
      editContacts(snapA, wA, [
        ['ctPeople', personA, 'workPhone', '+1-555-0111'],
        ['ctDepartments', dept1, 'name', 'Camera A'],
        ['ctCrew', crewId, 'job', 'A-Cam Operator'],
      ]);
      editContacts(snapB, wB, [
        ['ctPeople', personA, 'workPhone', '+1-555-0122'],
        ['ctDepartments', dept1, 'name', 'Camera B'],
        ['ctCrew', crewId, 'job', 'Steadicam Operator'],
      ]);
      Y.applyUpdate(ownerDoc.document, Y.encodeStateAsUpdate(snapA, vecA));
      Y.applyUpdate(peerDoc.document, Y.encodeStateAsUpdate(snapB, vecB));
    } finally { snapA.destroy(); snapB.destroy(); }

    await command(page, 'Open Contacts');
    await workspace(page).getByText('Departments', { exact: true }).click();
    await expect(workspace(page)).toContainText('Conflicting name');
    await workspace(page).getByRole('button', { name: 'Alex Mercer', exact: true }).click();
    // builder: Finding #11 formats conflict warnings in the UI using human-readable field labels ("Conflicting work phone").
    await expect(workspace(page)).toContainText('Conflicting work phone');
    await expect(workspace(page)).toContainText('Conflicting job');

    await page.screenshot({ path: info.outputPath('qa6r2a-conflicts-visible.png'), fullPage: true });

    // Merge Alex Mercer and Alex M., then edit workPhone once to verify merge-class supersede clears conflict.
    await workspace(page).getByRole('button', { name: 'Merge duplicate', exact: true }).click();
    const merge = dialog(page, 'Merge duplicate contacts');
    await merge.getByRole('combobox', { name: 'Duplicate person' }).selectOption(personB);
    await merge.getByRole('button', { name: 'Merge people', exact: true }).click();
    await expect(merge).toHaveCount(0);

    const phoneInput = workspace(page).getByRole('textbox', { name: /^Work phone/ });
    await phoneInput.fill('+1-555-0999');
    await phoneInput.press('Tab');
    // builder: Finding #11 formats conflict warnings in the UI using human-readable field labels ("Conflicting work phone").
    await expect(workspace(page)).not.toContainText('Conflicting work phone');
    await expect.poll(() => {
      const merged = projectContacts(ownerDoc.document).byPerson.get(personA)!;
      return merged.workPhone === '+1-555-0999' && !merged.warnings.includes('Conflicting workPhone');
    }).toBe(true);

    // Permission dialog stale acceptance on edit-and-revert: open dialog, remote peer toggles allowPublicPhone true then false.
    await workspace(page).getByLabel('Allow phone on approved public contact cards').click();
    const perm = dialog(page, 'Change public contact permission');
    await expect(perm).toContainText('This project has 0 published releases.');
    const confirmBtn = perm.getByRole('button', { name: 'Confirm permission', exact: true });
    await expect(confirmBtn).toHaveAttribute('aria-disabled', 'false');

    const permSnap = new Y.Doc();
    try {
      Y.applyUpdate(permSnap, Y.encodeStateAsUpdate(peerDoc.document));
      const base = Y.encodeStateVector(permSnap);
      editContacts(permSnap, wB, [['ctPeople', personA, 'allowPublicPhone', true]]);
      editContacts(permSnap, wB, [['ctPeople', personA, 'allowPublicPhone', false]]);
      Y.applyUpdate(peerDoc.document, Y.encodeStateAsUpdate(permSnap, base));
    } finally { permSnap.destroy(); }

    await expect(perm).toContainText('The permission changed while you reviewed it.');
    await expect(confirmBtn).toHaveAttribute('aria-disabled', 'true');
    await page.screenshot({ path: info.outputPath('qa6r2a-permission-stale.png'), fullPage: true });
    await perm.getByRole('button', { name: 'Close', exact: true }).click();

    // Concurrent department reorder and rename by two browser editors.
    await peer.page.goto('/p/' + projectId + '/d/' + docId);
    await command(peer.page, 'Open Contacts');
    await workspace(peer.page).getByText('Departments', { exact: true }).click();

    // Owner focuses department 2 name while peer moves department 2 earlier.
    const dept2Name = workspace(page).getByRole('textbox', { name: /^Department name 2/ });
    await dept2Name.fill('Audio');
    // builder: WCAG 2.5.3 label-in-name (Finding #12) changed Move button accessible name to keep visible text contiguous ("Move earlier: Sound").
    await workspace(peer.page).getByRole('button', { name: 'Move earlier: Sound', exact: true }).click();
    await expect.poll(() => projectContacts(ownerDoc.document).departments[0].id).toBe(dept2);
    // Commit owner's rename (or blur) and verify both browsers converge to [Audio, Camera*].
    await dept2Name.press('Tab');
    await expect.poll(() => projectContacts(ownerDoc.document).departments.map(d => d.id)).toEqual([dept2, dept1]);
    await expect.poll(() => projectContacts(peerDoc!.document).departments.map(d => d.id)).toEqual([dept2, dept1]);
    // Verify rename was not clobbered by concurrent reorder.
    await expect(workspace(peer.page).getByRole('textbox', { name: /^Department name 1/ })).toHaveValue('Audio');

    // Pane Undo after a remote merge: create 2 fresh contacts, local user edits alias + alias note, remote peer merges them, then local clicks pane Undo.
    const c1 = addContactRecord(ownerDoc.document, wA, 'ctPeople', { displayName: 'Dana One', workPhone: '+10' }, undefined, 'u-one');
    const c2 = addContactRecord(ownerDoc.document, wA, 'ctPeople', { displayName: 'Dana Two', workPhone: '+20' }, undefined, 'u-two');
    await workspace(page).getByRole('button', { name: 'Dana Two', exact: true }).click();
    const c2Phone = workspace(page).getByRole('textbox', { name: /^Work phone/ });
    await c2Phone.fill('+25');
    await c2Phone.press('Tab');
    const c2Notes = workspace(page).getByRole('textbox', { name: /^Production notes/ });
    await c2Notes.fill('Local note on Dana Two');
    await expect.poll(() => ownerDoc.document.getText(contactText(c2)).toString()).toBe('Local note on Dana Two');

    // Peer merges u-one and u-two (survivor u-one) and sets company on u-one.
    mergeContacts(peerDoc.document, wB, c1, c2);
    editContacts(peerDoc.document, wB, [['ctPeople', c1, 'company', 'Peer Studio']]);
    await expect(workspace(page).getByRole('heading', { name: 'Dana Two', exact: true })).toBeVisible();
    await expect(workspace(page).getByRole('textbox', { name: /^Company/ })).toHaveValue('Peer Studio');

    // Click pane Undo twice: first undoes local alias note, second undoes local alias phone edit; remote merge & Peer Studio survive!
    await workspace(page).getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(() => ownerDoc.document.getText(contactText(c2)).toString()).toBe('');
    expect(projectContacts(ownerDoc.document).byPerson.get(c1)!.aliases).toEqual([c1, c2]);
    await workspace(page).getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(() => projectContacts(ownerDoc.document).byPerson.get(c1)!.workPhone).not.toBe('+25');
    expect(projectContacts(ownerDoc.document).byPerson.get(c1)).toMatchObject({ id: c1, company: 'Peer Studio' });
    expect(projectContacts(ownerDoc.document).byPerson.get(c1)!.aliases).toEqual([c1, c2]);
  } finally {
    peerDoc?.close();
    ownerDoc.close();
    await peer.ctx.close();
  }
});

test('CT4 CT5 CT13: pane Undo order (fields + notes) in Call Sheets keeps published releases untouched, and public contact card approval invalidates on edit-and-revert', async ({ page, browser }, info) => {
  const { projectId } = await shotProject(page);
  const actor = await connect(page, projectId);
  const guest = await browser.newContext();
  const writer = { writer: 'seed', clock: 0 };
  try {
    const person = addContactRecord(actor.document, writer, 'ctPeople', {
      displayName: 'Sam Coordinator', workPhone: '+1-555-7777', allowPublicPhone: true,
    });
    const schedule = createSchedule(actor.document, writer, 'Main', []);
    createShootDay(actor.document, writer, schedule, 'Day 1', 'America/Toronto', undefined, {
      date: '2026-11-29', generalCall: { minute: 420, dayOffset: 0, fold: null },
    });
    const day = projectSchedule(actor.document).days[0];
    const sheetId = createCallSheet(actor.document, writer, day);
    const cardId = addSheetRow(actor.document, writer, sheetId, 'csPublicContacts', {
      label: 'Production Office', phone: '+1-555-7777', email: '', contactId: person,
    });
    await expect.poll(() => actor.provider.hasUnsyncedChanges).toBe(false);

    // Publish Release 1 before editing draft, and create a public link.
    const before = projectCallSheets(actor.document).sheets[0];
    const pub = await page.request.post(`/api/projects/${projectId}/callsheets/${sheetId}/publish`, {
      data: { key: crypto.randomUUID(), draftHash: await draftDigest(before), dayHash: daySource(day).sourceHash, acknowledge: true },
    });
    expect(pub).toBeOK();
    const { release } = await pub.json();
    const grantRes = await page.request.post(`/api/projects/${projectId}/callsheets/releases/${release.id}/grants`, { data: { recipientId: null } });
    expect(grantRes).toBeOK();
    const token = ((await grantRes.json()).grant.url as string).split('/').at(-1)!;
    const frozenBefore = await (await guest.request.get(`/api/public/callsheets/${token}/view`)).text();

    // Open Call Sheets draft, edit title then Public notices, then approve public contact card.
    await command(page, 'Open Call Sheets');
    await page.locator('.cs-shell:visible').getByRole('button', { name: 'Day 1', exact: true }).click();
    const draft = page.getByRole('region', { name: /^Call sheet draft/ });

    const titleInput = draft.getByLabel('Title', { exact: true });
    await titleInput.fill('Day 1 Revised');
    await titleInput.press('Tab');
    const notices = draft.getByLabel('Public notices', { exact: true });
    await notices.fill('Bring rain gear');
    await expect(notices).toHaveValue('Bring rain gear');

    // Approve the public contact card.
    const cardCheckbox = draft.getByRole('checkbox', { name: 'Approve these details for public links' }).first();
    await cardCheckbox.check();
    await expect.poll(() => projectCallSheets(actor.document).sheets[0].publicContacts[0].approved).toBe(true);

    // Remote peer edits card phone and reverts it to '+1-555-7777' in one update -> approval must be invalidated!
    const snap = new Y.Doc();
    try {
      Y.applyUpdate(snap, Y.encodeStateAsUpdate(actor.document));
      const base = Y.encodeStateVector(snap);
      editCallSheet(snap, { writer: 'remote', clock: 0 }, [['csPublicContacts', cardId, 'phone', '+1-555-0000']]);
      editCallSheet(snap, { writer: 'remote', clock: 1 }, [['csPublicContacts', cardId, 'phone', '+1-555-7777']]);
      Y.applyUpdate(actor.document, Y.encodeStateAsUpdate(snap, base));
    } finally { snap.destroy(); }

    await expect(cardCheckbox).not.toBeChecked();
    await page.screenshot({ path: info.outputPath('qa6r2a-callsheet-approval-invalidated.png'), fullPage: true });

    // Trigger pane Undo via Mod-z outside inputs (undoes approval -> undoes notices -> undoes title) without touching Release 1.
    await draft.getByRole('heading', { level: 1 }).click();
    await page.keyboard.press('Control+z'); // undoes approval click
    await page.keyboard.press('Control+z'); // undoes Public notices
    await expect(notices).toHaveValue('');
    await expect(titleInput).toHaveValue('Day 1 Revised');
    await page.keyboard.press('Control+z'); // undoes Title
    await expect(titleInput).toHaveValue('Day 1');

    // Published Release 1 and public link remain identical.
    const frozenAfter = await (await guest.request.get(`/api/public/callsheets/${token}/view`)).text();
    expect(frozenAfter).toBe(frozenBefore);
  } finally {
    actor.close();
    await guest.close();
  }
});
