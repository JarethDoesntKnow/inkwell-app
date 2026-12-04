import { HocuspocusProvider } from '@hocuspocus/provider';
import { expect, test, type Page } from '@playwright/test';
import { finishMoodUpload, moodUploadBasis, projectMoodBoards } from '@inkwell/shared/modules/moodboards';
import sharp from 'sharp';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { shotProject } from './fixtures/shots';

const board = (page: Page) => page.locator('.mb-workspace:visible').last();
const image = (page: Page) => board(page).locator('.mb-preview img[src^="/api/"]');
const details = (page: Page) => board(page).getByRole('button', { name: 'Details for Original' });

async function file(name: string, background: string) {
  return {
    name: name + '.png', mimeType: 'image/png',
    buffer: await sharp({ create: { width: 32, height: 20, channels: 3, background } }).png().toBuffer(),
  };
}

async function openBoard(page: Page) {
  await page.getByRole('button', { name: 'Command palette (Ctrl/Cmd+P)', exact: true }).click();
  const palette = page.getByRole('dialog', { name: 'Command palette', exact: true });
  await palette.getByRole('combobox').fill('Mood Boards');
  await palette.getByRole('option').filter({ hasText: 'Open Mood Boards' }).first().click();
  await board(page).getByRole('button', { name: 'Choices', exact: true }).click();
}

async function setup(page: Page) {
  const ids = await shotProject(page);
  await page.getByRole('button', { name: 'Command palette (Ctrl/Cmd+P)', exact: true }).click();
  const palette = page.getByRole('dialog', { name: 'Command palette', exact: true });
  await palette.getByRole('combobox').fill('New mood board');
  await palette.getByRole('option').filter({ hasText: 'New mood board' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'New mood board', exact: true });
  await dialog.getByLabel('Board name').fill('Choices');
  await dialog.getByRole('button', { name: 'Create mood board' }).click();
  await board(page).getByLabel('Choose board images').setInputFiles(await file('Original', 'red'));
  await expect(image(page)).toBeVisible({ timeout: 20_000 });
  await details(page).click();
  await board(page).getByRole('textbox', { name: /caption/ }).fill('Keep this caption');
  return ids;
}

test('a newer offline choice survives reload and can resolve against an already attached older choice', async ({ page, browser, context }, info) => {
  test.setTimeout(90_000);
  const { projectId, docId } = await setup(page);
  const peerContext = await browser.newContext({ storageState: await context.storageState() });
  try {
    const peer = await peerContext.newPage();
    await peer.goto('/p/' + projectId + '/d/' + docId);
    await openBoard(peer);
    await details(peer).click();
    await expect(board(peer).getByRole('textbox', { name: /caption/ })).toHaveValue('Keep this caption');
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 25_000 }).toBe(true);
    const original = await image(peer).getAttribute('src');
    await context.setOffline(true);
    await board(peer).getByLabel('Choose replacement image').setInputFiles(await file('Older', 'blue'));
    await expect(image(peer)).not.toHaveAttribute('src', original!, { timeout: 20_000 });
    await board(page).getByLabel('Choose replacement image').setInputFiles(await file('Newer', 'lime'));
    await expect(board(page)).toContainText('Upload pending');
    await page.reload();
    await expect(board(page)).toContainText('Upload pending');
    await page.screenshot({ path: info.outputPath('reloaded-choice.png') });
    const older = await image(peer).getAttribute('src');
    await context.setOffline(false);
    await expect(board(page).getByText('Images queued for upload')).toHaveCount(0, { timeout: 20_000 });
    await details(page).click();
    await expect(board(page).getByRole('textbox', { name: /caption/ })).toHaveValue('Keep this caption');
    await page.screenshot({ path: info.outputPath('reconnected-choice.png') });
    await expect(image(page)).not.toHaveAttribute('src', older!, { timeout: 3000 });
    await expect(board(page).getByRole('button', { name: /^Keep current image:/ })).toBeVisible();
    await expect(board(page).getByRole('button', { name: /^Use image:/ })).toBeVisible();
  } finally {
    await context.setOffline(false);
    await peerContext.close();
  }
});

test('Keep and Use can be undone without changing a caption or reviving a tombstone', async ({ page }, info) => {
  const { projectId } = await setup(page);
  const session = (await page.context().cookies()).find(cookie => cookie.name === 'inkwell_session')!;
  const remote = new Y.Doc();
  const branch = new Y.Doc();
  const provider = new HocuspocusProvider({
    name: 'project:' + projectId, url: `ws://localhost:${process.env.E2E_PORT}/collab`,
    token: session.value + ':0', document: remote, WebSocketPolyfill: WebSocket,
  });
  try {
    await expect.poll(() => provider.isSynced).toBe(true);
    const cardId = projectMoodBoards(remote).boards[0].cards[0].id;
    async function upload(name: string, color: string) {
      const response = await page.request.post('/api/projects/' + projectId + '/production-media', {
        multipart: { file: await file(name, color), scope: 'project' },
      });
      expect(response.ok()).toBeTruthy();
      return (await response.json()).assetId as string;
    }
    const older = await upload('Older', 'blue');
    const newer = await upload('Newer', 'lime');
    const basis = moodUploadBasis(remote, cardId);
    Y.applyUpdate(branch, Y.encodeStateAsUpdate(remote));
    expect(finishMoodUpload(remote, { writer: 'older', clock: 100 }, cardId, basis, older, undefined, 1000)).toBe(true);
    expect(finishMoodUpload(branch, { writer: 'newer', clock: 0 }, cardId, basis, newer, undefined, 2000)).toBe(true);
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(branch));
    // builder: Choices show thumbnails and filenames. Assert the action and keep the asset-ID checks on the displayed image.
    const keep = board(page).getByRole('button', { name: 'Keep current image: Image', exact: true });
    const use = board(page).getByRole('button', { name: 'Use image: Image', exact: true });
    const shows = (id: string) => expect(image(page)).toHaveAttribute('src', new RegExp(id));
    const undo = async () => { await page.keyboard.press('Control+z'); };
    await shows(newer);
    await expect(use).toBeVisible();
    await page.screenshot({ path: info.outputPath('partition-conflict.png') });

    await keep.click();
    await expect(use).toHaveCount(0);
    await shows(newer);
    await undo();
    await expect(use).toBeVisible();
    await use.click();
    await shows(older);
    await expect(use).toHaveCount(0);
    await undo();
    await shows(newer);
    await expect(use).toBeVisible();
    await expect(board(page).getByRole('textbox', { name: /caption/ })).toHaveValue('Keep this caption');

    await board(page).getByRole('button', { name: 'Back to cards' }).click();
    await board(page).getByRole('button', { name: 'Actions for Original' }).click();
    await page.getByRole('menuitem', { name: 'Delete card' }).click();
    await expect(details(page)).toHaveCount(0);
    await board(page).getByText('Conflicts on removed or unlinked items (1)', { exact: true }).click();
    await board(page).getByRole('button', { name: /^Use image:/ }).click();
    await expect(details(page)).toHaveCount(0);
    await expect.poll(() => projectMoodBoards(remote).byCard.get(cardId)).toMatchObject({
      exists: false, caption: 'Keep this caption',
    });
    for (const id of [older, newer]) {
      expect((await page.request.get('/api/projects/' + projectId + '/production-media/' + id)).ok()).toBeTruthy();
    }
  } finally {
    provider.destroy();
    remote.destroy();
    branch.destroy();
  }
});
