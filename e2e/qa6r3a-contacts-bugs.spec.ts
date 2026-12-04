import { expect, test, type Page } from '@playwright/test';
import { HocuspocusProvider } from '@hocuspocus/provider';
import WebSocket from 'ws';
import * as Y from 'yjs';
import {
  addContactRecord, editContacts, projectContacts, readContactsRegisters, updateContactAssignment,
} from '@inkwell/shared/modules/contacts';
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
  return {
    document,
    provider,
    async flush() { await expect.poll(() => provider.hasUnsyncedChanges).toBe(false); },
    close() { provider.destroy(); document.destroy(); },
  };
}

test('BUG 4 (Critical Privacy / CT16): Permission dialog fails to go stale when a peer changes workPhone while open, approving an unseen private phone', async ({ page, browser }, info) => {
  const { projectId } = await shotProject(page);
  const email = crypto.randomUUID() + '@example.test';
  const peer = await newUserContext(browser, 'QA Phone Peer', email);
  expect(await page.request.post('/api/projects/' + projectId + '/members', { data: { email, role: 'editor' } })).toBeOK();

  const ownerDoc = await connect(page, projectId);
  let peerDoc: Awaited<ReturnType<typeof connect>> | undefined;
  try {
    const personId = addContactRecord(ownerDoc.document, { writer: 'seed', clock: 0 }, 'ctPeople', {
      displayName: 'Taylor Public', workPhone: '+1-555-OFFICE', allowPublicPhone: false,
    });
    await ownerDoc.flush();
    peerDoc = await connect(peer.page, projectId);

    await command(page, 'Open Contacts');
    const view = workspace(page);
    await view.getByRole('button', { name: 'Taylor Public', exact: true }).click();
    await expect(view.getByRole('textbox', { name: /^Work phone/ })).toHaveValue('+1-555-OFFICE');

    // Open Permission dialog to approve '+1-555-OFFICE'
    await view.getByLabel('Allow phone on approved public contact cards').click();
    const permDlg = dialog(page, 'Change public contact permission');
    await expect(permDlg.getByRole('status')).toHaveText('This project has 0 published releases.');
    const confirm = permDlg.getByRole('button', { name: 'Confirm permission', exact: true });
    await expect(confirm).toHaveAttribute('aria-disabled', 'false');

    // While Permission dialog is open, peer changes workPhone to a private home number!
    editContacts(peerDoc.document, { writer: 'peer-phone', clock: 10 }, [
      ['ctPeople', personId, 'workPhone', '+1-555-PRIVATE-HOME'],
    ]);
    await peerDoc.flush();
    await expect.poll(() => projectContacts(ownerDoc.document).byPerson.get(personId)?.workPhone).toBe('+1-555-PRIVATE-HOME');

    await page.screenshot({ path: info.outputPath('qa6r3a-bug4-permission-stale.png') });
    // Expected: dialog MUST detect the phone changed and disable Confirm with an alert!
    await expect(confirm).toHaveAttribute('aria-disabled', 'true');
  } finally {
    ownerDoc.close();
    peerDoc?.close();
    await peer.ctx.close();
  }
});

