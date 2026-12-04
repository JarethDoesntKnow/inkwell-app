import { expect, test, type Page } from '@playwright/test';
import { unzipSync } from 'fflate';
import { HocuspocusProvider } from '@hocuspocus/provider';
import * as Y from 'yjs';
import WebSocket from 'ws';
import {
  editCallSheet, projectCallSheets, restoreCallSheetArchive, type PortableCallSheets,
} from '@inkwell/shared/modules/call-sheets';
import { shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const draft = (page: Page) => page.getByRole('region', { name: /^Call sheet draft/ }).last();
const path = (id: string) => '/api/projects/' + id + '/callsheets';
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
  await expect(draft(page)).toContainText('Day source current');
}
function project(data: PortableCallSheets) {
  const doc = new Y.Doc();
  try {
    restoreCallSheetArchive(doc, { version: data.version, rows: data.rows, texts: data.texts });
    return projectCallSheets(doc).sheets;
  } finally { doc.destroy(); }
}
async function archive(page: Page, id: string) {
  const response = await page.request.get(path(id) + '/archive');
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}

test('current scene source and linked recipient survive duplication and each scoped restore', async ({ page }, info) => {
  test.setTimeout(180_000);
  const { projectId, docId } = await shotProject(page, 'INT. QA STAGE - DAY\n\nA camera follows the private action.\n\nMAYA\nReady.');
  const schedule = page.locator('.schedule-view:visible').last();
  const button = (name: string) => schedule.getByRole('button', { name, exact: true });
  await command(page, 'Open Shooting Schedule');
  await button('New schedule').click();
  const form = dialog(page, 'New schedule');
  await form.getByLabel('Schedule name').fill('QA production');
  await form.getByRole('checkbox', { name: 'Coverage', exact: true }).last().check();
  await form.getByRole('button', { name: 'Create schedule' }).click();
  await button('Add shoot day').click();
  const day = dialog(page, 'Add shoot day');
  await day.getByLabel('Day label').fill('Stage');
  await day.getByLabel('Shoot date').fill('2026-11-01');
  await day.getByLabel('General call').fill('00:00');
  await day.getByLabel('IANA timezone').fill('America/Toronto');
  await day.getByRole('button', { name: 'Save', exact: true }).click();
  if (await button('Unscheduled').isVisible()) await button('Unscheduled').click();
  await schedule.locator('.schedule-list > li').filter({ hasText: 'QA STAGE' }).getByRole('button', { name: /Schedule scene/ }).click();
  const assign = dialog(page, 'Schedule scene');
  await assign.getByLabel('Destination').selectOption({ label: 'Stage · 2026-11-01' });
  await assign.getByRole('button', { name: 'Save', exact: true }).click();
  await button('Stage').click();
  await button('Create call sheet').click();
  await expect(draft(page)).toContainText('Day source current');

  const token = (await page.context().cookies()).find(cookie => cookie.name === 'inkwell_session')!.value;
  const doc = new Y.Doc();
  const provider = new HocuspocusProvider({
    url: 'ws://localhost:' + process.env.E2E_PORT + '/collab', name: 'project:' + projectId,
    token: token + ':0', document: doc, WebSocketPolyfill: WebSocket,
  });
  const contact = { contactId: 'qa5r2a-contact', contactSnapshotHash: 'qa5r2a-snapshot', displayName: 'Maya actor' };
  try {
    await expect.poll(() => provider.isSynced && !!projectCallSheets(doc).sheets[0]?.recipients[0]).toBe(true);
    const recipient = projectCallSheets(doc).sheets[0].recipients[0];
    editCallSheet(doc, { writer: 'qa5r2a-link', clock: 0 }, Object.entries(contact).map(([key, value]) => [
      'csRecipients', recipient.id, key, value,
    ]));
    await expect.poll(async () => project(await archive(page, projectId))[0]?.recipients[0]).toMatchObject(contact);
  } finally { provider.destroy(); doc.destroy(); }

  await draft(page).getByRole('button', { name: 'Publish…' }).click();
  const publish = dialog(page, 'Publish call sheet');
  await publish.getByLabel('Acknowledge remaining warnings').check();
  await publish.getByRole('button', { name: 'Publish release' }).click();
  await expect(page.getByRole('region', { name: /^Call sheet release/ })).toContainText('Release 1');
  const saved = await archive(page, projectId);
  const [original] = project(saved);
  expect(saved.releases).toHaveLength(1);
  expect(original.source.scenes).toHaveLength(1);
  expect(original.recipients[0]).toMatchObject(contact);
  const duplicate = await page.request.post('/api/projects/' + projectId + '/duplicate', { data: {} });
  expect(duplicate.ok(), await duplicate.text()).toBe(true);
  const { project: copy } = await duplicate.json();
  const copiedArchive = await archive(page, copy.id);
  const [copied] = project(copiedArchive);
  const copiedDoc = copied.source.scenes[0].docId;
  expect(copiedDoc).not.toBe(docId);
  expect(copy.documents).toEqual(expect.arrayContaining([expect.objectContaining({ id: copiedDoc, kind: 'script' })]));
  expect(copied.source.scenes[0].stripId).not.toBe(original.source.scenes[0].stripId);
  // builder: Project copies remap references above while retaining the day content fingerprint.
  expect(copied.source.sourceHash).toBe(original.source.sourceHash);
  // builder: With Contacts installed, project copies remap contact IDs through the shared 'contacts' ID map, so the copied
  // recipient points at the copied person. The link must change consistently, keep its snapshot, and match the copied release below.
  expect(copied.recipients[0]).toMatchObject({ ...contact, contactId: expect.any(String), placement: { parentId: copied.id } });
  expect(copied.recipients[0].contactId).not.toBe(contact.contactId);
  expect(copied.recipients[0].id).not.toBe(original.recipients[0].id);
  expect(copiedArchive.releases).toMatchObject([{ copied: 1, sheetId: copied.id, sourceHash: copied.source.sourceHash }]);
  const copiedRelease = JSON.parse(copiedArchive.releases[0].payloadJson);
  expect(copiedRelease.source).toEqual(copied.source);
  expect(copiedRelease.recipients).toEqual(copied.recipients);

  const originalUrl = '/p/' + projectId + '/d/' + docId;
  await page.goto('/p/' + copy.id + '/d/' + copiedDoc);
  await expect(page.locator('.pm-script:visible')).toContainText('private action');
  await openDraft(page);
  await page.screenshot({ path: info.outputPath('qa5r2a-copied-current.png') });

  const backup = await page.request.post('/api/admin/backups', { data: {} });
  expect(backup.ok(), await backup.text()).toBe(true);
  const bundle = await page.request.get('/api/admin/backups/' + encodeURIComponent((await backup.json()).file));
  await expect(bundle).toBeOK();
  const files = unzipSync(await bundle.body());
  const entry = Object.keys(files).find(name => name.endsWith('-' + projectId + '/call-sheets.json'));
  expect(entry).toBeDefined();
  const savedFromZip = JSON.parse(Buffer.from(files[entry!]).toString());
  expect(project(savedFromZip)).toEqual([original]);
  expect(savedFromZip.releases).toEqual(saved.releases);
  await expect(await page.request.post(path(projectId) + '/archive', { data: savedFromZip })).toBeOK();
  expect(project(await archive(page, projectId))).toEqual([original]);

  const packageResponse = await page.request.get('/api/docs/' + docId + '/export/production-package');
  await expect(packageResponse).toBeOK();
  const packageFile = { name: 'source.inkwell-production.zip', mimeType: 'application/zip', buffer: await packageResponse.body() };
  const importedProject = await page.request.post('/api/projects', { data: { name: 'QA package destination' } });
  await expect(importedProject).toBeOK();
  const { project: destination } = await importedProject.json();
  const imported = await page.request.post('/api/projects/' + destination.id + '/import', { multipart: { file: packageFile } });
  expect(imported.ok(), await imported.text()).toBe(true);
  expect(project(await archive(page, destination.id))).toEqual([]);
  const json = await page.request.get('/api/docs/' + docId + '/export/json');
  await expect(json).toBeOK();
  const scriptFile = { name: 'source.json', mimeType: 'application/json', buffer: await json.body() };
  expect(scriptFile.buffer.toString()).not.toContain(contact.contactId);
  const remapped = await page.request.post('/api/projects/' + projectId + '/import', { multipart: { file: scriptFile } });
  expect(remapped.ok(), await remapped.text()).toBe(true);
  expect((await remapped.json()).document.id).not.toBe(docId);
  expect(project(await archive(page, projectId))).toEqual([original]);
  for (const mode of ['merge', 'restore']) {
    const response = await page.request.post('/api/docs/' + docId + '/import?mode=' + mode, { multipart: { file: scriptFile } });
    expect(response.ok(), await response.text()).toBe(true);
    expect(project(await archive(page, projectId))).toEqual([original]);
  }

  await page.goto(originalUrl);
  await expect(page.locator('.pm-script[contenteditable="true"]:visible')).toContainText('private action');
  await expect(page.getByText('Saved & synced')).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('beforeunload')));
  let backupLabel: string | undefined;
  await expect.poll(async () => {
    backupLabel = await page.evaluate(id => new Promise<string | undefined>((resolve, reject) => {
      const request = indexedDB.open('inkwell-local-backups', 1);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const store = request.result.transaction('backups').objectStore('backups').getAll();
        store.onsuccess = () => {
          const snapshot = store.result.find(item => item.docId === id && !item.incomplete &&
            JSON.stringify(item.script).includes('QA production'));
          resolve(snapshot && `${new Date(snapshot.savedAt).toLocaleString()} · ${snapshot.words} words`);
          request.result.close();
        };
        store.onerror = () => reject(store.error);
      };
    }), docId);
    return backupLabel;
  }).toBeTruthy();
  await command(page, 'Open local backups');
  await page.locator('.timeline-item').filter({ hasText: backupLabel! }).getByRole('button', { name: /^Coverage/ }).first().click();
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(page.getByText('Restored from local backup.')).toBeVisible({ timeout: 15_000 });
  expect(project(await archive(page, projectId))).toEqual([original]);
  await openDraft(page);
  await expect(draft(page)).toContainText(contact.displayName);
  await page.screenshot({ path: info.outputPath('qa5r2a-browser-restored.png') });
});
