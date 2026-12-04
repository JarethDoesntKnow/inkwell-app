import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { createShot, shotProject } from './fixtures/shots';

const panel = (page: Page) => page.locator('[role="tabpanel"]:visible');
const frame = (page: Page) => panel(page).getByRole('region', { name: 'Frame inspector' });
const shot = (page: Page) => panel(page).getByRole('region', { name: 'Shot inspector' });
const recovery = (page: Page) => panel(page).getByRole('region', { name: 'Recovery' });

async function openBoard(page: Page, projectId: string, docId: string) {
  await page.goto(`/p/${projectId}/d/${docId}`);
  await page.getByRole('button', { name: 'Storyboard', exact: true }).click();
}

test('browser backup preserves text-only Recovery and its frame can be inspected', async ({ page, browser }, info) => {
  test.setTimeout(90_000);
  const { projectId, docId } = await shotProject(page);
  const empty = await page.request.get(`/api/docs/${docId}/export/json`);
  expect(empty.ok()).toBe(true);
  await createShot(page, 'Retained shot');

  const peerContext = await browser.newContext({ storageState: await page.context().storageState() });
  try {
    const peer = await peerContext.newPage();
    await panel(page).getByRole('button', { name: 'Open script' }).click();
    await createShot(page, 'Peer notes owner', 'A car leaves.');
    await peer.goto(`/p/${projectId}/d/${docId}`);
    await peer.getByRole('button', { name: 'Shot list', exact: true }).click();
    await panel(peer).getByRole('button', { name: /Peer notes owner/ }).click();
    await shot(peer).getByRole('textbox', { name: 'Notes', exact: true }).fill('Notes from another editor');
    await expect(shot(page).getByRole('textbox', { name: 'Notes', exact: true })).toHaveValue('Notes from another editor');
    await panel(page).getByRole('heading', { name: 'Shot list', exact: true }).click();
    await page.keyboard.press('Control+z');
    await expect(panel(peer).getByRole('heading', { name: 'Removed from script' })).toBeVisible();
    await panel(peer).getByRole('button', { name: 'Shot Untitled' }).click();
    await expect(shot(peer).getByRole('textbox', { name: 'Notes', exact: true })).toHaveValue('Notes from another editor');

    await openBoard(peer, projectId, docId);
    await openBoard(page, projectId, docId);
    await panel(page).getByRole('button', { name: 'Add blank frame' }).click();
    await panel(peer).locator('article.sb-group').getByRole('button', { name: 'Inspect' }).click();
    await frame(peer).getByLabel('Caption', { exact: true }).fill('Caption from another editor');
    await frame(peer).getByLabel('Image description (alt text)').fill('Description from another editor');
    await expect(panel(page).locator('.sb-card-caption')).toHaveText(['Caption from another editor']);
    await panel(page).getByRole('heading', { name: 'Coverage storyboard', level: 1 }).click();
    await page.keyboard.press('Control+z');
    await expect(recovery(peer)).toContainText('Caption from another editor');
    await expect(peer.getByText('Saved & synced')).toBeVisible();

    await peer.evaluate(() => window.dispatchEvent(new Event('beforeunload')));
    await expect.poll(() => peer.evaluate(async id => {
      return new Promise<boolean>(resolve => {
        const open = indexedDB.open('inkwell-local-backups', 1);
        open.onerror = () => resolve(false);
        open.onsuccess = () => {
          const database = open.result;
          if (!database.objectStoreNames.contains('backups')) {
            database.close();
            resolve(false);
            return;
          }
          const query = database.transaction('backups').objectStore('backups').getAll();
          query.onerror = () => { database.close(); resolve(false); };
          query.onsuccess = () => {
            database.close();
            resolve(query.result.some(backup => backup.docId === id && !backup.incomplete &&
              JSON.stringify(backup.script).includes('Caption from another editor') &&
              JSON.stringify(backup.script).includes('Notes from another editor')));
          };
        };
      });
    }, docId), { timeout: 25_000 }).toBe(true);

    const clear = await page.request.post(`/api/docs/${docId}/import?mode=restore`, {
      multipart: { file: { name: 'older.json', mimeType: 'application/json', buffer: await empty.body() } },
    });
    expect(clear.ok(), await clear.text()).toBe(true);
    const clearedFile = await page.request.get(`/api/docs/${docId}/export/json`);
    expect(clearedFile.ok()).toBe(true);
    expect(await clearedFile.text()).not.toMatch(/Caption from another editor|Notes from another editor|Retained shot/);

    await peer.getByRole('button', { name: 'Local backups on this device' }).click();
    const backups = peer.locator('.timeline-item');
    await expect(backups.first()).toBeVisible();
    let found = false;
    for (const backup of await backups.all()) {
      await backup.getByRole('button').first().click();
      const download = peer.waitForEvent('download');
      await panel(peer).getByRole('button', { name: 'JSON', exact: true }).click();
      const path = await (await download).path();
      const contents = await readFile(path, 'utf8');
      if (contents.includes('Caption from another editor') && contents.includes('Notes from another editor')) {
        found = true;
        break;
      }
    }
    expect(found).toBe(true);
    await peer.getByRole('button', { name: 'Restore', exact: true }).click();
    await peer.getByRole('dialog').getByRole('button', { name: 'Restore', exact: true }).click();
    await expect(peer.getByText('Restored from local backup.')).toBeVisible();
    const restoredFile = await peer.request.get(`/api/docs/${docId}/export/json`);
    expect(restoredFile.ok()).toBe(true);
    expect(await restoredFile.text()).toContain('Description from another editor');
    await peer.getByRole('tab', { name: 'Storyboard: Coverage' }).click();
    await expect(recovery(peer)).toContainText('Caption from another editor');
    await peer.screenshot({ path: info.outputPath('qa-sb3a-restored-frame.png'), fullPage: true });

    await panel(peer).getByRole('button', { name: 'Open shot list' }).click();
    await panel(peer).getByRole('button', { name: 'Shot Untitled' }).click();
    await expect(shot(peer).getByRole('textbox', { name: 'Notes', exact: true })).toHaveValue('Notes from another editor');
    await peer.screenshot({ path: info.outputPath('qa-sb3a-restored-shot.png'), fullPage: true });

    await peer.getByRole('tab', { name: 'Storyboard: Coverage' }).click();
    await recovery(peer).getByRole('button', { name: 'Inspect' }).click();
    try {
      await expect(frame(peer).getByLabel('Image description (alt text)')).toHaveValue('Description from another editor');
    } finally {
      await peer.screenshot({ path: info.outputPath('qa-sb3a-recovery-inspect.png'), fullPage: true });
    }
  } finally {
    await peerContext.close();
  }
});

