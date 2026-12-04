import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { createShot, shotProject } from './fixtures/shots';

const panel = (page: Page) => page.locator('[role="tabpanel"]:visible');
const shotInspector = (page: Page) => panel(page).getByRole('region', { name: 'Shot inspector' });
const frameInspector = (page: Page) => panel(page).getByRole('region', { name: 'Frame inspector' });
const cards = (page: Page) => panel(page).locator('article.sb-group .sb-card');

async function boardFromShot(page: Page) {
  await shotInspector(page).getByRole('button', { name: 'Storyboard', exact: true }).click();
}

async function holdSocket(page: Page, projectId: string, hold: boolean) {
  await page.evaluate(({ projectId, hold }) => {
    type Socket = { disconnect(): void; connect(): Promise<void>; heldConnect?: () => Promise<void> };
    const globals = globalThis as unknown as {
      __inkConns: Map<string, { provider: { configuration: { websocketProvider: Socket } } }>;
    };
    const socket = globals.__inkConns.get('project:' + projectId)!.provider.configuration.websocketProvider;
    if (hold) {
      socket.heldConnect = socket.connect;
      socket.connect = async () => {};
      socket.disconnect();
    } else {
      socket.connect = socket.heldConnect!;
      delete socket.heldConnect;
      void socket.connect();
    }
  }, { projectId, hold });
}

