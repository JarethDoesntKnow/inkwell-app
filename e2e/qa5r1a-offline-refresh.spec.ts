import { expect, test, type Page } from '@playwright/test';
import { projectCallSheets, restoreCallSheetArchive } from '@inkwell/shared/modules/call-sheets';
import * as Y from 'yjs';
import { shotProject } from './fixtures/shots';
import { newUserContext } from './helpers';

test.use({ serviceWorkers: 'block', actionTimeout: 10_000 });
const draft = (page: Page) => page.getByRole('region', { name: /^Call sheet draft/ }).last();
const schedule = (page: Page) => page.locator('.schedule-view:visible').last();
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const button = (page: Page, name: string) => schedule(page).getByRole('button', { name, exact: true });

async function command(page: Page, name: string) {
  await page.getByRole('button', { name: 'Command palette (Ctrl/Cmd+P)', exact: true }).click();
  const palette = dialog(page, 'Command palette');
  await palette.getByRole('combobox').fill(name);
  await palette.getByRole('option').filter({ hasText: name }).first().click();
  await expect(palette).toHaveCount(0);
}

async function openDraft(page: Page) {
  await command(page, 'Open Call Sheets');
  await page.locator('.cs-shell:visible').last().getByRole('button', { name: 'Stage', exact: true }).click();
  await expect(draft(page)).toBeVisible();
}

async function holdSocket(page: Page, projectId: string, hold: boolean) {
  await page.evaluate(({ projectId, hold }) => {
    type Socket = { connect(): Promise<void>; disconnect(): void; beforeHold?: () => Promise<void> };
    const runtime = globalThis as unknown as { __inkConns: Map<string, { provider: { configuration: { websocketProvider: Socket } } }> };
    const socket = runtime.__inkConns.get('project:' + projectId)!.provider.configuration.websocketProvider;
    if (hold) {
      socket.beforeHold = socket.connect;
      socket.connect = async () => {};
      socket.disconnect();
    } else if (socket.beforeHold) {
      socket.connect = socket.beforeHold;
      delete socket.beforeHold;
      void socket.connect();
    }
  }, { projectId, hold });
}

async function archive(page: Page, projectId: string) {
  const response = await page.request.get('/api/projects/' + projectId + '/callsheets/archive');
  await expect(response).toBeOK();
  const data = await response.json();
  const doc = new Y.Doc();
  try {
    restoreCallSheetArchive(doc, { version: data.version, rows: data.rows, texts: data.texts });
    return { data, sheet: projectCallSheets(doc).sheets[0] };
  } finally { doc.destroy(); }
}

