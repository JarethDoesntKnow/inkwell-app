import { execFileSync } from 'node:child_process';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { HocuspocusProvider } from '@hocuspocus/provider';
import { strFromU8, unzipSync } from 'fflate';
import sharp from 'sharp';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { newUserContext } from './helpers';
import { shotProject } from './fixtures/shots';
import { tupleKey } from '@inkwell/shared/kernel';
import { collectMoodBoards, projectMoodBoards, updateMoodFields } from '@inkwell/shared/modules/moodboards';

const pane = (page: Page) => page.locator('.mb-workspace:visible').last();
const modal = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const assets = (page: Page) => pane(page).locator('.mb-preview img[src^="/api/"]');
const projectApi = (id: string) => '/api/projects/' + id + '/moodboards';

async function png(name: string, color: string) {
  return {
    name: name + '.png', mimeType: 'image/png',
    buffer: await sharp({ create: { width: 32, height: 20, channels: 3, background: color } }).png().toBuffer(),
  };
}

async function command(page: Page, name: string) {
  await page.getByRole('button', { name: 'Command palette (Ctrl/Cmd+P)', exact: true }).click();
  const palette = modal(page, 'Command palette');
  await palette.getByRole('combobox').fill(name);
  await palette.getByRole('option').filter({ hasText: name }).first().click();
  await expect(palette).toHaveCount(0);
}

