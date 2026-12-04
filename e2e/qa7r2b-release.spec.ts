import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { HocuspocusProvider } from '@hocuspocus/provider';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { addMoodLink, editMoodText, moveMoodCard, projectMoodBoards, updateMoodFields } from '@inkwell/shared/modules/moodboards';
import { newUserContext } from './helpers';
import { shotProject } from './fixtures/shots';

const boardPane = (page: Page) => page.locator('.mb-workspace:visible').last();
const shareDialog = (page: Page) => page.getByRole('dialog', { name: 'Export or share mood board' });
const preview = (page: Page) => shareDialog(page).getByRole('region', { name: 'Release preview' });
const rights = (page: Page) => shareDialog(page).getByLabel('I have permission to share these images.');
const publish = (page: Page) => shareDialog(page).getByRole('button', { name: 'Publish and create link' });

async function command(page: Page, action: string) {
  await page.getByRole('button', { name: 'Command palette (Ctrl/Cmd+P)', exact: true }).click();
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByRole('combobox').fill(action);
  await palette.getByRole('option').filter({ hasText: action }).first().click();
  await expect(palette).toHaveCount(0);
}

async function newBoard(page: Page, name: string) {
  await command(page, 'New mood board');
  const dialog = page.getByRole('dialog', { name: 'New mood board' });
  await dialog.getByLabel('Board name').fill(name);
  await dialog.getByRole('button', { name: 'Create mood board' }).click();
  await expect(boardPane(page).getByRole('heading', { name })).toBeVisible();
}

async function peer(page: Page, projectId: string) {
  const session = (await page.context().cookies()).find(cookie => cookie.name === 'inkwell_session')!;
  const doc = new Y.Doc();
  const provider = new HocuspocusProvider({
    name: 'project:' + projectId, url: 'ws://localhost:' + process.env.E2E_PORT + '/collab',
    token: session.value + ':0', document: doc, WebSocketPolyfill: WebSocket,
  });
  await expect.poll(() => provider.isSynced).toBe(true);
  return { doc, provider, close() { provider.destroy(); doc.destroy(); } };
}

async function png(name: string, color: string) {
  const buffer = await sharp({ create: { width: 640, height: 480, channels: 3, background: color } }).png().toBuffer();
  return { name: name + '.png', mimeType: 'image/png', buffer };
}