test('offline recipient edits survive a peer moving the scene, refreshing and duplicating the project', async ({ page, browser }, info) => {
  test.setTimeout(100_000);
  const { projectId, docId } = await shotProject(page, 'INT. TEST ROOM - DAY\n\nCamera follows a private action.\n\nMIA\nHello.');
  await command(page, 'Open Shooting Schedule');
  await button(page, 'New schedule').click();
  const form = dialog(page, 'New schedule');
  await form.getByLabel('Schedule name').fill('QA production');
  await form.getByRole('checkbox', { name: 'Coverage', exact: true }).last().check();
  await form.getByRole('button', { name: 'Create schedule' }).click();
  await button(page, 'Add shoot day').click();
  const addDay = dialog(page, 'Add shoot day');
  await addDay.getByLabel('Day label').fill('Stage');
  await addDay.getByLabel('Shoot date').fill('2026-11-01');
  await addDay.getByLabel('IANA timezone').fill('America/Toronto');
  await addDay.getByLabel('General call').fill('00:00');
  await addDay.getByRole('button', { name: 'Save', exact: true }).click();
  if (await button(page, 'Unscheduled').isVisible()) await button(page, 'Unscheduled').click();
  const room = schedule(page).locator('.schedule-list > li').filter({ hasText: 'TEST ROOM' });
  await room.getByRole('button', { name: /Schedule scene/ }).click();
  const assign = dialog(page, 'Schedule scene');
  await assign.getByLabel('Destination').selectOption({ label: 'Stage · 2026-11-01' });
  await assign.getByRole('button', { name: 'Save', exact: true }).click();
  await button(page, 'Stage').click();
  await button(page, 'Create call sheet').click();
  await draft(page).getByRole('button', { name: 'Add crew recipient' }).click();
  await draft(page).getByLabel('Recipient name', { exact: true }).fill('QA camera');
  await draft(page).getByLabel('Recipient name', { exact: true }).press('Tab');
  await draft(page).getByRole('button', { name: 'Back to recipients' }).click();
  await expect.poll(async () => (await archive(page, projectId)).sheet?.recipients.find(row => row.displayName === 'QA camera')?.id).toBeTruthy();
  const first = (await archive(page, projectId)).sheet;
  const rowId = first.recipients.find(row => row.displayName === 'QA camera')!.id;
  expect(first.source.scenes).toHaveLength(1);

  const email = 'qa5r1a-' + crypto.randomUUID() + '@example.test';
  const peer = await newUserContext(browser, 'QA peer', email);
  try {
    await expect(await page.request.post('/api/projects/' + projectId + '/members', { data: { email, role: 'editor' } })).toBeOK();
    await peer.page.goto('/p/' + projectId + '/d/' + docId);
    await openDraft(peer.page);
    await holdSocket(page, projectId, true);
    await expect(draft(page)).toContainText('Offline');
    await draft(page).getByRole('button', { name: 'QA camera', exact: true }).click();
    await draft(page).getByLabel('Recipient instructions', { exact: true }).fill('Meet at the south gate');
    await draft(page).getByLabel('Call', { exact: true }).fill('00:10');
    await draft(page).getByRole('button', { name: 'Save Call', exact: true }).click();
    await page.screenshot({ path: info.outputPath('qa5r1a-offline-recipient.png') });

    await command(peer.page, 'Open Shooting Schedule');
    await schedule(peer.page).locator('.schedule-day').filter({ hasText: 'TEST ROOM' })
      .getByRole('button', { name: 'Return to unscheduled', exact: true }).click();
    await openDraft(peer.page);
    await expect(draft(peer.page)).toContainText('Stale day source');
    await draft(peer.page).getByRole('button', { name: 'Refresh from day…' }).click();
    const refresh = dialog(peer.page, 'Refresh from day');
    await expect(refresh).toContainText('Draft · 1 · INT. TEST ROOM - DAY');
    await expect(refresh).toContainText('Day · No active scenes');
    await peer.page.screenshot({ path: info.outputPath('qa5r1a-refresh-before-after.png') });
    await refresh.getByRole('button', { name: 'Apply selected changes' }).click();
    await expect(draft(peer.page)).toContainText('Day source current');

    await holdSocket(page, projectId, false);
    await expect(draft(page)).toContainText('Day source current');
    await expect.poll(async () => {
      const { sheet } = await archive(page, projectId);
      return { scenes: sheet.source.scenes, row: sheet.recipients.find(row => row.id === rowId) };
    }).toMatchObject({ scenes: [], row: { id: rowId, call: { minute: 10 }, instructions: 'Meet at the south gate' } });

    await draft(page).getByRole('button', { name: 'Back to recipients' }).click();
    await draft(page).getByRole('button', { name: 'Publish…' }).click();
    const publish = dialog(page, 'Publish call sheet');
    await publish.getByLabel('Acknowledge remaining warnings').check();
    const published = page.waitForResponse(response => response.url().endsWith('/publish') && response.request().method() === 'POST');
    await publish.getByRole('button', { name: 'Publish release' }).click();
    const publishedResponse = await published;
    expect(publishedResponse.ok(), await publishedResponse.text()).toBe(true);
    const { release } = await publishedResponse.json();
    const retry = await page.request.post(publishedResponse.url(), { data: publishedResponse.request().postDataJSON() });
    await expect(retry).toBeOK();
    expect(await retry.json()).toEqual({ release });
    const snapshotUrl = '/api/projects/' + projectId + '/callsheets/releases/' + release.id + '/snapshot';
    const snapshot = await (await page.request.get(snapshotUrl)).json();
    expect(snapshot.sheet.recipients.find((row: { id: string }) => row.id === rowId))
      .toMatchObject({ call: { minute: 10 }, instructions: 'Meet at the south gate' });
    await page.getByRole('button', { name: 'Open draft', exact: true }).click();
    await draft(page).getByRole('button', { name: 'QA camera', exact: true }).click();
    const instructions = draft(page).getByLabel('Recipient instructions', { exact: true });
    await instructions.fill('Use the east gate');
    await expect.poll(async () => (await archive(page, projectId)).sheet.recipients.find(row => row.id === rowId)?.instructions)
      .toBe('Use the east gate');
    await instructions.press('Control+z');
    await expect.poll(async () => (await archive(page, projectId)).sheet.recipients.find(row => row.id === rowId)?.instructions)
      .toBe('Meet at the south gate');
    expect(await (await page.request.get(snapshotUrl)).json()).toEqual(snapshot);

    const scriptExport = await page.request.get('/api/docs/' + docId + '/export/json');
    await expect(scriptExport).toBeOK();
    expect(await scriptExport.text()).not.toMatch(/csRecipients|QA camera|Meet at the south gate/);

    const saved = await archive(page, projectId);
    await expect(await page.request.post('/api/projects/' + projectId + '/callsheets/archive', { data: saved.data })).toBeOK();
    expect((await archive(page, projectId)).sheet).toEqual(saved.sheet);
    const duplication = await page.request.post('/api/projects/' + projectId + '/duplicate', { data: {} });
    await expect(duplication).toBeOK();
    const { project: copy } = await duplication.json();
    const copied = await archive(page, copy.id);
    expect(copied.data.releases).toMatchObject([{ revision: 1, copied: 1 }]);
    const duplicated = copied.sheet;
    expect(duplicated.recipients.map(({ id, placement, ...row }) => row))
      .toEqual(saved.sheet.recipients.map(({ id, placement, ...row }) => row));
    expect(duplicated.recipients.every(row => !saved.sheet.recipients.some(original => original.id === row.id))).toBe(true);
  } finally {
    await holdSocket(page, projectId, false);
    await peer.ctx.close();
  }
});
