import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { unzipSync } from 'fflate';
import * as Y from 'yjs';
import { collectCarried, productionLimits } from '@inkwell/shared/kernel';
import { installSharedModules } from '@inkwell/shared/modules';
import {
  addScheduleScene, createSchedule, createShootDay, projectSchedule, scheduleNoteRoot,
} from '@inkwell/shared/modules/shooting-schedule';
import { parseFountain, writeJson } from '@inkwell/shared/modules/transfer';
import { shotProject } from './fixtures/shots';

installSharedModules();
test.use({ serviceWorkers: 'block' });

test('SC10 SC16: package, server archive and browser backup retain flagged schedule data', async ({ page }, info) => {
  const { projectId, docId } = await shotProject(page);
  const screenplay = parseFountain('INT. TEST ROOM - DAY\n\nThe camera follows a private action.\n\nEXT. DELETED ROAD - NIGHT\n\nWait.');
  const edited = { ...screenplay, blocks: screenplay.blocks.slice(0, 2) };
  const source = new Y.Doc();
  const replica = { writer: 'qa-sch3a', clock: 0 };
  const boardId = createSchedule(source, replica, 'Flagged backup', [docId]);
  const dayId = createShootDay(source, replica, boardId, 'Night unit', 'America/Toronto', undefined, {
    date: '2026-11-01', generalCall: { minute: 90, dayOffset: 0, fold: null },
  });
  const board = projectSchedule(source, new Map([[docId, { name: 'Coverage', script: screenplay }]])).boards[0];
  const strip = addScheduleScene(source, replica, board, board.available[1], dayId, null);
  const orphanNote = 'QA recovery note for the deleted road';
  const dayNote = 'night work '.repeat(Math.ceil(productionLimits.localNote / 11)) + 'END OF MERGED NOTE';
  source.getText(scheduleNoteRoot(dayId)).insert(0, dayNote);
  source.getText(scheduleNoteRoot(strip)).insert(0, orphanNote);
  const payload = writeJson(collectCarried({ project: source, docId, script: edited }));
  source.destroy();

  const imported = await page.request.post(`/api/docs/${docId}/import?mode=restore`, { multipart: {
    file: { name: 'flagged.json', mimeType: 'application/json', buffer: Buffer.from(payload) },
  } });
  expect(imported.ok(), await imported.text()).toBe(true);

  const backupRequest = await page.request.post('/api/admin/backups', { data: {} });
  await expect(backupRequest).toBeOK();
  const download = await page.request.get('/api/admin/backups/' + encodeURIComponent((await backupRequest.json()).file));
  await expect(download).toBeOK();
  const files = unzipSync(await download.body());
  const archive = Object.keys(files).find(path => path.endsWith(projectId + '/shooting-schedule.json'));
  expect(archive).toBeTruthy();
  expect(JSON.parse(Buffer.from(files[archive!]).toString()).notes).toEqual(expect.arrayContaining([
    [dayId, dayNote], [strip, orphanNote],
  ]));

  const packed = await page.request.get(`/api/docs/${docId}/export/production-package`);
  await expect(packed).toBeOK();
  const { project } = await (await page.request.post('/api/projects', { data: { name: 'Schedule package round trip' } })).json();
  const restored = await page.request.post(`/api/projects/${project.id}/import`, { multipart: {
    file: { name: 'flagged.inkwell-production.zip', mimeType: 'application/zip', buffer: await packed.body() },
  } });
  expect(restored.ok(), await restored.text()).toBe(true);
  const { id: packedDoc, name: scriptName } = (await restored.json()).document;

  await page.goto(`/p/${project.id}/d/${packedDoc}`);
  const command = async (name: string) => {
    await page.keyboard.press('Control+p');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await palette.getByRole('combobox').fill(name);
    await expect(palette.getByRole('option').filter({ hasText: name }).first()).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(palette).toHaveCount(0);
  };
  await expect(page.locator('.pm-script[contenteditable="true"]:visible')).toContainText('private action');
  await command('Open Shooting Schedule');
  const view = page.locator('.schedule-view:visible');
  const check = async () => {
    await expect(view).toContainText('Choose the earlier or later occurrence of this local time.');
    await expect(view).toContainText('Schedule text is over the limit.');
    await expect(view.locator('.schedule-list > li').filter({ hasText: 'DELETED ROAD' })).toContainText('orphan');
    const exported = await page.request.get(`/api/docs/${packedDoc}/export/json`);
    await expect(exported).toBeOK();
    const body = await exported.text();
    expect(body).toContain(dayNote);
    expect(body).toContain(orphanNote);
  };
  await check();
  await page.screenshot({ path: info.outputPath('package-recovery.png') });

  const scriptTab = page.getByRole('tab', { name: scriptName, exact: true }).last();
  await scriptTab.click();
  await expect(page.locator('.pm-script:visible')).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('beforeunload')));
  let backupLabel: string | undefined;
  await expect.poll(async () => {
    backupLabel = await page.evaluate(({ packedDoc, orphanNote }) => new Promise<string | undefined>(resolve => {
      const request = indexedDB.open('inkwell-local-backups', 1);
      request.onupgradeneeded = () => request.transaction?.abort();
      request.onerror = () => resolve(undefined);
      request.onsuccess = () => {
        const db = request.result;
        const query = db.transaction('backups').objectStore('backups').getAll();
        query.onsuccess = () => {
          const snapshot = query.result.find(item => item.docId === packedDoc && !item.incomplete && JSON.stringify(item.script).includes(orphanNote));
          resolve(snapshot && `${new Date(snapshot.savedAt).toLocaleString()} · ${snapshot.words} words`);
          db.close();
        };
        query.onerror = () => { db.close(); resolve(undefined); };
      };
    }), { packedDoc, orphanNote });
    return backupLabel;
  }).toBeTruthy();

  await page.getByRole('tab', { name: /^(Shooting Schedule|Flagged backup)$/ }).last().click();
  await view.locator('.schedule-list > li').filter({ hasText: 'DELETED ROAD' })
    .getByRole('button', { name: /DELETED ROAD/ }).first().click();
  const laterNote = 'Later recovery note';
  await view.getByLabel('Strip notes', { exact: true }).fill(laterNote);
  await expect.poll(async () => (await page.request.get(`/api/docs/${packedDoc}/export/json`)).text()).toContain(laterNote);
  await scriptTab.click();
  await command('Open local backups');
  await page.locator('.timeline-item').filter({ hasText: backupLabel! }).getByRole('button', { name: scriptName }).click();
  const file = page.waitForEvent('download');
  await page.getByRole('button', { name: 'JSON', exact: true }).click();
  const backup = readFileSync(await (await file).path(), 'utf8');
  expect(backup).toContain(dayNote);
  expect(backup).toContain(orphanNote);
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(page.getByText('Restored from local backup.')).toBeVisible({ timeout: 15000 });
  await command('Open Shooting Schedule');
  await check();
});