test('BUG 5 (Major Data Loss): Contacts AssignmentForm re-saves stale conflicted job and overwrites a peer edit made while the form was open', async ({ page, browser }, info) => {
  const { projectId } = await shotProject(page);
  const email = crypto.randomUUID() + '@example.test';
  const peer = await newUserContext(browser, 'QA Form Peer', email);
  expect(await page.request.post('/api/projects/' + projectId + '/members', { data: { email, role: 'editor' } })).toBeOK();

  const ownerDoc = await connect(page, projectId);
  let peerDoc: Awaited<ReturnType<typeof connect>> | undefined;
  try {
    const wA = { writer: 'owner-f', clock: 0 };
    const person = addContactRecord(ownerDoc.document, wA, 'ctPeople', { displayName: 'Alex Crew' });
    const dept = addContactRecord(ownerDoc.document, wA, 'ctDepartments', { name: 'Electric' });
    const crew = addContactRecord(ownerDoc.document, wA, 'ctCrew', {
      personId: person, departmentId: dept, job: 'Electrician', startDate: '2026-05-01', endDate: null,
    });
    await ownerDoc.flush();

    peerDoc = await connect(peer.page, projectId);
    // Create a concurrent conflict on crew.job ("Gaffer" vs "Key Grip", "Gaffer" wins)
    const snapA = new Y.Doc(), snapB = new Y.Doc();
    try {
      Y.applyUpdate(snapA, Y.encodeStateAsUpdate(ownerDoc.document));
      Y.applyUpdate(snapB, Y.encodeStateAsUpdate(peerDoc.document));
      const vecA = Y.encodeStateVector(snapA), vecB = Y.encodeStateVector(snapB);
      editContacts(snapA, { writer: 'z-wins', clock: 10 }, [['ctCrew', crew, 'job', 'Gaffer']]);
      editContacts(snapB, { writer: 'a-loses', clock: 10 }, [['ctCrew', crew, 'job', 'Key Grip']]);
      Y.applyUpdate(ownerDoc.document, Y.encodeStateAsUpdate(snapA, vecA));
      Y.applyUpdate(peerDoc.document, Y.encodeStateAsUpdate(snapB, vecB));
    } finally { snapA.destroy(); snapB.destroy(); }
    await ownerDoc.flush();
    await peerDoc.flush();

    await command(page, 'Open Contacts');
    const view = workspace(page);
    await view.getByRole('button', { name: 'Alex Crew', exact: true }).click();
    await expect(view).toContainText('Conflicting job');

    // Open Edit assignment modal (user intends ONLY to update Start date)
    await view.getByRole('button', { name: /Edit Gaffer/ }).click();
    const form = dialog(page, 'Edit assignment');
    await form.getByLabel('Start date').fill('2026-05-09');

    // While form is open, peer resolves/updates job to "Chief Lighting Tech"
    editContacts(peerDoc.document, { writer: 'peer-resolve', clock: 30 }, [['ctCrew', crew, 'job', 'Chief Lighting Tech']]);
    await peerDoc.flush();
    await expect.poll(() => projectContacts(ownerDoc.document).crew.find(r => r.id === crew)?.job).toBe('Chief Lighting Tech');

    // Local user saves without touching Job
    await form.getByRole('button', { name: 'Save assignment', exact: true }).click();
    await expect(form).toHaveCount(0);
    await expect.poll(() => projectContacts(ownerDoc.document).crew.find(r => r.id === crew)?.startDate).toBe('2026-05-09');

    await page.screenshot({ path: info.outputPath('qa6r3a-bug5-assignment-overwrite.png') });
    // Expected: peer's unseen job edit "Chief Lighting Tech" MUST NOT be overwritten with stale "Gaffer"!
    expect(projectContacts(ownerDoc.document).crew.find(r => r.id === crew)?.job).toBe('Chief Lighting Tech');
  } finally {
    ownerDoc.close();
    peerDoc?.close();
    await peer.ctx.close();
  }
});

test('BUG 6a (Major): resolving departmentId conflict on an unavailable ctCrew record leaves mismatched placement.parentId (Incomplete crew assignment)', async ({ page, browser }, info) => {
  const { projectId } = await shotProject(page);
  const email = crypto.randomUUID() + '@example.test';
  const peer = await newUserContext(browser, 'QA Crew Peer', email);
  expect(await page.request.post('/api/projects/' + projectId + '/members', { data: { email, role: 'editor' } })).toBeOK();

  const ownerDoc = await connect(page, projectId);
  let peerDoc: Awaited<ReturnType<typeof connect>> | undefined;
  try {
    const wA = { writer: 'owner-c', clock: 0 };
    const person = addContactRecord(ownerDoc.document, wA, 'ctPeople', { displayName: 'Jordan Sound' });
    const deptCam = addContactRecord(ownerDoc.document, wA, 'ctDepartments', { name: 'Camera' });
    const deptGrip = addContactRecord(ownerDoc.document, wA, 'ctDepartments', { name: 'Grip' });
    const deptSound = addContactRecord(ownerDoc.document, wA, 'ctDepartments', { name: 'Sound' });
    const crew = addContactRecord(ownerDoc.document, wA, 'ctCrew', {
      personId: person, departmentId: deptCam, job: 'Boom Op', startDate: null, endDate: null,
    });
    await ownerDoc.flush();

    peerDoc = await connect(peer.page, projectId);
    const snapA = new Y.Doc(), snapB = new Y.Doc();
    try {
      Y.applyUpdate(snapA, Y.encodeStateAsUpdate(ownerDoc.document));
      Y.applyUpdate(snapB, Y.encodeStateAsUpdate(peerDoc.document));
      const vecA = Y.encodeStateVector(snapA), vecB = Y.encodeStateVector(snapB);
      // Peer A moves crew to Grip AND removes the crew assignment (exists=false)
      updateContactAssignment(snapA, { writer: 'owner-c', clock: 30 }, 'ctCrew', crew, { departmentId: deptGrip });
      editContacts(snapA, { writer: 'owner-c', clock: 31 }, [['ctCrew', crew, 'exists', false]]);
      // Peer B concurrently moves crew to Sound
      updateContactAssignment(snapB, { writer: 'peer-c', clock: 20 }, 'ctCrew', crew, { departmentId: deptSound });
      Y.applyUpdate(ownerDoc.document, Y.encodeStateAsUpdate(snapA, vecA));
      Y.applyUpdate(peerDoc.document, Y.encodeStateAsUpdate(snapB, vecB));
    } finally { snapA.destroy(); snapB.destroy(); }
    await ownerDoc.flush();
    await peerDoc.flush();

    await command(page, 'Open Contacts');
    const view = workspace(page);
    await view.getByText('Conflicting fields on unavailable records', { exact: true }).click();
    await expect(view).toContainText('Crew assignment · Boom Op');
    // Resolve department conflict on unavailable crew to Sound, then restore exists=true
    await view.getByRole('button', { name: /Use department: Sound/i }).click();
    // builder: Resolving departmentId through updateContactAssignment now resolves both departmentId and placement together, so the unavailable record has no remaining conflicts and leaves hiddenConflicts; poll the register directly instead.
    await expect.poll(() =>
      readContactsRegisters(ownerDoc.document).maps.get('ctCrew')?.get(crew)?.get('departmentId')?.[0]?.v,
    ).toBe(deptSound);
    expect(projectContacts(ownerDoc.document).hiddenConflicts.find(h => h.id === crew)).toBeUndefined();

    editContacts(ownerDoc.document, { writer: 'restore-crew', clock: 60 }, [['ctCrew', crew, 'exists', true]]);
    await ownerDoc.flush();

    const restored = projectContacts(ownerDoc.document).crew.find(r => r.id === crew)!;
    await page.screenshot({ path: info.outputPath('qa6r3a-bug6a-hidden-crew-dept.png') });
    expect(restored.departmentId).toBe(deptSound);
    // Expected: placement.parentId must match departmentId (no "Incomplete crew assignment"!)
    expect(restored.placement?.parentId).toBe(deptSound);
    expect(restored.warnings).not.toContain('Incomplete crew assignment');
  } finally {
    ownerDoc.close();
    peerDoc?.close();
    await peer.ctx.close();
  }
});

