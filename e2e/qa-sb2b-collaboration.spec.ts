import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { createShot, shotProject } from './fixtures/shots';
import { newUserContext } from './helpers';

async function setSocketOffline(page: Page, projectId: string, offline: boolean) {
  await page.evaluate(({ id, offline }) => {
    type Transport = { disconnect(): void; connect(): Promise<void>; heldConnect?: () => Promise<void> };
    const globals = globalThis as unknown as {
      __inkConns: Map<string, { provider: { configuration: { websocketProvider: Transport } } }>;
    };
    const transport = globals.__inkConns.get('project:' + id)!.provider.configuration.websocketProvider;
    if (offline) {
      transport.heldConnect ??= transport.connect;
      transport.connect = async () => {};
      transport.disconnect();
    } else {
      if (transport.heldConnect) transport.connect = transport.heldConnect;
      delete transport.heldConnect;
      void transport.connect();
    }
  }, { id: projectId, offline });
}

test('two live editors retain both duplicates and the same order through a reorder', async ({ page, browser }, info) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Live coverage');
  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  await page.getByRole('button', { name: 'Add blank frame' }).click();
  await page.getByLabel('Caption', { exact: true }).fill('Original composition');
  await expect(page.locator('.sb-summary')).toContainText('Saved');

  const email = 'qa-sb2b-live-' + crypto.randomUUID() + '@example.com';
  const { ctx, page: peer } = await newUserContext(browser, 'Storyboard peer', email);
  try {
    expect((await page.request.post('/api/projects/' + projectId + '/members', { data: { email, role: 'editor' } })).ok()).toBe(true);
    await peer.goto('/p/' + projectId + '/d/' + docId);
    await peer.getByRole('button', { name: 'Storyboard', exact: true }).click();
    await peer.getByRole('button', { name: 'Inspect' }).click();

    await Promise.all([page, peer].map(client => client.getByRole('button', { name: 'Duplicate frame' }).click()));
    await Promise.all([
      page.getByLabel('Caption', { exact: true }).fill('Owner composition'),
      peer.getByLabel('Caption', { exact: true }).fill('Peer composition'),
    ]);
    const ownerOrder = page.locator('.sb-card-caption');
    const peerOrder = peer.locator('.sb-card-caption');
    for (const captions of [ownerOrder, peerOrder]) {
      await expect(captions).toHaveCount(3);
      for (const caption of ['Original composition', 'Owner composition', 'Peer composition']) {
        await expect(captions.filter({ hasText: caption })).toHaveCount(1);
      }
    }
    const before = await ownerOrder.allTextContents();
    await expect(peerOrder).toHaveText(before);
    const cards = page.locator('.sb-card');
    await cards.last().getByRole('button', { name: 'Inspect' }).click();
    await page.getByRole('button', { name: 'Move earlier' }).click();
    const after = [before[0], before[2], before[1]];
    await expect(ownerOrder).toHaveText(after);
    await expect(peerOrder).toHaveText(after);
    await page.screenshot({ path: info.outputPath('qa-sb2b-live-order.png') });
  } finally {
    await ctx.close();
  }
});

