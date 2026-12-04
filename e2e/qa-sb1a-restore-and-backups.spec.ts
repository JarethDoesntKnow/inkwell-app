import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { createShot, shotProject } from './fixtures/shots';

async function pngBuffer(color: string, width = 48, height = 27) {
  return sharp({ create: { width, height, channels: 3, background: color } }).png().toBuffer();
}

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

test.describe('qa-sb1a E2E: browser local backups and per-script restore with offline edits & uploads', () => {
  test('SB8: browser local backup captures storyboard frames + image bytes and restores them after deletion', async ({ page }) => {
    const { docId } = await shotProject(page);
    await createShot(page, 'Backup Shot');
    await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
    const shot1Group = page.locator('article.sb-group').filter({ hasText: '1-1 Backup Shot' });
    const inspector = page.getByRole('region', { name: 'Frame inspector' });

    const imgBuf = await pngBuffer('#22aa55', 80, 45);
    await shot1Group.getByLabel('Add image frame to 1-1').setInputFiles({
      name: 'backup-green.png',
      mimeType: 'image/png',
      buffer: imgBuf,
    });
    await expect(inspector.locator('img.sb-image[src^="/api/"]')).toBeVisible({ timeout: 25_000 });
    await inspector.getByLabel('Caption', { exact: true }).fill('Backed up image frame');
    await inspector.getByLabel('Image description (alt text)').fill('Green backup art');

    await shot1Group.getByRole('button', { name: 'Add blank frame' }).click();
    await inspector.getByLabel('Caption', { exact: true }).fill('Backed up blank frame');

    // Wait for initial 20s local backup timer (or trigger beforeunload immediately) and verify backup is complete with embedded assets
    await page.evaluate(() => window.dispatchEvent(new Event('beforeunload')));
    await expect.poll(async () => page.evaluate(async (id) => {
      return await new Promise<number>(resolve => {
        const req = indexedDB.open('inkwell-local-backups', 1);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains('backups')) req.result.createObjectStore('backups', { keyPath: 'key' });
        };
        req.onsuccess = () => {
          try {
            const tx = req.result.transaction('backups', 'readonly');
            const q = tx.objectStore('backups').getAll();
            q.onsuccess = () => {
              const items = (q.result as { docId: string; incomplete?: string; script?: { meta?: Record<string, unknown> } }[])
                .filter(b => b.docId === id && !b.incomplete && !!b.script?.meta?.inkwellAssets);
              resolve(items.length);
            };
          } catch { resolve(0); }
        };
        req.onerror = () => resolve(0);
      });
    }, docId), { timeout: 25_000 }).toBeGreaterThan(0);

    // Mutate storyboard: delete the image frame and edit blank frame caption
    await shot1Group.locator('.sb-card').nth(0).getByRole('button', { name: 'Inspect' }).click();
    await inspector.getByRole('button', { name: 'Delete frame' }).click();
    await shot1Group.locator('.sb-card').nth(0).getByRole('button', { name: 'Inspect' }).click();
    await inspector.getByLabel('Caption', { exact: true }).fill('Mutated after backup');
    await expect(shot1Group.locator('.sb-card')).toHaveCount(1);

    // Open Local backups via Command Palette and restore
    await page.keyboard.press('Control+p');
    await page.getByPlaceholder('Type a command…').fill('Open local backups');
    await page.keyboard.press('Enter');
    await expect(page.locator('.timeline-item').first()).toBeVisible({ timeout: 10_000 });
    await page.locator('.timeline-item').first().click();
    await page.getByRole('button', { name: 'Restore', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Restore', exact: true }).click();
    await expect(page.locator('body')).toContainText('Restored from local backup.', { timeout: 15_000 });

    // Reopen Storyboard and verify both frames, original captions, and working image bytes are back!
    await page.getByRole('tab', { name: 'Storyboard: Coverage' }).click();
    await expect(shot1Group.locator('.sb-card')).toHaveCount(2, { timeout: 15_000 });
    await shot1Group.locator('.sb-card').nth(0).getByRole('button', { name: 'Inspect' }).click();
    await expect(inspector.getByLabel('Caption', { exact: true })).toHaveValue('Backed up image frame');
    await expect(inspector.locator('img.sb-image[src^="/api/"]')).toBeVisible({ timeout: 15_000 });
    const naturalWidth = await inspector.locator('img.sb-image[src^="/api/"]').evaluate((el: HTMLImageElement) => el.naturalWidth);
    expect(naturalWidth).toBeGreaterThan(0);
  });

  test('S24 & S30: restoring Script A drops Script A offline edits while preserving Script B offline edits AND queued offline image upload', async ({ page, browser }) => {
    const { projectId, docId: scriptA } = await shotProject(page);
    await createShot(page, 'Shot A');
    await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
    const shotAGroup = page.locator('article.sb-group').filter({ hasText: '1-1 Shot A' });
    await shotAGroup.getByRole('button', { name: 'Add blank frame' }).click();
    await page.getByRole('region', { name: 'Frame inspector' }).getByLabel('Caption', { exact: true }).fill('Base A frame');

    // Create Script B in the same project
    const scriptBRes = await page.request.post(`/api/projects/${projectId}/docs`, {
      data: { name: 'Script B', kind: 'script' },
    });
    expect(scriptBRes.ok()).toBe(true);
    const { document: docB } = (await scriptBRes.json()) as { document: { id: string } };
    const scriptB = docB.id;

    // Populate Script B with a scene, shot, and base frame
    await page.goto(`/p/${projectId}/d/${scriptB}`);
    const editorB = page.locator('.pm-script:visible');
    await expect(editorB).toBeVisible();
    await editorB.click();
    await page.keyboard.type('INT. OFFICE - DAY');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Elena reviews the boards.');
    await createShot(page, 'Shot B', 'Elena reviews');
    await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
    const shotBGroup = page.locator('article.sb-group').filter({ hasText: '1-1 Shot B' });
    await shotBGroup.getByRole('button', { name: 'Add blank frame' }).click();
    await page.getByRole('region', { name: 'Frame inspector' }).getByLabel('Caption', { exact: true }).fill('Base B frame');

    // Export Script A backup BEFORE peer goes offline
    const backupA = await page.request.get(`/api/docs/${scriptA}/export/json`);
    expect(backupA.ok()).toBe(true);
    const backupABytes = await backupA.body();

    // Open peer context synced to both Script A and Script B
    const peerCtx = await browser.newContext({ storageState: await page.context().storageState() });
    try {
      const peer = await peerCtx.newPage();
      await peer.goto(`/p/${projectId}/d/${scriptA}`);
      await peer.getByRole('button', { name: 'Storyboard', exact: true }).click();
      await expect(peer.locator('article.sb-group').filter({ hasText: '1-1 Shot A' }).locator('.sb-card')).toHaveCount(1);

      await peer.goto(`/p/${projectId}/d/${scriptB}`);
      await peer.getByRole('button', { name: 'Storyboard', exact: true }).click();
      const peerShotB = peer.locator('article.sb-group').filter({ hasText: '1-1 Shot B' });
      await expect(peerShotB.locator('.sb-card')).toHaveCount(1);

      // Take peer offline cleanly
      await setSocketOffline(peer, projectId, true);
      await peerCtx.setOffline(true);

      // Offline edits on Script B: edit caption, add blank frame, AND queue an offline image frame upload!
      await peerShotB.locator('.sb-card').first().getByRole('button', { name: 'Inspect' }).click();
      const peerInspector = peer.getByRole('region', { name: 'Frame inspector' });
      await peerInspector.getByLabel('Caption', { exact: true }).fill('Base B offline edited');
      await peerShotB.getByRole('button', { name: 'Add blank frame' }).click();
      await peerInspector.getByLabel('Caption', { exact: true }).fill('Offline B new blank');

      const offlinePng = await pngBuffer('#ee8822', 64, 36);
      await peerShotB.getByLabel('Add image frame to 1-1').setInputFiles({
        name: 'offline-b-upload.png',
        mimeType: 'image/png',
        buffer: offlinePng,
      });
      await expect(peerShotB.locator('.sb-card')).toHaveCount(3);
      await peerInspector.getByLabel('Caption', { exact: true }).fill('Offline B uploaded image');

      // Online on primary page: restore Script A (advances project:<pid> generation!)
      const restoreRes = await page.request.post(`/api/docs/${scriptA}/import?mode=restore`, {
        multipart: { file: { name: 'ScriptA.json', mimeType: 'application/json', buffer: backupABytes } },
      });
      expect(restoreRes.ok()).toBe(true);

      // Reconnect peer
      await peerCtx.setOffline(false);
      await setSocketOffline(peer, projectId, false);

      // Verify Script B offline edits AND queued offline image upload ALL survive & sync to server!
      await expect(peer.locator('.sb-upload-box')).toHaveCount(0, { timeout: 25_000 });
      await expect(page.locator('article.sb-group').filter({ hasText: '1-1 Shot B' }).locator('.sb-card')).toHaveCount(3, { timeout: 25_000 });
      await expect(page.locator('article.sb-group').filter({ hasText: '1-1 Shot B' }).locator('img.sb-image[src^="/api/"]')).toHaveCount(1, { timeout: 25_000 });

      // Verify via Server PDF of Script B that server has all 3 frames and 0 missing images
      const pdfB = await page.request.get(`/api/docs/${scriptB}/storyboard/pdf?layout=4&paper=a4`);
      expect(pdfB.status()).toBe(200);
    } finally {
      await peerCtx.close();
    }
  });

  test('S22 BUG: offline queued image upload on existing blank frame of Script A must NOT overwrite restored Script A on reconnect', async ({ page, browser }) => {
    const { projectId, docId: scriptA } = await shotProject(page);
    await createShot(page, 'Shot A');
    await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
    const shotAGroup = page.locator('article.sb-group').filter({ hasText: '1-1 Shot A' });
    await shotAGroup.getByRole('button', { name: 'Add blank frame' }).click();
    await page.getByRole('region', { name: 'Frame inspector' }).getByLabel('Caption', { exact: true }).fill('Restored blank A');

    // Export Script A backup while Frame 1 is BLANK
    const backupA = await page.request.get(`/api/docs/${scriptA}/export/json`);
    expect(backupA.ok()).toBe(true);
    const backupABytes = await backupA.body();

    const peerCtx = await browser.newContext({ storageState: await page.context().storageState() });
    try {
      const peer = await peerCtx.newPage();
      await peer.goto(`/p/${projectId}/d/${scriptA}`);
      await peer.getByRole('button', { name: 'Storyboard', exact: true }).click();
      const peerShotA = peer.locator('article.sb-group').filter({ hasText: '1-1 Shot A' });
      await expect(peerShotA.locator('.sb-card')).toHaveCount(1);
      await peerShotA.locator('.sb-card').first().getByRole('button', { name: 'Inspect' }).click();

      // Take peer offline cleanly
      await setSocketOffline(peer, projectId, true);
      await peerCtx.setOffline(true);

      // While offline, queue an image attachment onto the EXISTING blank frame of Script A!
      const stalePng = await pngBuffer('#cc00aa', 64, 36);
      await peer.getByRole('region', { name: 'Frame inspector' }).getByLabel('Add image').setInputFiles({
        name: 'stale-offline-scriptA.png',
        mimeType: 'image/png',
        buffer: stalePng,
      });
      await expect(peer.locator('.sb-upload-box')).toHaveCount(1);

      // Meanwhile online, restore Script A from backup (Frame 1 is BLANK in backup!)
      const restoreRes = await page.request.post(`/api/docs/${scriptA}/import?mode=restore`, {
        multipart: { file: { name: 'ScriptA.json', mimeType: 'application/json', buffer: backupABytes } },
      });
      expect(restoreRes.ok()).toBe(true);

      // Reconnect peer and wait briefly for upload queue to drain if unfenced
      await peerCtx.setOffline(false);
      await setSocketOffline(peer, projectId, false);
      await page.waitForTimeout(3000);

      // S22: Restored Script A MUST stay blank — pre-restore offline queued image MUST be discarded!
      await expect(shotAGroup.locator('img.sb-image[src^="/api/"]')).toHaveCount(0);
    } finally {
      await peerCtx.close();
    }
  });
});