test('PDF summary counts the pending frame shown in Recovery and in preflight', async ({ page }, info) => {
  await shotProject(page);
  await createShot(page, 'Queued art');
  await shot(page).getByRole('button', { name: 'Storyboard', exact: true }).click();
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/production-media', async route => {
    if (route.request().method() === 'POST') {
      await held;
      await route.abort();
      return;
    }
    await route.continue();
  });
  try {
    const buffer = await sharp({ create: { width: 48, height: 27, channels: 3, background: 'navy' } }).png().toBuffer();
    await panel(page).getByLabel('Add image frame to 1-1').setInputFiles({ name: 'pending.png', mimeType: 'image/png', buffer });
    await frame(page).getByLabel('Caption', { exact: true }).fill('Art in flight');
    await frame(page).getByRole('button', { name: 'Delete frame' }).click();
    await expect(recovery(page)).toContainText('Art in flight');
    await expect(recovery(page)).toContainText(/Uploading|Pending upload/);
    await panel(page).getByRole('button', { name: 'Export PDF' }).click();
    const dialog = page.getByRole('dialog', { name: 'Export storyboard PDF' });
    await dialog.getByLabel('Include recovery items (1)').check();
    await expect(dialog.getByRole('status')).toContainText('Plus 1 recovery frame. 1 pending upload.');
    await page.screenshot({ path: info.outputPath('qa-sb3a-pending-preflight.png'), fullPage: true });
    const download = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Download PDF' }).click();
    const pdf = info.outputPath('qa-sb3a-pending-recovery.pdf');
    await (await download).saveAs(pdf);
    const text = execFileSync('pdftotext', ['-raw', pdf, '-'], { encoding: 'utf8' });
    expect(text).toContain('1 shot / 0 frames / 0 blank / 1 empty shot');
    expect(text).toContain('Art in flight');
    expect(text).toMatch(/Uploading|Pending upload/i);
    expect(text.split('\n').find(line => line.includes('1 recovery'))).toContain('1 pending');
  } finally {
    release();
  }
});