test('both media queues fence restored script A while script B replays and uploads once', async ({ page, browser }, info) => {
  test.setTimeout(120_000);
  const { projectId, docId: scriptA } = await shotProject(page);
  await createShot(page, 'Restored shot');
  await boardFromShot(page);
  await page.getByRole('button', { name: 'Add blank frame' }).click();
  await frameInspector(page).getByLabel('Caption', { exact: true }).fill('Backup A');
  await expect(page.getByText('Saved & synced')).toBeVisible();
  const backup = await page.request.get(`/api/docs/${scriptA}/export/json`);
  expect(backup.ok()).toBe(true);
  const backupBytes = await backup.body();

  const imported = await page.request.post(`/api/projects/${projectId}/import`, {
    multipart: { file: {
      name: 'Retained.fountain', mimeType: 'text/plain',
      buffer: Buffer.from('INT. OFFICE - DAY\n\nCrew prepares the retained scene.'),
    } },
  });
  expect(imported.ok()).toBe(true);
  const { document: { id: scriptB } } = await imported.json();
  await page.goto(`/p/${projectId}/d/${scriptB}`);
  await createShot(page, 'Retained shot', 'Crew prepares');
  await boardFromShot(page);
  await page.getByRole('button', { name: 'Add blank frame' }).click();
  await expect(page.getByText('Saved & synced')).toBeVisible();

  const storageState = await page.context().storageState();
  const contextA = await browser.newContext({ storageState });
  const contextB = await browser.newContext({ storageState });
  try {
    const peerA = await contextA.newPage();
    const peerB = await contextB.newPage();
    for (const [peer, doc, title] of [[peerA, scriptA, 'Restored shot'], [peerB, scriptB, 'Retained shot']] as const) {
      await peer.goto(`/p/${projectId}/d/${doc}`);
      await peer.getByRole('button', { name: 'Shot list', exact: true }).click();
      await peer.getByRole('button', { name: '1-1 ' + title }).click();
      // Warm both lazy views before disconnecting.
      await boardFromShot(peer);
      await cards(peer).getByRole('button', { name: 'Inspect' }).click();
      await peer.getByRole('button', { name: 'Open shot list' }).click();
      await expect(shotInspector(peer).getByLabel('Add reference image')).toBeAttached();
      await expect(peer.getByText('Saved & synced')).toBeVisible();
      await holdSocket(peer, projectId, true);
    }
    await Promise.all([contextA.setOffline(true), contextB.setOffline(true)]);
    const png = await sharp({ create: { width: 48, height: 27, channels: 3, background: '#b52646' } }).png().toBuffer();
    for (const [peer, suffix, caption] of [[peerA, 'a', 'Stale caption A'], [peerB, 'b', 'offline B']] as const) {
      await shotInspector(peer).getByLabel('Add reference image').setInputFiles({ name: `ref-${suffix}.png`, mimeType: 'image/png', buffer: png });
      await expect(peer.getByText(`ref-${suffix}.png · Queued`)).toBeVisible();
      await boardFromShot(peer);
      await cards(peer).getByRole('button', { name: 'Inspect' }).click();
      await frameInspector(peer).getByLabel('Caption', { exact: true }).fill(caption);
      await frameInspector(peer).getByLabel('Add image').setInputFiles({ name: `art-${suffix}.png`, mimeType: 'image/png', buffer: png });
      await expect(panel(peer).locator('.sb-upload-box')).toHaveCount(1);
    }

    await frameInspector(page).getByLabel('Caption', { exact: true }).fill('online B');
    await expect(page.getByText('Saved & synced')).toBeVisible();
    const restored = await page.request.post(`/api/docs/${scriptA}/import?mode=restore`, {
      multipart: { file: { name: 'Backup.json', mimeType: 'application/json', buffer: backupBytes } },
    });
    expect(restored.ok(), await restored.text()).toBe(true);

    const posts: string[] = [];
    for (const [context, script] of [[contextA, 'A'], [contextB, 'B']] as const) {
      context.on('request', request => {
        if (request.method() === 'POST' && request.url().endsWith('/production-media')) posts.push(script);
      });
    }
    const generationKey = 'inkwell:generation:project:' + projectId;
    const oldGeneration = await peerB.evaluate(key => localStorage.getItem(key), generationKey);
    let replacementReceived = false;
    const replacements = '**/api/projects/*/sync-replacements*';
    await peerB.route(replacements, async route => {
      const response = await route.fetch();
      await holdSocket(peerB, projectId, true);
      replacementReceived = true;
      await route.fulfill({ response });
    }, { times: 1 });
    await Promise.all([contextA.setOffline(false), contextB.setOffline(false)]);
    await holdSocket(peerA, projectId, false);
    await holdSocket(peerB, projectId, false);
    await expect(peerA.getByText(/queued image upload was discarded because its script was restored/).first()).toBeVisible();
    await expect(cards(peerA).locator('.sb-card-caption')).toHaveText('Backup A');
    await expect(panel(peerA).locator('.sb-upload-box')).toHaveCount(0);
    await expect(cards(peerA).locator('img')).toHaveCount(0);
    await expect.poll(() => replacementReceived, { timeout: 15_000 }).toBe(true);
    await expect.poll(() => peerB.evaluate(key => localStorage.getItem(key), generationKey)).not.toBe(oldGeneration);
    expect(posts).toEqual([]);
    await peerB.reload();
    await expect(cards(peerB).locator('img[src^="/api/"]')).toHaveCount(1, { timeout: 25_000 });
    await expect(cards(peerB).locator('.sb-card-caption')).toContainText('online B');
    await expect(cards(peerB).locator('.sb-card-caption')).toContainText('offline B');
    await peerB.screenshot({ path: info.outputPath('qa-sb2a-restored-peer-board.png'), fullPage: true });

    await peerA.getByRole('button', { name: 'Open shot list' }).click();
    await expect(peerA.getByText(/queued image upload was discarded because its script was restored/).first()).toBeVisible();
    await expect(peerA.getByText('ref-a.png · Queued')).toHaveCount(0);
    await expect(panel(peerA).locator('.shot-reference[src^="/api/"]')).toHaveCount(0);
    await peerB.getByRole('button', { name: 'Open shot list' }).click();
    await expect(panel(peerB).locator('.shot-reference[src^="/api/"]')).toHaveCount(1);
    expect(posts).toEqual(['B', 'B']);

    await peerB.reload();
    await expect(panel(peerB).locator('.shot-reference[src^="/api/"]')).toHaveCount(1);
    await boardFromShot(peerB);
    await expect(cards(peerB).locator('img[src^="/api/"]')).toHaveCount(1);
    await expect(cards(peerB).locator('.sb-card-caption')).toContainText('online B');
    await expect(cards(peerB).locator('.sb-card-caption')).toContainText('offline B');
    expect(posts).toEqual(['B', 'B']);
  } finally {
    await Promise.all([contextA.close(), contextB.close()]);
  }
});