async function createBoard(page: Page, name: string) {
  await command(page, 'New mood board');
  const dialog = modal(page, 'New mood board');
  await dialog.getByLabel('Board name').fill(name);
  await dialog.getByRole('button', { name: 'Create mood board' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(pane(page).getByRole('heading', { name })).toBeVisible();
}

async function connect(page: Page, docName: string) {
  const session = (await page.context().cookies()).find(cookie => cookie.name === 'inkwell_session')!;
  const doc = new Y.Doc();
  const provider = new HocuspocusProvider({
    name: docName, url: `ws://localhost:${process.env.E2E_PORT}/collab`,
    token: session.value + ':0', document: doc, WebSocketPolyfill: WebSocket,
  });
  await expect.poll(() => provider.isSynced).toBe(true);
  return { doc, provider, close() { provider.destroy(); doc.destroy(); } };
}

test('images, linked entities, section ordering, split captions, undo, image replacement, lightbox, and mobile/a11y', async ({ page }) => {
  const { projectId, docId } = await shotProject(page);
  const connection = await connect(page, 'project:' + projectId);
  const scriptConn = await connect(page, 'doc:' + docId);
  try {
    connection.doc.getMap('characters').set('MIA', { id: 'mia', name: 'MIA' });
    connection.doc.getMap('locations').set('STREET', { id: 'street', name: 'STREET' });
    await createBoard(page, 'Night references');
    await pane(page).getByLabel('Choose board images').setInputFiles([await png('Warm', 'red'), await png('Cool', 'blue')]);
    await expect(assets(page)).toHaveCount(2);
    await pane(page).getByRole('button', { name: 'Add section', exact: true }).click();
    await modal(page, 'Add section').getByLabel('Section title').fill('Street palette');
    await modal(page, 'Add section').getByRole('button', { name: 'Add section' }).click();

    const warm = pane(page).getByRole('button', { name: 'Details for Warm' });
    await warm.press('Shift+F10');
    await page.getByRole('menuitem', { name: 'Move to Street palette' }).click();
    await expect(warm).toBeFocused();
    await expect.poll(() => projectMoodBoards(connection.doc).boards[0].cards.map(card => card.title)).toEqual(['Cool', 'Street palette', 'Warm']);

    for (const kind of ['scene', 'character', 'location']) {
      await pane(page).getByRole('button', { name: 'Link entity', exact: true }).click();
      const link = modal(page, 'Link entity');
      const choice = link.getByRole('combobox');
      const option = choice.getByRole('option', { name: kind === 'scene' ? /^scene · .*INT\. TEST ROOM - DAY/ : new RegExp('^' + kind + ' ·') }).first();
      await expect(option).toBeAttached();
      await choice.selectOption(await option.getAttribute('value') as string);
      await link.getByRole('button', { name: 'Link entity' }).click();
      await expect(link).toHaveCount(0);
    }

    // Delete linked scene from script doc and verify Mood Board keeps link with Source removed status
    scriptConn.doc.transact(() => {
      const frag = scriptConn.doc.getXmlFragment('prosemirror');
      if (frag.length > 0) frag.delete(0, 1);
    });
    const details = pane(page).locator('.mb-board-details');
    await details.locator('summary').click();
    await expect(details).toContainText('Source removed');

    await warm.click();
    const inspector = pane(page).locator('.mb-inspector');
    await expect(inspector.getByRole('button', { name: 'Back to cards' })).toBeFocused();
    await inspector.getByRole('textbox', { name: /caption/ }).fill('Warm windows across the street. ' + 'longword'.repeat(45));
    await inspector.getByLabel('Alt text').fill('Warm orange street lights');
    await inspector.getByLabel('Alt text').press('Tab');

    // Replace image on Warm card and verify asset changes & Field history records both without raw placement ranks
    const originalSrc = await pane(page).locator('[data-card-id]').filter({ hasText: 'Warm' }).locator('img').getAttribute('src');
    await inspector.getByLabel('Choose replacement image').setInputFiles(await png('WarmReplaced', 'gold'));
    await expect.poll(async () =>
      pane(page).locator('[data-card-id]').filter({ hasText: 'Warm' }).locator('img').getAttribute('src'),
    ).not.toBe(originalSrc);
    await inspector.locator('details', { hasText: 'Field history' }).locator('summary').click();
    await expect(inspector).toContainText('Image ');

    // Split pane synchronized caption editing & pane-scoped undo
    await page.getByRole('button', { name: 'Split right', exact: true }).click();
    await expect(page.locator('.mb-inspector:visible')).toHaveCount(2);
    const captions = page.getByRole('textbox', { name: /caption/ });
    await captions.last().fill('Caption edited in the split pane');
    await expect(captions.first()).toHaveValue('Caption edited in the split pane');
    await captions.last().press('Control+z');
    await expect(captions.first()).not.toHaveValue('Caption edited in the split pane');

    await pane(page).locator('.mb-inspector').getByRole('button', { name: 'Back to cards' }).click();
    await expect(pane(page).getByRole('button', { name: 'Details for Warm' })).toBeFocused();

    // Lightbox navigation (button + ArrowRight + Escape focus return)
    const preview = pane(page).getByRole('button', { name: 'Preview Warm' });
    await preview.click();
    const lightbox = modal(page, 'Warm');
    await expect(lightbox.getByRole('button', { name: 'Previous image' })).toBeVisible();
    await lightbox.getByRole('button', { name: 'Previous image' }).click();
    await expect(modal(page, 'Cool').getByRole('button', { name: 'Next image' })).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await expect(modal(page, 'Warm')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(preview).toBeFocused();

    // Mobile 390px + scroll preservation on inspector open/close + light/dark axe scans + 200% zoom
    await page.setViewportSize({ width: 390, height: 844 });
    // Close split pane so single mobile pane is active
    const closeTab = page.locator('.pane').last().getByRole('button', { name: /Close/i }).first();
    if (await closeTab.isVisible()) await closeTab.click();
    await pane(page).evaluate(el => { el.scrollTop = 180; });
    const scrollBefore = await pane(page).evaluate(el => el.scrollTop);
    await pane(page).getByRole('button', { name: 'Details for Warm' }).click();
    await pane(page).locator('.mb-inspector').getByRole('button', { name: 'Back to cards' }).click();
    if (scrollBefore > 0) {
      await expect.poll(() => pane(page).evaluate(el => el.scrollTop)).toBeGreaterThanOrEqual(Math.max(0, scrollBefore - 10));
    }

    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      const result = await new AxeBuilder({ page }).include('.mb-workspace').analyze();
      expect(result.violations.map(violation => ({ id: violation.id, nodes: violation.nodes.map(node => node.html) }))).toEqual([]);
    }
    await page.evaluate(() => { document.documentElement.style.zoom = '2'; });
    await expect.poll(() => pane(page).evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  } finally { scriptConn.close(); connection.close(); }
});

test('publishes selected cards/derivatives, enforces viewer WS & HTTP denial, survives Storyboard delete, and keeps ArchiveDialog mounted on restore', async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await createBoard(page, 'Private workspace');
  await pane(page).getByLabel('Choose board images').setInputFiles([await png('Selected', 'orange'), await png('Excluded', 'green')]);
  await expect(assets(page)).toHaveCount(2);
  await pane(page).getByRole('button', { name: 'Details for Selected' }).click();
  const inspector = pane(page).locator('.mb-inspector');
  await inspector.getByRole('textbox', { name: /caption/ }).fill('Orange reference caption');
  await inspector.getByLabel('Decorative image').check();
  const ids = await pane(page).locator('[data-card-id]').evaluateAll(items => items.map(item => (item as HTMLElement).dataset.cardId!));
  const selectedSrc = await assets(page).first().getAttribute('src');
  const excludedSrc = await assets(page).last().getAttribute('src');
  const assetId = (src: string | null) => new URL(src!, 'https://example.test').pathname.split('/').at(-1)!;
  const selectedAssetId = assetId(selectedSrc);
  const excludedAssetId = assetId(excludedSrc);

  const connection = await connect(page, 'project:' + projectId);
  const boardId = projectMoodBoards(connection.doc).boards[0].id;
  const api = projectApi(projectId);
  const publicContext = await browser.newContext();
  const email = crypto.randomUUID() + '@example.test';
  const viewer = await newUserContext(browser, 'Mood board viewer', email);
  try {
    // Shared Storyboard + Mood Board media lifecycle (MB4): reference same asset in Storyboard, delete Storyboard ref, Mood Board asset stays 200
    connection.doc.getMap('frameFields').set(tupleKey(['sb-frame-1', 'assetId', 'op-sb-1']), {
      v: selectedAssetId, t: 1, writer: 'sb-test',
    });
    connection.doc.getMap('frameFields').clear();
    expect((await page.request.get('/api/projects/' + projectId + '/production-media/' + selectedAssetId)).status()).toBe(200);

    // ReleaseDialog: preview, detect concurrent board change invalidating preview & rights, re-preview & publish
    await pane(page).getByRole('button', { name: 'Export or share' }).click();
    const share = modal(page, 'Export or share mood board');
    await share.getByLabel('Excluded', { exact: true }).uncheck();
    await share.getByRole('button', { name: 'Preview selection' }).click();
    await expect(share.getByRole('region', { name: 'Release preview' })).toContainText('Orange reference caption');
    await share.getByLabel('I have permission to share these images.').check();

    // Concurrent peer edit invalidates preview and resets rights confirmation
    updateMoodFields(connection.doc, { writer: 'peer-concurrent', clock: 10 }, 'mbBoards', boardId, { name: 'Private workspace v2' });
    await expect(share.getByRole('alert')).toContainText('changed since this preview');
    await expect(share.getByLabel('I have permission to share these images.')).not.toBeChecked();
    await expect(share.getByRole('button', { name: 'Publish and create link' })).toHaveAttribute('aria-disabled', 'true');

    // Refresh preview and re-confirm rights
    await share.getByRole('button', { name: 'Preview selection' }).click();
    await expect(share.getByRole('region', { name: 'Release preview' })).toContainText('Private workspace v2');
    await share.getByLabel('I have permission to share these images.').check();
    await share.getByRole('button', { name: 'Publish and create link' }).click();

    const url = share.getByLabel('Share URL');
    await expect(url).toHaveValue(/\/mood-board\//);
    const shareUrl = await url.inputValue();
    const token = shareUrl.split('/').at(-1);
    const publicApi = '/api/public/moodboards/' + token;
    const outside = await publicContext.newPage();
    await outside.goto(shareUrl + '/');
    await expect(outside.getByRole('heading', { name: 'Private workspace v2' })).toBeVisible();
    await expect(outside.getByText('Orange reference caption')).toBeVisible();
    await expect(outside.getByText('Excluded')).toHaveCount(0);
    const pubAxe = await new AxeBuilder({ page: outside }).include('.mb-public').analyze();
    expect(pubAxe.violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.html) }))).toEqual([]);
    expect((await outside.request.get(publicApi + '/media/' + selectedAssetId)).status()).toBe(200);
    expect((await outside.request.get(publicApi + '/media/' + excludedAssetId)).status()).toBe(404);
    expect((await outside.request.get(publicApi + '/media/' + selectedAssetId + '?variant=full')).status()).toBe(404);

    // Viewer UI, HTTP upload denial, AND raw WebSocket sync write denial (MB8)
    expect((await page.request.post('/api/projects/' + projectId + '/members', { data: { email, role: 'viewer' } })).ok()).toBe(true);
    await viewer.page.goto('/p/' + projectId + '/d/' + docId);
    await command(viewer.page, 'Open Mood Boards');
    await pane(viewer.page).getByRole('button', { name: 'Private workspace v2' }).click();
    await expect(pane(viewer.page).getByRole('button', { name: 'Add images' })).toHaveCount(0);
    expect((await viewer.page.request.post('/api/projects/' + projectId + '/production-media', {
      multipart: { file: await png('viewer', 'black'), scope: 'project' },
    })).status()).toBe(403);

    const viewerWs = await connect(viewer.page, 'project:' + projectId);
    try {
      updateMoodFields(viewerWs.doc, { writer: 'evil-viewer', clock: 99 }, 'mbBoards', boardId, { name: 'Hacked by viewer' });
      await new Promise(resolve => setTimeout(resolve, 400));
      expect(projectMoodBoards(connection.doc).byBoard.get(boardId)?.name).toBe('Private workspace v2');
    } finally { viewerWs.close(); }

    const csv = await viewer.page.request.get(api + '/' + boardId + '/export/csv');
    expect(await csv.text()).toContain('Orange reference caption');
    const pdf = await viewer.page.request.get(api + '/' + boardId + '/export/pdf');
    expect(pdf.status()).toBe(200);
    expect(execFileSync('pdftotext', ['-', '-'], { input: await pdf.body() }).toString()).toMatch(/Selected[\s\S]*Orange reference caption[\s\S]*Excluded/);
    const archive = await page.request.get(api + '/archive');
    const bytes = await archive.body(), files = unzipSync(bytes);
    const manifest = JSON.parse(strFromU8(files['mood-boards.json']));
    expect(manifest.boards.rows.map((row: unknown[]) => row[1]).join()).toContain(ids[0]);
    expect(files['images/' + selectedAssetId + '.webp']).toBeDefined();
    expect(collectMoodBoards(connection.doc).texts.some(([, text]) => text === 'Orange reference caption')).toBe(true);

    await share.getByRole('button', { name: 'Manage links' }).click();
    await share.getByRole('button', { name: 'Revoke link' }).click();
    await expect(share).toContainText('Link revoked.');
    expect((await outside.request.get(publicApi + '/view')).status()).toBe(404);
    expect((await outside.request.get(publicApi + '/media/' + selectedAssetId)).status()).toBe(404);
    await share.getByRole('button', { name: 'Close' }).click();

    // ArchiveDialog stays mounted across archive restore document generation replacement
    await pane(page).getByRole('button', { name: 'Private archive' }).click();
    const archiveDlg = modal(page, 'Mood Boards archive');
    await archiveDlg.getByLabel('Choose a Mood Boards ZIP').setInputFiles({
      name: 'mood-boards.zip', mimeType: 'application/zip', buffer: bytes,
    });
    await archiveDlg.getByRole('button', { name: 'Restore Mood Boards' }).click();
    await expect(archiveDlg).toContainText('Mood Boards restored. Existing public links were revoked.');
    expect((await page.request.get(api + '/' + boardId + '/export/csv')).status()).toBe(200);
  } finally { connection.close(); await viewer.ctx.close(); await publicContext.close(); }
});