test('client and server require new approval after peer edits return to the reviewed projection', async ({ page, browser }, testInfo) => {
  const { projectId, docId } = await shotProject(page);
  await newBoard(page, 'qa7r2b Reviewed board');
  const email = 'qa7r2b-editor-' + crypto.randomUUID() + '@example.test';
  const editor = await newUserContext(browser, 'Second coordinator', email);
  const project = '/api/projects/' + projectId;
  expect((await page.request.post(project + '/members', { data: { email, role: 'editor' } })).ok()).toBe(true);
  const connection = await peer(editor.page, projectId);
  try {
    await boardPane(page).getByLabel('Choose board images').setInputFiles([
      await png('Reviewed image', 'orange'), await png('Private image', 'purple'),
    ]);
    const current = () => projectMoodBoards(connection.doc).boards[0];
    await expect.poll(() => current().cards.filter(card => card.assetId).length).toBe(2);
    const { id: boardId, cards: [a, b] } = current();
    const replica = { writer: 'qa7r2b-second-coordinator', clock: 0 };
    const set = (fields: Parameters<typeof updateMoodFields>[4]) =>
      updateMoodFields(connection.doc, replica, 'mbCards', a.id, fields);
    const caption = (old: string, next: string) => editMoodText(connection.doc, a.id, 'caption', 0, old.length, next);
    set({ alt: 'Facade A', attribution: 'Credit A', sourceUrl: 'https://example.test/qa7r2b-source' });
    updateMoodFields(connection.doc, replica, 'mbCards', b.id, { decorative: true });
    caption('', 'Caption A');
    addMoodLink(connection.doc, replica, boardId, { kind: 'scene', docId, sceneId: 'qa7r2b-removed-scene' }, 'Reviewed target');
    await expect(boardPane(page)).toContainText('Caption A');
    await boardPane(page).getByRole('button', { name: 'Export or share' }).click();
    const dialog = shareDialog(page);
    await dialog.getByLabel('Include linked entity labels').check();
    const cardIds = [a.id, b.id];
    const url = project + '/moodboards/' + boardId;
    const previewPath = (ids: string[]) => url + '/export/preview?' + new URLSearchParams({
      cards: JSON.stringify(ids), targets: 'true',
    });
    async function review() {
      const response = page.waitForResponse(r => r.url().includes('/export/preview?') && r.ok());
      await dialog.getByRole('button', { name: 'Preview selection' }).click();
      const result = await (await response).json();
      await rights(page).check();
      await expect(publish(page)).toHaveAttribute('aria-disabled', 'false');
      return result;
    }
    const submit = (basis: string, cards = cardIds) => editor.page.request.post(url + '/releases', {
      data: { basis, cards, targets: true, rights: true },
    });
    const edits: Record<string, () => void> = {
      caption: () => { caption('Caption A', 'Caption B'); caption('Caption B', 'Caption A'); },
      alt: () => { set({ alt: 'Facade B' }); set({ alt: 'Facade A' }); },
      attribution: () => { set({ attribution: 'Credit B' }); set({ attribution: 'Credit A' }); },
      'board title': () => {
        updateMoodFields(connection.doc, replica, 'mbBoards', boardId, { name: 'Unreviewed board' });
        updateMoodFields(connection.doc, replica, 'mbBoards', boardId, { name: 'qa7r2b Reviewed board' });
      },
      'card title': () => { set({ title: 'Unreviewed image' }); set({ title: a.title }); },
      order: () => { moveMoodCard(connection.doc, replica, a.id, boardId); set({ placement: a.placement }); },
      image: () => { set({ assetId: b.assetId }); set({ assetId: a.assetId }); },
    };
    for (const [field, edit] of Object.entries(edits)) {
      await test.step(field, async () => {
        const reviewed = await review();
        connection.doc.transact(edit);
        await expect.poll(async () => (await (await page.request.get(previewPath(cardIds))).json()).basis).not.toBe(reviewed.basis);
        expect((await (await page.request.get(previewPath(cardIds))).json()).data).toEqual(reviewed.data);
        await expect.soft(publish(page)).toHaveAttribute('aria-disabled', 'true');
        await expect.soft(rights(page)).not.toBeChecked();
        expect.soft((await submit(reviewed.basis)).status()).toBe(409);
      });
    }
    const all = await review();
    await dialog.getByLabel(b.title, { exact: true }).uncheck();
    expect((await submit(all.basis, [a.id])).status()).toBe(409);
    await dialog.getByLabel(b.title, { exact: true }).check();
    await expect(rights(page)).not.toBeChecked();
    await expect(publish(page)).toHaveAttribute('aria-disabled', 'true');

    await dialog.getByLabel(b.title, { exact: true }).uncheck();
    const reviewed = await review();
    await expect(preview(page)).toContainText('Reviewed target');
    const opened = await submit(reviewed.basis, [a.id]);
    expect(opened.status()).toBe(201);
    const { url: publicUrl } = await opened.json();
    const anonymous = await browser.newContext();
    try {
      const publicPage = await anonymous.newPage();
      await publicPage.goto(publicUrl);
      await expect(publicPage.getByRole('heading', { name: reviewed.data.name })).toBeVisible();
      const publicApi = '/api/public/moodboards/' + publicUrl.split('/').at(-1);
      const publicData = await (await anonymous.request.get(publicApi + '/view')).json();
      expect(publicData.data).toEqual(reviewed.data);
      const reviewedCard = preview(page).locator('figure');
      const publishedCard = publicPage.locator('figure');
      expect(await publishedCard.innerText()).toBe(await reviewedCard.innerText());
      await expect(publishedCard.getByRole('img', { name: 'Facade A' })).toBeVisible();
      await expect(publishedCard.getByRole('link')).toHaveAttribute('href', 'https://example.test/qa7r2b-source');
      await expect(publicPage.getByText('Reviewed target')).toBeVisible();
      const previewImage = await page.request.get((await reviewedCard.locator('img').getAttribute('src'))!);
      const publicImage = await anonymous.request.get(publicApi + '/media/' + a.assetId);
      expect(await publicImage.body()).toEqual(await previewImage.body());
      await page.screenshot({ path: testInfo.outputPath('release-review.png') });
      await publicPage.screenshot({ path: testInfo.outputPath('public-board.png') });
    } finally { await anonymous.close(); }
  } finally {
    connection.close();
    await editor.ctx.close();
  }
});