test('a committed image upload cannot attach after the editor is downgraded', async ({ page, browser }, info) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Upload coverage');
  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  await page.getByRole('button', { name: 'Add blank frame' }).click();
  await page.getByLabel('Caption', { exact: true }).fill('Keep this caption');
  await expect(page.locator('.sb-summary')).toContainText('Saved');

  const email = 'qa-sb2b-upload-' + crypto.randomUUID() + '@example.com';
  const { ctx, page: editor } = await newUserContext(browser, 'Upload editor', email);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  try {
    const members = '/api/projects/' + projectId + '/members';
    expect((await page.request.post(members, { data: { email, role: 'editor' } })).ok()).toBe(true);
    const { user } = await (await editor.request.get('/api/me')).json();
    await editor.goto('/p/' + projectId + '/d/' + docId);
    await editor.getByRole('button', { name: 'Storyboard', exact: true }).click();
    await editor.getByRole('button', { name: 'Inspect' }).click();

    const media = '/api/projects/' + projectId + '/production-media';
    let serverStatus: number | undefined;
    await editor.route('**' + media, async route => {
      const response = await route.fetch();
      serverStatus = response.status();
      await held;
      await route.fulfill({ response });
    });
    const png = await sharp({ create: { width: 16, height: 9, channels: 3, background: 'blue' } }).png().toBuffer();
    const inspector = editor.getByRole('region', { name: 'Frame inspector' });
    await inspector.getByLabel('Add image', { exact: true }).setInputFiles({ name: 'qa-sb2b-blue.png', mimeType: 'image/png', buffer: png });
    await expect.poll(() => serverStatus).toBe(201);
    expect((await page.request.patch(members + '/' + user.id, { data: { role: 'viewer' } })).ok()).toBe(true);
    await expect(editor.locator('.sb-summary')).toContainText('View-only access');
    const completion = editor.waitForResponse(response => response.url().endsWith(media) && response.request().method() === 'POST');
    release();
    expect((await completion).status()).toBe(201);
    await expect(editor.getByText('Keep this caption', { exact: true }).first()).toBeVisible();
    await expect(inspector.getByLabel('Add image', { exact: true })).toHaveCount(0);
    const upload = editor.locator('.sb-upload-box');
    await expect(upload).toContainText('Editing access changed. The uploaded image has not been attached.');
    await editor.screenshot({ path: info.outputPath('qa-sb2b-viewer-upload.png') });
    await upload.getByRole('button', { name: 'Cancel upload' }).click();
    await expect(upload).toHaveCount(0);
    await expect(page.locator('.sb-card .sb-blank')).toHaveText('Blank frame');
    await expect(page.getByLabel('Caption', { exact: true })).toHaveValue('Keep this caption');
  } finally {
    release();
    await ctx.close();
  }
});

test('offline frame changes do not sync when an editor reconnects as a viewer', async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Offline access');
  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  await page.getByRole('button', { name: 'Add blank frame' }).click();
  await page.getByLabel('Caption', { exact: true }).fill('Saved caption');
  await expect(page.locator('.sb-summary')).toContainText('Saved');

  const email = 'qa-sb2b-offline-' + crypto.randomUUID() + '@example.com';
  const { ctx, page: editor } = await newUserContext(browser, 'Offline editor', email);
  try {
    const members = '/api/projects/' + projectId + '/members';
    expect((await page.request.post(members, { data: { email, role: 'editor' } })).ok()).toBe(true);
    const { user } = await (await editor.request.get('/api/me')).json();
    await editor.goto('/p/' + projectId + '/d/' + docId);
    await editor.getByRole('button', { name: 'Storyboard', exact: true }).click();
    await editor.getByRole('button', { name: 'Inspect' }).click();
    const caption = editor.getByLabel('Caption', { exact: true });
    await expect(caption).toHaveValue('Saved caption');

    await setSocketOffline(editor, projectId, true);
    await ctx.setOffline(true);
    await expect(editor.locator('.sb-summary')).toContainText('Offline');
    await caption.fill('Offline caption');
    await editor.getByRole('button', { name: 'Add blank frame' }).click();
    await expect(editor.locator('.sb-card')).toHaveCount(2);
    expect((await page.request.patch(members + '/' + user.id, { data: { role: 'viewer' } })).ok()).toBe(true);
    await ctx.setOffline(false);
    await setSocketOffline(editor, projectId, false);

    await expect(editor.locator('.sb-summary')).toContainText('View-only access');
    for (const client of [page, editor]) {
      await expect(client.locator('.sb-card-caption')).toHaveText(['Saved caption']);
    }
  } finally {
    await ctx.close();
  }
});

