import { expect, test, type Locator, type Page } from '@playwright/test';
import { HocuspocusProvider } from '@hocuspocus/provider';
import WebSocket from 'ws';
import * as Y from 'yjs';
import type { Replica } from '@inkwell/shared/kernel';
import { addContactRecord } from '@inkwell/shared/modules/contacts';
import { addSheetRow, createCallSheet, daySource, draftDigest, projectCallSheets } from '@inkwell/shared/modules/call-sheets';
import { createSchedule, createShootDay, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';
import { newUserContext } from './helpers';
import { createShot, shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block', actionTimeout: 12_000 });

const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const contactsView = (page: Page) => page.locator('.contacts-shell:visible').last();
const scheduleView = (page: Page) => page.locator('.schedule-view:visible').last();
const csDraft = (page: Page) => page.getByRole('region', { name: /^Call sheet draft/ }).last();
const csRelease = (page: Page) => page.getByRole('region', { name: /^Call sheet release/ }).last();

async function command(page: Page, name: string) {
  await page.getByRole('button', { name: 'Command palette (Ctrl/Cmd+P)', exact: true }).click();
  const palette = dialog(page, 'Command palette');
  await palette.getByRole('combobox').fill(name);
  await palette.getByRole('option').filter({ hasText: name }).first().click();
  await expect(palette).toHaveCount(0);
}

async function openCallSheetDraft(page: Page, title: string) {
  await command(page, 'Open Call Sheets');
  await page.locator('.cs-shell:visible').last().getByRole('button', { name: title, exact: true }).click();
  await expect(csDraft(page)).toBeVisible();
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
    close() {
      provider.destroy();
      document.destroy();
    },
  };
}

/**
 * Exercise ALL four activation vectors on an aria-disabled="true" control:
 * real click (bypassing Playwright's enabled check since browsers DO click aria-disabled elements),
 * Enter, Space, and (when inside a <form>) pressing Enter in a form input + form.requestSubmit().
 */
async function attemptAllActivations(control: Locator, formInput?: Locator) {
  await expect(control).toHaveAttribute('aria-disabled', 'true');
  await control.click({ force: true });
  await control.focus();
  await control.press('Enter');
  await control.press('Space');
  if (formInput) {
    await formInput.focus();
    await formInput.press('Enter');
  }
  const hasForm = await control.evaluate(el => {
    const form = el.closest('form');
    if (!form) return false;
    form.requestSubmit();
    return true;
  });
  return hasForm;
}

test('#3 (Call Sheets): aria-disabled controls for publishing, sharing, and public approval block click, Enter, Space, and form submit', async ({
  page,
  browser,
}) => {
  const { projectId } = await shotProject(page);
  const owner = await connect(page, projectId);
  const viewerEmail = `cs-viewer-${crypto.randomUUID()}@example.test`;
  const viewer = await newUserContext(browser, 'CS Viewer', viewerEmail);
  const rep: Replica = { writer: 'qa6r3b-aria-cs', clock: 0 };

  try {
    expect(
      await page.request.post(`/api/projects/${projectId}/members`, {
        data: { email: viewerEmail, role: 'viewer' },
      }),
    ).toBeOK();

    const schedId = createSchedule(owner.document, rep, 'Aria Schedule');
    const dayId = createShootDay(owner.document, rep, schedId, 'Stage Day', 'America/Los_Angeles', undefined, {
      date: '2026-10-20',
      generalCall: { minute: 420, dayOffset: 0, fold: null },
    });
    const day = projectSchedule(owner.document).days.find(d => d.id === dayId)!;
    const sheetId = createCallSheet(owner.document, rep, day);
    addSheetRow(owner.document, rep, sheetId, 'csPublicContacts', {
      label: 'Prod Office',
      phone: '+1-555-0199',
      email: 'prod@example.test',
      approved: false,
    });

    await openCallSheetDraft(page, 'Stage Day');

    // 1. Publishing: Publish release button is aria-disabled while warnings remain unacknowledged
    let publishCalls = 0;
    await page.route(`**/api/projects/${projectId}/callsheets/${sheetId}/publish`, async route => {
      publishCalls++;
      await route.continue();
    });
    await csDraft(page).getByRole('button', { name: 'Publish…' }).click();
    const pubDlg = dialog(page, 'Publish call sheet');
    const pubBtn = pubDlg.getByRole('button', { name: 'Publish release', exact: true });
    await attemptAllActivations(pubBtn);
    await page.waitForTimeout(300);
    expect(publishCalls).toBe(0);
    await expect(pubDlg).toBeVisible();

    // Acknowledge warnings and publish so we can test Call sheet links (sharing)
    await pubDlg.getByLabel('Acknowledge remaining warnings').check();
    await pubBtn.click();
    await expect(csRelease(page).getByText('Release 1', { exact: true })).toBeVisible();

    // 2. Sharing: Create link is aria-disabled while grants are loading AND while creation is busy
    let releaseGrantsFetch!: () => void;
    const grantsGate = new Promise<void>(resolve => {
      releaseGrantsFetch = resolve;
    });
    let grantPostCalls = 0;
    let releaseGrantPost!: () => void;
    const grantPostGate = new Promise<void>(resolve => {
      releaseGrantPost = resolve;
    });
    await page.route(`**/api/projects/${projectId}/callsheets/releases/*/grants`, async route => {
      if (route.request().method() === 'GET') {
        await grantsGate;
        await route.continue();
      } else {
        grantPostCalls++;
        await grantPostGate;
        await route.continue();
      }
    });

    await csRelease(page).getByRole('button', { name: 'Manage links…', exact: true }).click();
    const linksDlg = dialog(page, 'Call sheet links');
    const createLinkBtn = linksDlg.getByRole('button', { name: 'Create link', exact: true });
    const expiryInput = linksDlg.getByLabel('Expires after days');
    expect(await attemptAllActivations(createLinkBtn, expiryInput)).toBe(true);
    await page.waitForTimeout(300);
    expect(grantPostCalls).toBe(0);

    // Finish initial load -> click Create link once -> while busy, repeated activations must NOT send a 2nd POST
    releaseGrantsFetch();
    await expect(createLinkBtn).toHaveAttribute('aria-disabled', 'false');
    await createLinkBtn.click();
    await expect(createLinkBtn).toHaveAttribute('aria-disabled', 'true');
    await attemptAllActivations(createLinkBtn, expiryInput);
    await page.waitForTimeout(300);
    expect(grantPostCalls).toBe(1);
    releaseGrantPost();
    await expect(linksDlg.getByLabel('Share URL').first()).toHaveValue(/^https?:\/\//);
    await linksDlg.getByRole('button', { name: 'Close', exact: true }).click();

    // 3. Viewer checkbox on Call Sheet public contact card: aria-disabled="true" cannot be toggled by click, Space, or Enter
    await viewer.page.goto(`/p/${projectId}`);
    await openCallSheetDraft(viewer.page, 'Stage Day');
    const approveBox = csDraft(viewer.page).getByRole('checkbox', { name: /Approve these details for public links/ });
    await expect(approveBox).toHaveAttribute('aria-disabled', 'true');
    await expect(approveBox).not.toBeChecked();
    await approveBox.click({ force: true });
    await approveBox.focus();
    await approveBox.press('Space');
    await approveBox.press('Enter');
    await expect(approveBox).not.toBeChecked();

    const sheet = projectCallSheets(owner.document).sheets.find(s => s.id === sheetId)!;
    expect(sheet.publicContacts[0].approved).toBe(false);
    expect(typeof (await draftDigest(sheet))).toBe('string');
    expect(typeof daySource(day).sourceHash).toBe('string');
  } finally {
    owner.close();
    await viewer.ctx.close();
  }
});

test('#3 (Contacts): aria-disabled controls for permission, merge, restore button, and viewer checkboxes block click, Enter, Space, and form submit', async ({
  page,
  browser,
}) => {
  const { projectId } = await shotProject(page);
  const owner = await connect(page, projectId);
  const viewerEmail = `ct-viewer-${crypto.randomUUID()}@example.test`;
  const viewer = await newUserContext(browser, 'CT Viewer', viewerEmail);
  const rep: Replica = { writer: 'qa6r3b-aria-ct', clock: 0 };

  try {
    expect(
      await page.request.post(`/api/projects/${projectId}/members`, {
        data: { email: viewerEmail, role: 'viewer' },
      }),
    ).toBeOK();

    addContactRecord(owner.document, rep, 'ctPeople', {
      displayName: 'Aria One',
      workPhone: '+1-555-0101',
      workEmail: 'aria1@example.test',
    });
    addContactRecord(owner.document, rep, 'ctPeople', {
      displayName: 'Aria Two',
      workPhone: '+1-555-0102',
    });

    await command(page, 'Open Contacts');
    await contactsView(page).getByRole('button', { name: /Aria One/ }).click();

    // 1. Permission dialog: delay GET /callsheets/releases so Confirm permission is aria-disabled="true"
    let releaseReleases!: () => void;
    const releasesGate = new Promise<void>(resolve => {
      releaseReleases = resolve;
    });
    await page.route(`**/api/projects/${projectId}/callsheets/releases`, async route => {
      await releasesGate;
      await route.continue();
    });

    const allowPhone = contactsView(page).getByRole('checkbox', { name: 'Allow phone on approved public contact cards' });
    await allowPhone.click();
    const permDlg = dialog(page, 'Change public contact permission');
    const confirmPerm = permDlg.getByRole('button', { name: 'Confirm permission', exact: true });
    await attemptAllActivations(confirmPerm);
    await page.waitForTimeout(300);
    await expect(permDlg).toBeVisible();
    await expect(allowPhone).not.toBeChecked();
    releaseReleases();
    await permDlg.getByRole('button', { name: 'Close', exact: true }).click();

    // 2. Merge dialog: Merge people is aria-disabled="true" before choosing a duplicate
    await contactsView(page).getByRole('button', { name: 'Merge duplicate', exact: true }).click();
    const mergeDlg = dialog(page, 'Merge duplicate contacts');
    const mergeBtn = mergeDlg.getByRole('button', { name: 'Merge people', exact: true });
    await attemptAllActivations(mergeBtn);
    await expect(mergeDlg).toBeVisible();
    await mergeDlg.getByRole('button', { name: 'Close', exact: true }).click();

    // 3. Archive restore button: Restore Contacts from archive is aria-disabled="true" before choosing a file
    let restorePosts = 0;
    await page.route(`**/api/projects/${projectId}/contacts/archive`, async route => {
      if (route.request().method() === 'POST') restorePosts++;
      await route.continue();
    });
    await contactsView(page).getByRole('button', { name: 'Private archive', exact: true }).click();
    const archDlg = dialog(page, 'Private Contacts archive');
    const restoreBtn = archDlg.getByRole('button', { name: 'Restore Contacts from archive', exact: true });
    await attemptAllActivations(restoreBtn);
    await page.waitForTimeout(300);
    expect(restorePosts).toBe(0);
    await archDlg.getByRole('button', { name: 'Close', exact: true }).click();

    // 4. Viewer checkboxes: aria-disabled="true" cannot be toggled by click, Space, or Enter
    await viewer.page.goto(`/p/${projectId}`);
    await command(viewer.page, 'Open Contacts');
    const vView = contactsView(viewer.page);
    await vView.getByRole('button', { name: /Aria One/ }).click();
    const viewerPhoneBox = vView.getByRole('checkbox', { name: 'Allow phone on approved public contact cards' });
    await expect(viewerPhoneBox).toHaveAttribute('aria-disabled', 'true');
    await expect(viewerPhoneBox).not.toBeChecked();
    await viewerPhoneBox.click({ force: true });
    await viewerPhoneBox.focus();
    await viewerPhoneBox.press('Space');
    await viewerPhoneBox.press('Enter');
    await expect(viewerPhoneBox).not.toBeChecked();
  } finally {
    owner.close();
    await viewer.ctx.close();
  }
});

test('BUG REPRO (#3): Contacts Archive <input type="file" aria-disabled={busy}> can still be activated by click/Enter/Space while busy', async ({
  page,
}) => {
  const { projectId } = await shotProject(page);
  const owner = await connect(page, projectId);
  const rep: Replica = { writer: 'qa6r3b-aria-file', clock: 0 };

  try {
    addContactRecord(owner.document, rep, 'ctPeople', { displayName: 'Busy Archive Person' });
    await expect
      .poll(async () => {
        const res = await page.request.get(`/api/projects/${projectId}/contacts/csv`);
        return res.ok() ? await res.text() : '';
      })
      .toContain('Busy Archive Person');
    const archiveJson = await (await page.request.get(`/api/projects/${projectId}/contacts/archive`)).text();

    let releaseRestore!: () => void;
    const restoreGate = new Promise<void>(resolve => {
      releaseRestore = resolve;
    });
    await page.route(`**/api/projects/${projectId}/contacts/archive`, async route => {
      if (route.request().method() === 'POST') {
        await restoreGate;
      }
      await route.continue();
    });

    await command(page, 'Open Contacts');
    await contactsView(page).getByRole('button', { name: 'Private archive', exact: true }).click();
    const archDlg = dialog(page, 'Private Contacts archive');
    const fileInput = archDlg.locator('input[type="file"]');
    await fileInput.setInputFiles({
      name: 'contacts.json',
      mimeType: 'application/json',
      buffer: Buffer.from(archiveJson),
    });
    await expect(archDlg).toContainText('Selected archive: contacts.json');

    // Start restore so busy === true -> file input gets aria-disabled="true"
    await archDlg.getByRole('button', { name: 'Restore Contacts from archive', exact: true }).click();
    await expect(fileInput).toHaveAttribute('aria-disabled', 'true');

    // Clicking an aria-disabled="true" file input must NOT open the native file chooser
    let fileChooserOpened = false;
    page.once('filechooser', () => {
      fileChooserOpened = true;
    });
    await fileInput.click({ force: true });
    await page.waitForTimeout(300);
    releaseRestore();
    expect(fileChooserOpened, 'aria-disabled="true" file input still opened native filechooser on click').toBe(false);
  } finally {
    owner.close();
  }
});

test('#3 (Schedule, Shot List, Storyboard): aria-disabled controls block click, Enter, Space, and form submit', async ({
  page,
}) => {
  const { projectId, docId } = await shotProject(page);

  // --- 1. Shooting Schedule: Schedule scene button with 0 shoot days ---
  await command(page, 'Open Shooting Schedule');
  await scheduleView(page).getByRole('button', { name: 'New schedule', exact: true }).click();
  const newSched = dialog(page, 'New schedule');
  await newSched.getByLabel('Schedule name').fill('Empty Schedule');
  await newSched.getByRole('checkbox', { name: 'Coverage', exact: true }).last().check();
  await newSched.getByRole('button', { name: 'Create schedule' }).click();
  await expect(newSched).toHaveCount(0);

  if (await scheduleView(page).getByRole('button', { name: 'Unscheduled', exact: true }).isVisible()) {
    await scheduleView(page).getByRole('button', { name: 'Unscheduled', exact: true }).click();
  }
  const schedSceneBtn = scheduleView(page)
    .locator('.schedule-list > li')
    .first()
    .getByRole('button', { name: /Schedule scene/ });
  await attemptAllActivations(schedSceneBtn);
  await expect(dialog(page, 'Schedule scene')).toHaveCount(0);

  // --- 2. Shot List: Relink shot modal opened via cross-scene reorder (0 lines chosen -> Relink is aria-disabled="true") ---
  await page.goto(`/p/${projectId}/d/${docId}`);
  await expect(page.locator('.pm-script[contenteditable="true"]:not([inert]):visible')).toBeVisible();
  await page.getByRole('button', { name: 'Split right', exact: true }).click();
  await page.locator('.pm-script:visible .el').filter({ hasText: 'private action' }).last().click();
  await page.getByRole('button', { name: 'Create shot from selection', exact: true }).last().click();
  let createShotDlg = dialog(page, 'Create shot from selection');
  await createShotDlg.getByLabel('Title').fill('Aria Shot 1');
  await createShotDlg.getByRole('button', { name: 'Save shot' }).click();
  await expect(page.getByRole('heading', { name: 'Shot list', exact: true })).toBeVisible();

  // Create a second shot in Scene 2 from the left script pane
  await page.locator('.pm-script:visible .el').filter({ hasText: 'car leaves' }).first().click();
  await page.getByRole('button', { name: 'Create shot from selection', exact: true }).first().click();
  createShotDlg = dialog(page, 'Create shot from selection');
  await createShotDlg.getByLabel('Title').fill('Aria Shot 2');
  await createShotDlg.getByRole('button', { name: 'Save shot' }).click();
  const shotRows = page.locator('.shot-rows:visible').last();
  await expect(shotRows.locator('tbody tr')).toHaveCount(2);

  // Drag Shot 1 (Scene 1) onto Shot 2 (Scene 2) -> opens Relink shot in choosing mode with 0 lines selected
  const row1 = shotRows.locator('tbody tr').filter({ hasText: 'Aria Shot 1' });
  const row2 = shotRows.locator('tbody tr').filter({ hasText: 'Aria Shot 2' });
  await row1.locator('.shot-drag').dragTo(row2);
  const relinkDlg = dialog(page, 'Relink shot');
  const relinkBtn = relinkDlg.getByRole('button', { name: 'Relink', exact: true });
  expect(await attemptAllActivations(relinkBtn)).toBe(true);
  await expect(relinkDlg).toBeVisible();
  await relinkDlg.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(relinkDlg).toHaveCount(0);

  // --- 3. Storyboard: Previous/Next frame at boundaries, and Download PDF while busy ---
  await page.getByRole('region', { name: /Shot inspector/ }).last().getByRole('button', { name: 'Storyboard', exact: true }).click();
  await expect(page.locator('.sb-view:visible').getByRole('heading', { level: 1 })).toBeVisible();
  const shotGroup = page.locator('article.sb-group').first();
  await shotGroup.getByRole('button', { name: 'Add blank frame' }).click();
  const frameInspector = page.getByRole('region', { name: 'Frame inspector' });
  await expect(frameInspector).toBeVisible();

  await frameInspector.getByRole('button', { name: 'Preview', exact: true }).click();
  const previewDlg = page.getByRole('dialog', { name: /Preview/ });
  await attemptAllActivations(previewDlg.getByRole('button', { name: 'Previous frame', exact: true }));
  await attemptAllActivations(previewDlg.getByRole('button', { name: 'Next frame', exact: true }));
  await expect(previewDlg).toContainText('Frame 1 of 1');
  await previewDlg.getByRole('button', { name: 'Close', exact: true }).last().click();

  let pdfRequests = 0;
  let releasePdf!: () => void;
  const pdfGate = new Promise<void>(resolve => {
    releasePdf = resolve;
  });
  await page.route(`**/fonts/**`, async route => {
    pdfRequests++;
    await pdfGate;
    await route.continue();
  });
  await page.locator('.sb-view:visible').getByRole('button', { name: 'Export PDF', exact: true }).click();
  const pdfDlg = dialog(page, 'Export storyboard PDF');
  const downloadBtn = pdfDlg.getByRole('button', { name: /Download PDF|Generating PDF/ });
  await downloadBtn.click();
  await expect(downloadBtn).toHaveAttribute('aria-disabled', 'true');
  expect(await attemptAllActivations(downloadBtn)).toBe(true);
  await page.waitForTimeout(300);
  expect(pdfRequests).toBeGreaterThanOrEqual(1);
  const beforeRelease = pdfRequests;
  await page.waitForTimeout(150);
  expect(pdfRequests).toBe(beforeRelease);
  releasePdf();
});