test('BUG 6b (Major): unguarded placement conflict resolution on live ctCrew lets user write a placement with mismatched parentId, breaking the crew assignment', async ({ page, browser }, info) => {
  const { projectId } = await shotProject(page);
  const email = crypto.randomUUID() + '@example.test';
  const peer = await newUserContext(browser, 'QA Placement Peer', email);
  expect(await page.request.post('/api/projects/' + projectId + '/members', { data: { email, role: 'editor' } })).toBeOK();

  const ownerDoc = await connect(page, projectId);
  let peerDoc: Awaited<ReturnType<typeof connect>> | undefined;
  try {
    const wA = { writer: 'owner-p', clock: 0 };
    const person = addContactRecord(ownerDoc.document, wA, 'ctPeople', { displayName: 'Casey Rig' });
    const deptA = addContactRecord(ownerDoc.document, wA, 'ctDepartments', { name: 'Camera' });
    const deptB = addContactRecord(ownerDoc.document, wA, 'ctDepartments', { name: 'Lighting' });
    const deptC = addContactRecord(ownerDoc.document, wA, 'ctDepartments', { name: 'Sound' });
    const crew = addContactRecord(ownerDoc.document, wA, 'ctCrew', {
      personId: person, departmentId: deptA, job: 'Tech', startDate: null, endDate: null,
    });
    await ownerDoc.flush();

    peerDoc = await connect(peer.page, projectId);
    const snapA = new Y.Doc(), snapB = new Y.Doc();
    try {
      Y.applyUpdate(snapA, Y.encodeStateAsUpdate(ownerDoc.document));
      Y.applyUpdate(snapB, Y.encodeStateAsUpdate(peerDoc.document));
      const vecA = Y.encodeStateVector(snapA), vecB = Y.encodeStateVector(snapB);
      // Peer A moves crew to Lighting; Peer B concurrently moves crew to Sound
      updateContactAssignment(snapA, { writer: 'z-light', clock: 10 }, 'ctCrew', crew, { departmentId: deptB });
      updateContactAssignment(snapB, { writer: 'a-sound', clock: 10 }, 'ctCrew', crew, { departmentId: deptC });
      Y.applyUpdate(ownerDoc.document, Y.encodeStateAsUpdate(snapA, vecA));
      Y.applyUpdate(peerDoc.document, Y.encodeStateAsUpdate(snapB, vecB));
    } finally { snapA.destroy(); snapB.destroy(); }
    await ownerDoc.flush();
    await peerDoc.flush();

    await command(page, 'Open Contacts');
    const view = workspace(page);
    await view.getByRole('button', { name: 'Casey Rig', exact: true }).click();
    await expect(view).toContainText('Conflicting department');
    await expect(view).toContainText('Conflicting order');
    await page.screenshot({ path: info.outputPath('qa6r3a-bug6b-placement-conflict.png') });

    // If Contacts exposes an unguarded "Use order: ..." button for ctCrew placement, clicking it writes
    // Sound's placement while departmentId stays Lighting -> "Incomplete crew assignment"!
    const useOrder = view.getByRole('button', { name: /^Use order:/i });
    if (await useOrder.count() > 0) {
      await useOrder.first().click();
      await expect.poll(() => projectContacts(ownerDoc.document).crew.find(r => r.id === crew)?.warnings.includes('Conflicting order')).toBe(false);
    }
    const after = projectContacts(ownerDoc.document).crew.find(r => r.id === crew)!;
    expect(after.placement?.parentId).toBe(after.departmentId);
    expect(after.warnings).not.toContain('Incomplete crew assignment');
  } finally {
    ownerDoc.close();
    peerDoc?.close();
    await peer.ctx.close();
  }
});