test('desktop frame cards keep Inspect inside their own card when the inspector is open', async ({ page }, info) => {
  await shotProject(page);
  await createShot(page, 'Card layout');
  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  const add = page.getByRole('button', { name: 'Add blank frame' });
  await add.click();
  await add.click();
  await add.click();

  const cards = page.locator('.sb-card');
  await expect(cards).toHaveCount(3);
  await expect(page.getByRole('region', { name: 'Frame inspector' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('qa-sb2b-card-layout.png') });

  const firstCard = cards.first();
  const card = (await firstCard.boundingBox())!;
  const inspect = (await firstCard.getByRole('button', { name: 'Inspect' }).boundingBox())!;
  expect(inspect.x + inspect.width, 'Inspect extends outside the first frame card').toBeLessThanOrEqual(card.x + card.width);
});

test('viewer conflict box hides attach actions after downgrade and lets viewer cancel cleanly', async ({ page, browser }, info) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Conflict coverage');
  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  await page.getByRole('button', { name: 'Add blank frame' }).click();
  await page.getByLabel('Caption', { exact: true }).fill('Shared frame caption');
  await expect(page.locator('.sb-summary')).toContainText('Saved');

  const email = 'qa-sb2b-conflict-' + crypto.randomUUID() + '@example.com';
  const { ctx, page: editor } = await newUserContext(browser, 'Conflict editor', email);
  try {
    const members = '/api/projects/' + projectId + '/members';
    expect((await page.request.post(members, { data: { email, role: 'editor' } })).ok()).toBe(true);
    const { user } = await (await editor.request.get('/api/me')).json();
    await editor.goto('/p/' + projectId + '/d/' + docId);
    await editor.getByRole('button', { name: 'Storyboard', exact: true }).click();
    await editor.getByRole('button', { name: 'Inspect' }).click();

    // Editor goes offline and queues an image upload + edits caption.
    await setSocketOffline(editor, projectId, true);
    await ctx.setOffline(true);
    await expect(editor.locator('.sb-summary')).toContainText('Offline');
    const redPng = await sharp({ create: { width: 16, height: 9, channels: 3, background: 'red' } }).png().toBuffer();
    const greenPng = await sharp({ create: { width: 16, height: 9, channels: 3, background: 'green' } }).png().toBuffer();
    await editor.getByRole('region', { name: 'Frame inspector' }).getByLabel('Add image', { exact: true })
      .setInputFiles({ name: 'offline-red.png', mimeType: 'image/png', buffer: redPng });
    await expect(editor.locator('.sb-upload-box')).toContainText('Queued offline');

    // Meanwhile owner attaches green image online.
    await page.getByRole('region', { name: 'Frame inspector' }).getByLabel('Add image', { exact: true })
      .setInputFiles({ name: 'online-green.png', mimeType: 'image/png', buffer: greenPng });
    await expect(page.locator('.sb-card img.sb-image')).toHaveCount(1);

    // Editor reconnects -> conflict box appears with both conflict choices.
    await ctx.setOffline(false);
    await setSocketOffline(editor, projectId, false);
    const box = editor.locator('.sb-upload-box');
    await expect(box).toContainText('Conflict: a newer image is attached');
    await expect(box.getByRole('button', { name: 'Use uploaded image' })).toBeVisible();
    await expect(box.getByRole('button', { name: 'Keep current image' })).toBeVisible();

    // Owner downgrades editor to viewer -> attach/keep actions vanish, Cancel upload appears and dismisses the box.
    expect((await page.request.patch(members + '/' + user.id, { data: { role: 'viewer' } })).ok()).toBe(true);
    await expect(editor.locator('.sb-summary')).toContainText('View-only access');
    await expect(box.getByRole('button', { name: 'Use uploaded image' })).toHaveCount(0);
    await expect(box.getByRole('button', { name: 'Keep current image' })).toHaveCount(0);
    await expect(box.getByRole('button', { name: 'Cancel upload' })).toBeVisible();
    await editor.screenshot({ path: info.outputPath('qa-sb2b-viewer-conflict.png') });
    await box.getByRole('button', { name: 'Cancel upload' }).click();
    await expect(box).toHaveCount(0);
    await expect(page.locator('.sb-card img.sb-image')).toHaveCount(1);
    await expect(page.getByLabel('Caption', { exact: true })).toHaveValue('Shared frame caption');
  } finally {
    await ctx.close();
  }
});