test('viewer keeps exports but cannot revoke from an already open share dialog after demotion', async ({ page, browser }, testInfo) => {
  const { projectId, docId } = await shotProject(page);
  await newBoard(page, 'qa7r2b Role board');
  await boardPane(page).getByLabel('Choose board images').setInputFiles(await png('Role reference', 'blue'));
  await expect(boardPane(page).locator('.mb-preview img[src^="/api/"]')).toHaveCount(1);
  const email = 'qa7r2b-role-' + crypto.randomUUID() + '@example.test';
  const editor = await newUserContext(browser, 'Demoted coordinator', email);
  const project = '/api/projects/' + projectId;
  try {
    const added = await page.request.post(project + '/members', { data: { email, role: 'editor' } });
    expect(added.ok()).toBe(true);
    const { user } = await (await editor.page.request.get('/api/me')).json();
    await editor.page.goto('/p/' + projectId + '/d/' + docId);
    await command(editor.page, 'Open Mood Boards');
    const pane = boardPane(editor.page);
    await pane.getByRole('button', { name: 'qa7r2b Role board', exact: true }).click();
    await pane.getByRole('button', { name: 'Details for Role reference' }).click();
    await pane.locator('.mb-inspector').getByLabel('Decorative image').check();
    await pane.getByRole('button', { name: 'Export or share' }).click();
    const dialog = shareDialog(editor.page);
    await dialog.getByRole('button', { name: 'Preview selection' }).click();
    await expect(preview(editor.page)).toContainText('Role reference');
    await rights(editor.page).check();
    await publish(editor.page).click();
    await expect(dialog.getByLabel('Share URL')).toBeVisible();
    const grantList = editor.page.waitForResponse(response =>
      response.url().endsWith('/releases') && response.request().method() === 'GET' && response.ok());
    await dialog.getByRole('button', { name: 'Manage links' }).click();
    const { grants: [grant] } = await (await grantList).json();
    const revoke = dialog.getByRole('button', { name: 'Revoke link' });
    await expect(revoke).toBeVisible();
    expect((await page.request.patch(project + '/members/' + user.id, { data: { role: 'viewer' } })).ok()).toBe(true);
    await expect(publish(editor.page)).toHaveCount(0);
    if (await revoke.isVisible()) await editor.page.screenshot({ path: testInfo.outputPath('viewer-stale-revoke.png') });
    await expect.soft(revoke).toHaveCount(0, { timeout: 2000 });
    expect((await editor.page.request.delete(project + '/moodboards/grants/' + grant.id)).status()).toBe(403);
    await dialog.getByRole('button', { name: 'Preview selection' }).click();
    await expect(dialog.getByRole('status')).toContainText('Preview updated');
    for (const label of ['Download CSV', 'Download PDF']) {
      expect((await editor.page.request.get((await dialog.getByRole('link', { name: label }).getAttribute('href'))!)).status()).toBe(200);
    }
  } finally { await editor.ctx.close(); }
});

test('offline caption and online attribution converge without changing a published release', async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await newBoard(page, 'qa7r2b Offline board');
  await boardPane(page).getByLabel('Choose board images').setInputFiles(await png('Convergence reference', 'green'));
  await expect(boardPane(page).locator('.mb-preview img[src^="/api/"]')).toHaveCount(1);
  const details = (p: Page) => boardPane(p).getByRole('button', { name: 'Details for Convergence reference' });
  const inspector = (p: Page) => boardPane(p).locator('.mb-inspector');
  const caption = (p: Page) => inspector(p).getByRole('textbox', { name: /caption/i });
  const credit = (p: Page) => inspector(p).getByLabel('Attribution');
  await details(page).click();
  await caption(page).fill('Original caption');
  await inspector(page).getByLabel('Decorative image').check();
  await boardPane(page).getByRole('button', { name: 'Export or share' }).click();
  await shareDialog(page).getByRole('button', { name: 'Preview selection' }).click();
  await expect(preview(page)).toContainText('Original caption');
  await rights(page).check();
  await publish(page).click();
  const link = shareDialog(page).getByLabel('Share URL');
  await expect(link).toBeVisible();
  const api = '/api/public/moodboards/' + (await link.inputValue()).split('/').at(-1) + '/view';
  const released = await (await page.request.get(api)).json();
  await shareDialog(page).getByRole('button', { name: 'Close' }).click();

  const email = 'qa7r2b-offline-' + crypto.randomUUID() + '@example.test';
  const editor = await newUserContext(browser, 'Offline coordinator', email);
  try {
    expect((await page.request.post('/api/projects/' + projectId + '/members', { data: { email, role: 'editor' } })).ok()).toBe(true);
    await editor.page.goto('/p/' + projectId + '/d/' + docId);
    await command(editor.page, 'Open Mood Boards');
    await boardPane(editor.page).getByRole('button', { name: 'qa7r2b Offline board', exact: true }).click();
    await details(editor.page).click();
    await expect(caption(editor.page)).toHaveValue('Original caption');
    await expect(caption(editor.page)).toBeEditable();

    await editor.ctx.setOffline(true);
    await caption(editor.page).fill('Offline caption');
    await credit(page).fill('Online credit');
    await credit(page).press('Tab');
    await expect(caption(page)).toHaveValue('Original caption');
    await expect(credit(editor.page)).toHaveValue('');
    await editor.ctx.setOffline(false);
    await expect(caption(page)).toHaveValue('Offline caption');
    await expect(credit(editor.page)).toHaveValue('Online credit');
    expect(await (await page.request.get(api)).json()).toEqual(released);
  } finally { await editor.ctx.close(); }
});

test('public HTML shells and unavailable data send the full privacy headers for every page type', async ({ request }) => {
  const headers = {
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-robots-tag': 'noindex, nofollow',
    'x-content-type-options': 'nosniff',
  };
  const token = 'x'.repeat(43);
  for (const [shell, data] of [
    ['/mood-board', '/api/public/moodboards/' + token + '/view'],
    ['/call-sheet', '/api/public/callsheets/' + token + '/view'],
    ['/share', '/api/public/share/' + token],
  ]) {
    for (const path of [shell + '/' + token, shell + '//' + token, shell + '/' + token + '/']) {
      const response = await request.get(path);
      expect(response.status(), path).toBe(200);
      expect(response.headers(), path).toMatchObject(headers);
    }
    const missing = await request.get(data);
    expect(missing.status(), data).toBe(404);
    expect(missing.headers(), data).toMatchObject(headers);
  }
});