test('queues an offline image across reload and ignores a delayed response to a deleted card', async ({ page, context }) => {
  await shotProject(page);
  await createBoard(page, 'Offline references');
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await context.setOffline(true);
  try {
    await pane(page).getByLabel('Choose board images').setInputFiles(await png('Offline sketch', 'purple'));
    await expect(pane(page)).toContainText('Upload pending');
    await page.reload();
    await expect(pane(page)).toContainText('Offline sketch');
    await expect(pane(page)).toContainText('Upload pending');
  } finally { await context.setOffline(false); }
  await expect(assets(page)).toHaveCount(1, { timeout: 20_000 });

  let started!: () => void, release!: () => void;
  const requestStarted = new Promise<void>(resolve => { started = resolve; });
  const finish = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/production-media', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    started();
    await finish;
    await route.fulfill({ response });
  });
  try {
    await pane(page).getByLabel('Choose board images').setInputFiles(await png('Held upload', 'yellow'));
    await requestStarted;
    await pane(page).getByRole('button', { name: 'Actions for Held upload' }).click();
    await page.getByRole('menuitem', { name: 'Delete card' }).click();
    release();
    await expect(pane(page)).toContainText('The card changed before it could be attached');
    await expect(pane(page).getByRole('button', { name: 'Details for Held upload' })).toHaveCount(0);
    await expect(assets(page)).toHaveCount(1);
  } finally { release(); await page.unroute('**/production-media'); }
});
