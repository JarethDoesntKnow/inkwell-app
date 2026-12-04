import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { createShot, shotProject } from './fixtures/shots';
import { newUserContext } from './helpers';

function frameInspector(page: Page) {
  return page.getByRole('region', { name: 'Frame inspector' });
}

async function pauseProjectSocket(page: Page, projectId: string, paused: boolean) {
  await page.evaluate(({ projectId, paused }) => {
    type Transport = { disconnect(): void; connect(): Promise<void>; originalConnect?: () => Promise<void> };
    const browser = globalThis as unknown as {
      __inkConns: Map<string, { provider: { configuration: { websocketProvider: Transport } } }>;
    };
    const transport = browser.__inkConns.get('project:' + projectId)!.provider.configuration.websocketProvider;
    if (paused) {
      transport.originalConnect = transport.connect;
      transport.connect = async () => {};
      transport.disconnect();
    } else if (transport.originalConnect) {
      transport.connect = transport.originalConnect;
      delete transport.originalConnect;
      void transport.connect();
    }
  }, { projectId, paused });
}

test('offline frame text and creation merge with live reorder and a newer image', async ({ page, browser }, info) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Coverage');
  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  const addFrame = page.getByRole('button', { name: 'Add blank frame' });
  for (const caption of ['Wide', 'Reverse']) {
    await addFrame.click();
    await frameInspector(page).getByLabel('Caption', { exact: true }).fill(caption);
  }
  await expect(page.locator('.sb-summary')).toContainText('Saved');
  await page.screenshot({ path: info.outputPath('qa-sb3b-board.png') });

  const email = 'qa-sb3b-' + crypto.randomUUID() + '@example.com';
  const { ctx, page: peer } = await newUserContext(browser, 'QA editor', email);
  const members = `/api/projects/${projectId}/members`;
  try {
    expect((await page.request.post(members, { data: { email, role: 'editor' } })).ok()).toBe(true);
    const { user } = await (await peer.request.get('/api/me')).json();
    await peer.goto(`/p/${projectId}/d/${docId}`);
    await peer.getByRole('button', { name: 'Storyboard', exact: true }).click();

    const reverse = (client: Page) => client.locator('.sb-card').filter({ hasText: 'Reverse' });
    await reverse(peer).getByRole('button', { name: 'Inspect' }).click();
    await pauseProjectSocket(peer, projectId, true);
    await ctx.setOffline(true);
    await expect(peer.locator('.sb-summary')).toContainText('Offline');
    const offlineInspector = frameInspector(peer);
    await offlineInspector.getByLabel('Caption', { exact: true }).fill('Reverse, overhead');
    await offlineInspector.getByLabel('Image description (alt text)').fill('Overhead view of the actor');
    const imageFile = async (color: string) => ({
      name: `qa-sb3b-${color}.png`,
      mimeType: 'image/png',
      buffer: await sharp({ create: { width: 24, height: 16, channels: 3, background: color } }).png().toBuffer(),
    });
    await offlineInspector.getByLabel('Add image', { exact: true }).setInputFiles(await imageFile('red'));
    await expect(peer.locator('.sb-upload-box')).toContainText('Queued offline');
    await peer.getByRole('button', { name: 'Add blank frame' }).click();
    await offlineInspector.getByLabel('Caption', { exact: true }).fill('Offline insert');

    await reverse(page).getByRole('button', { name: 'Inspect' }).click();
    await frameInspector(page).getByRole('button', { name: 'Move earlier' }).click();
    await frameInspector(page).getByLabel('Add image', { exact: true }).setInputFiles(await imageFile('blue'));
    const currentImage = reverse(page).locator('img[src^="/api/"]');
    await expect(currentImage).toBeVisible();
    await expect(page.locator('.sb-summary')).toContainText('Saved');
    const currentSrc = await currentImage.getAttribute('src');

    await ctx.setOffline(false);
    await pauseProjectSocket(peer, projectId, false);
    for (const client of [page, peer]) {
      await expect(client.locator('.sb-card-caption')).toHaveText(['Reverse, overhead', 'Wide', 'Offline insert']);
      await reverse(client).getByRole('button', { name: 'Inspect' }).click();
      await expect(frameInspector(client).getByLabel('Image description (alt text)')).toHaveValue('Overhead view of the actor');
    }
    await expect(currentImage).toHaveAttribute('src', currentSrc!);
    await expect(frameInspector(peer).locator('img[src^="/api/"]')).toHaveAttribute(
      'src', currentSrc!.replace('variant=thumb', 'variant=full'),
    );
    const conflict = peer.locator('.sb-upload-box');
    await expect(conflict).toContainText('Conflict: a newer image is attached');
    await peer.screenshot({ path: info.outputPath('qa-sb3b-upload-conflict.png') });
    await conflict.getByRole('button', { name: 'Keep current image' }).click();
    await expect(conflict).toHaveCount(0);
    await expect(reverse(peer).locator('img[src^="/api/"]')).toHaveAttribute('src', currentSrc!);

    await pauseProjectSocket(peer, projectId, true);
    await ctx.setOffline(true);
    await expect(peer.locator('.sb-summary')).toContainText('Offline');
    await offlineInspector.getByLabel('Caption', { exact: true }).fill('Losing access while offline');
    await expect(peer.locator('.sb-card-caption').first()).toHaveText('Losing access while offline');
    expect((await page.request.patch(`${members}/${user.id}`, { data: { role: 'viewer' } })).ok()).toBe(true);
    await ctx.setOffline(false);
    await pauseProjectSocket(peer, projectId, false);
    await expect(peer.locator('.sb-summary')).toContainText('View-only access');
    await expect(peer.getByRole('button', { name: 'Add blank frame' })).toHaveCount(0);
    await expect(frameInspector(peer).getByLabel('Replace image')).toHaveCount(0);
    for (const client of [page, peer]) {
      await expect(client.locator('.sb-card-caption')).toHaveText(['Reverse, overhead', 'Wide', 'Offline insert']);
    }
    const { buffer } = await imageFile('green');
    const uploadStatus = await peer.evaluate(async ({ projectId, docId, bytes }) => {
      const body = new FormData();
      body.set('docId', docId);
      body.set('file', new File([Uint8Array.from(bytes)], 'qa-sb3b-green.png', { type: 'image/png' }));
      return (await fetch(`/api/projects/${projectId}/production-media`, { method: 'POST', body })).status;
    }, { projectId, docId, bytes: [...buffer] });
    expect(uploadStatus).toBe(403);
    await expect(reverse(page).locator('img[src^="/api/"]')).toHaveAttribute('src', currentSrc!);
    await peer.screenshot({ path: info.outputPath('qa-sb3b-viewer.png') });
  } finally {
    await ctx.close();
  }
});