test('viewer UI is read-only and storyboard share isolates live frames and revokes media immediately', async ({ page, browser }, info) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Share coverage');
  // Attach a shot reference image (must NOT be exposed by storyboard share).
  const shotRefPng = await sharp({ create: { width: 16, height: 9, channels: 3, background: 'purple' } }).png().toBuffer();
  const shotInspector = page.getByRole('region', { name: 'Shot inspector' });
  const shotUploadDone = page.waitForResponse(r => r.url().includes('/production-media') && r.request().method() === 'POST');
  await shotInspector.getByLabel('Add reference image', { exact: true })
    .setInputFiles({ name: 'shot-ref.png', mimeType: 'image/png', buffer: shotRefPng });
  const { assetId: shotRefAssetId } = await (await shotUploadDone).json();

  await shotInspector.getByRole('button', { name: 'Storyboard', exact: true }).click();
  await page.getByRole('button', { name: 'Add blank frame' }).click();
  await page.getByLabel('Caption', { exact: true }).fill('Approved public frame');
  const framePng = await sharp({ create: { width: 16, height: 9, channels: 3, background: 'teal' } }).png().toBuffer();
  const frameUploadDone = page.waitForResponse(r => r.url().includes('/production-media') && r.request().method() === 'POST');
  await page.getByRole('region', { name: 'Frame inspector' }).getByLabel('Add image', { exact: true })
    .setInputFiles({ name: 'frame-live.png', mimeType: 'image/png', buffer: framePng });
  const { assetId: liveFrameAssetId } = await (await frameUploadDone).json();
  await expect(page.locator('.sb-card img.sb-image')).toHaveCount(1);

  // Viewer UI check
  const email = 'qa-sb2b-viewer-' + crypto.randomUUID() + '@example.com';
  const { ctx: viewerCtx, page: viewer } = await newUserContext(browser, 'Storyboard viewer', email);
  const guestCtx = await browser.newContext();
  const guest = await guestCtx.newPage();
  try {
    expect((await page.request.post('/api/projects/' + projectId + '/members', { data: { email, role: 'viewer' } })).ok()).toBe(true);
    await viewer.goto('/p/' + projectId + '/d/' + docId);
    await viewer.getByRole('button', { name: 'Storyboard', exact: true }).click();
    await expect(viewer.locator('.sb-summary')).toContainText('View-only access');
    await expect(viewer.getByRole('button', { name: 'Add blank frame' })).toHaveCount(0);
    await viewer.getByRole('button', { name: 'Inspect' }).click();
    const viewerInspector = viewer.getByRole('region', { name: 'Frame inspector' });
    await expect(viewerInspector).toContainText('Approved public frame');
    await expect(viewerInspector.getByRole('button', { name: 'Delete frame' })).toHaveCount(0);
    await expect(viewerInspector.getByRole('button', { name: 'Duplicate frame' })).toHaveCount(0);
    await expect(viewerInspector.getByLabel('Add image', { exact: true })).toHaveCount(0);
    await expect(viewerInspector.getByLabel('Replace image', { exact: true })).toHaveCount(0);

    // Create storyboard share and inspect as logged-out guest.
    const shareRes = await page.request.post('/api/projects/' + projectId + '/share-links', {
      data: { kind: 'storyboard', docId, label: 'QA Guest Share' },
    });
    expect(shareRes.ok()).toBe(true);
    const { link } = await shareRes.json();

    await guest.goto(link.url);
    await expect(guest.getByText('Approved public frame')).toBeVisible();
    await expect(guest.locator('img')).toHaveCount(1);
    await guest.screenshot({ path: info.outputPath('qa-sb2b-share-guest.png') });

    // Live frame media reachable, shot reference image NOT reachable.
    expect((await guest.request.get(`/api/public/share/${link.token}/media/${liveFrameAssetId}`)).status()).toBe(200);
    expect((await guest.request.get(`/api/public/share/${link.token}/media/${shotRefAssetId}`)).status()).toBe(404);

    // Revoke share: guest immediately loses access to both page data and media.
    expect((await page.request.delete(`/api/projects/${projectId}/share-links/${link.token}`)).ok()).toBe(true);
    expect((await guest.request.get(`/api/public/share/${link.token}`)).status()).toBe(404);
    expect((await guest.request.get(`/api/public/share/${link.token}/media/${liveFrameAssetId}`)).status()).toBe(404);
  } finally {
    await viewerCtx.close();
    await guestCtx.close();
  }
});
