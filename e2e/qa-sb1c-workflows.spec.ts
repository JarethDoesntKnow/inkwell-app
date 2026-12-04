import { test, expect } from '@playwright/test';
import { PDFDocument } from '@cantoo/pdf-lib';
import sharp from 'sharp';
import { createShot, shotProject } from './fixtures/shots';

const OUT = process.env.E2E_OUT || 'test-results/qa-sb1c-out';

async function pngBuffer(color: string, width = 160, height = 90) {
  return sharp({ create: { width, height, channels: 3, background: color } }).png().toBuffer();
}

test.describe('qa-sb1c: Director and 1st AD workflows, SB5 states, SB6 review flags, SB9 counts', () => {
  test('drag reorder within & across shots, caption Undo isolation, remove/undo image, filters, Follow selection, package export, and share UI', async ({ page, browser }) => {
    test.setTimeout(90_000);
    const { projectId, docId } = await shotProject(page);
    await createShot(page, 'Master');
    await page.getByRole('button', { name: 'Open script' }).click();
    await createShot(page, 'Close up', 'car leaves');

    // Open Storyboard via Shot inspector doorway.
    await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
    const boardHeading = page.locator('.sb-view:visible h1');
    await expect(boardHeading).toBeVisible();

    const shot1 = page.locator('.sb-view:visible article.sb-group').filter({ hasText: '1-1 Master' });
    const shot2 = page.locator('.sb-view:visible article.sb-group').filter({ hasText: '2-1 Close up' });
    const inspector = page.locator('.sb-view:visible').getByRole('region', { name: 'Frame inspector' });

    // Edit Board title -> blurs -> saves -> Ctrl+Z undoes Board title.
    const titleInput = page.locator('.sb-filters:visible').getByLabel('Board title');
    await titleInput.fill('Director Cut Boards');
    await titleInput.press('Enter');
    await expect(boardHeading).toHaveText('Director Cut Boards');
    await boardHeading.click();
    await page.keyboard.press('Control+z');
    await expect(boardHeading).toHaveText('Coverage storyboard');
    await page.keyboard.press('Control+Shift+Z');
    await expect(boardHeading).toHaveText('Director Cut Boards');

    // Add 3 frames to shot 1-1: blank A, image B, blank C.
    await shot1.getByRole('button', { name: 'Add blank frame' }).click();
    await inspector.getByLabel('Caption', { exact: true }).fill('Frame A alpha');
    await inspector.getByLabel('Image description (alt text)').fill('Alt alpha');

    const red = await pngBuffer('#c0392b');
    await shot1.getByLabel('Add image frame to 1-1').setInputFiles({ name: 'red.png', mimeType: 'image/png', buffer: red });
    await expect(inspector.locator('img.sb-image[src^="/api/"]')).toBeVisible({ timeout: 25_000 });
    await inspector.getByLabel('Caption', { exact: true }).fill('Frame B bravo');
    await inspector.getByLabel('Image description (alt text)').fill('Red sketch alt');

    await shot1.getByRole('button', { name: 'Add blank frame' }).click();
    await inspector.getByLabel('Caption', { exact: true }).fill('Frame C charlie');

    // Verify focused text Undo isolation:
    // Remove image on Frame B, edit caption on Frame C, focus Frame C caption, press Ctrl+Z -> undoes ONLY caption, NOT Frame B's remove image!
    await shot1.locator('.sb-card').nth(1).getByRole('button', { name: 'Inspect' }).click();
    const imgSrcBeforeRemove = await inspector.locator('img.sb-image[src^="/api/"]').getAttribute('src');
    await inspector.getByRole('button', { name: 'Remove image' }).click();
    await expect(inspector.locator('.sb-blank')).toHaveText('Blank frame');

    await shot1.locator('.sb-card').nth(2).getByRole('button', { name: 'Inspect' }).click();
    const capC = inspector.getByLabel('Caption', { exact: true });
    await capC.click();
    await page.keyboard.press('End');
    await page.keyboard.insertText(' extra');
    await expect(capC).toHaveValue('Frame C charlie extra');
    await page.keyboard.press('Control+z');
    await expect(capC).toHaveValue('Frame C charlie');

    // Frame B must STILL have its image removed until we trigger structural Undo outside text inputs!
    await shot1.locator('.sb-card').nth(1).getByRole('button', { name: 'Inspect' }).click();
    await expect(inspector.locator('.sb-blank')).toHaveText('Blank frame');
    await boardHeading.click();
    await page.keyboard.press('Control+z');
    await expect.poll(async () => inspector.locator('img.sb-image[src^="/api/"]').getAttribute('src')).toBe(imgSrcBeforeRemove);

    // Drag-and-drop reorder within shot 1-1: drag 1-1.3 (Frame C) onto 1-1.1 (Frame A).
    await shot1.locator('.sb-card').nth(2).locator('.sb-drag').dragTo(shot1.locator('.sb-card').nth(0));
    await expect(shot1.locator('.sb-card .sb-card-caption')).toHaveText([
      'Frame C charlie',
      'Frame A alpha',
      'Frame B bravo',
    ]);

    // Drag-and-drop across shots: drag 1-1.1 (Frame C) onto empty shot 2-1 article.
    await shot1.locator('.sb-card').nth(0).locator('.sb-drag').dragTo(shot2);
    await expect(shot1.locator('.sb-card')).toHaveCount(2);
    await expect(shot2.locator('.sb-card')).toHaveCount(1);
    await expect(shot2.locator('.sb-card .sb-card-caption')).toHaveText(['Frame C charlie']);

    // Drag-and-drop onto a specific card in another shot: drag 1-1.2 (Frame B) onto 2-1.1 (Frame C) -> lands before Frame C.
    await shot1.locator('.sb-card').nth(1).locator('.sb-drag').dragTo(shot2.locator('.sb-card').nth(0));
    await expect(shot2.locator('.sb-card .sb-card-caption')).toHaveText(['Frame B bravo', 'Frame C charlie']);

    // Duplicate Frame B and insert another frame between original & duplicate via Move later.
    await shot2.locator('.sb-card').nth(0).getByRole('button', { name: 'Inspect' }).click();
    await inspector.getByRole('button', { name: 'Duplicate frame' }).click();
    await expect(shot2.locator('.sb-card')).toHaveCount(3);
    await inspector.getByRole('button', { name: 'Move later' }).click();
    await expect(shot2.locator('.sb-card .sb-card-caption')).toHaveText([
      'Frame B bravo',
      'Frame C charlie',
      'Frame B bravo',
    ]);

    // Screenshot populated desktop board (dark & light) for visual review.
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await page.screenshot({ path: `${OUT}/qa-sb1c-board-dark-1400.png`, fullPage: true });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    await page.screenshot({ path: `${OUT}/qa-sb1c-board-light-1400.png`, fullPage: true });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });

    const filters = page.locator('.sb-filters:visible');

    // Filters: Missing image -> hides Frame B (image) and its duplicate (image), leaves Frame A (blank) & Frame C (blank).
    await filters.getByLabel('Missing image').check();
    await expect(shot1.locator('.sb-card .sb-card-caption')).toHaveText(['Frame A alpha']);
    await expect(shot2.locator('.sb-card .sb-card-caption')).toHaveText(['Frame C charlie']);
    await filters.getByLabel('Missing image').uncheck();

    // Filter by Search (alt text) -> matches Frame B in shot 2-1.
    await filters.getByLabel('Search').fill('Red sketch alt');
    await expect(page.locator('.sb-view:visible article.sb-group')).toHaveCount(1);
    await expect(shot2.locator('.sb-card')).toHaveCount(2);

    // Filter to empty state -> Clear filters returns focus to Search input.
    await filters.getByLabel('Search').fill('no-such-caption-xyz');
    await expect(page.getByText('No shots or frames match these filters.')).toBeVisible();
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(filters.getByLabel('Search')).toBeFocused();
    await expect(page.locator('.sb-view:visible article.sb-group')).toHaveCount(2);

    // Filter by Scene.
    await filters.getByLabel('Scene').selectOption({ index: 2 });
    await expect(page.locator('.sb-view:visible article.sb-group')).toHaveCount(1);
    await expect(shot2).toBeVisible();
    await filters.getByLabel('Scene').selectOption('');

    // Delete a frame so Recovery has 1 item -> check SB9 agreement across in-app summary, PDF modal, include recovery, and share link!
    await shot2.locator('.sb-card').nth(2).getByRole('button', { name: 'Inspect' }).click();
    await inspector.getByRole('button', { name: 'Delete frame' }).click();
    await expect(page.getByRole('region', { name: 'Recovery' })).toBeVisible();

    // Summary now: 2 shots · 3 frames · 2 blank · 0 empty shots
    await expect(page.locator('.sb-view:visible .sb-summary')).toContainText('2 shots · 3 frames · 2 blank · 0 empty shots');

    // PDF modal agrees on active counts and shows Include recovery option.
    await page.locator('.sb-view:visible').getByRole('button', { name: 'Export PDF' }).click();
    const pdfDialog = page.getByRole('dialog', { name: 'Export storyboard PDF' });
    await expect(pdfDialog).toContainText('Ready to export 2 shots and 3 active frames.');
    await pdfDialog.getByLabel(/Include recovery items \(1\)/).check();
    await expect(pdfDialog).toContainText('Plus 1 recovery frame.');
    const dlPdf = page.waitForEvent('download');
    await pdfDialog.getByRole('button', { name: 'Download PDF' }).click();
    const pdfFile = await dlPdf;
    const pdfChunks: Buffer[] = [];
    for await (const c of (await pdfFile.createReadStream())!) pdfChunks.push(Buffer.from(c));
    const parsedPdf = await PDFDocument.load(Buffer.concat(pdfChunks));
    expect(parsedPdf.getPageCount()).toBeGreaterThanOrEqual(1);

    // Export production package (ZIP).
    const dlZip = page.waitForEvent('download');
    await page.locator('.sb-view:visible').getByRole('button', { name: 'Export package' }).click();
    const zipFile = await dlZip;
    expect(zipFile.suggestedFilename()).toContain('.inkwell-production.zip');
    const zipChunks: Buffer[] = [];
    for await (const c of (await zipFile.createReadStream())!) zipChunks.push(Buffer.from(c));
    expect(Buffer.concat(zipChunks).subarray(0, 2).toString('utf8')).toBe('PK');

    // Share via UI button "Manage share links" -> verify disclosure & create link -> verify public DTO agrees with summary counts!
    await expect.poll(async () => {
      const res = await page.request.get(`/api/docs/${docId}/storyboard/pdf`);
      return res.ok();
    }).toBe(true);
    await page.locator('.sb-view:visible').getByRole('button', { name: 'Manage share links' }).click();
    const shareDialog = page.getByRole('dialog', { name: /Share/i });
    await expect(shareDialog).toBeVisible();
    await expect(shareDialog).toContainText('does not include script text, shot notes, shot reference images or recovery items');
    await shareDialog.getByRole('button', { name: /Create view-only link/i }).click();
    const shareInput = shareDialog.locator('input[readonly]').first();
    await expect(shareInput).toBeVisible({ timeout: 10_000 });
    const shareUrl = await shareInput.inputValue();
    expect(shareUrl).toContain('/share/');
    await shareDialog.getByRole('button', { name: 'Close', exact: true }).first().click();

    const guest = await browser.newContext();
    try {
      const gp = await guest.newPage();
      await gp.goto(shareUrl);
      await expect(gp.getByRole('heading', { name: 'Director Cut Boards' })).toBeVisible();
      await expect(gp.getByText('2 shots · 3 frames · 2 blank')).toBeVisible();
      const token = shareUrl.split('/').at(-1)!;
      const { data: dto } = await (await gp.request.get('/api/public/share/' + token)).json();
      expect(dto.shotCount).toBe(2);
      expect(dto.frameCount).toBe(3);
      expect(dto.blankFrameCount).toBe(2);
      expect(dto.imageFrameCount).toBe(1);
      expect(dto.emptyShotCount).toBe(0);
    } finally {
      await guest.close();
    }

    // Follow selection in split pane: Shot list (left) + Storyboard (right).
    await page.getByRole('button', { name: 'Split right' }).click();
    await page.locator('.leaf').nth(0).getByRole('button', { name: 'Open shot list' }).click();
    await expect(page.locator('.leaf').nth(0).getByRole('heading', { name: 'Shot list' })).toBeVisible();
    const rightPane = page.locator('.leaf').nth(1);
    await expect(rightPane.getByLabel('Follow selection')).not.toBeChecked();
    await rightPane.getByLabel('Follow selection').check();
    await page.locator('.leaf').nth(0).getByRole('button', { name: '1-1 Master' }).click();
    await expect(rightPane.locator('article.sb-group.sb-group-active')).toContainText('1-1 Master');
    await page.locator('.leaf').nth(0).getByRole('button', { name: '2-1 Close up' }).click();
    await expect(rightPane.locator('article.sb-group.sb-group-active')).toContainText('2-1 Close up');

    expect(projectId).toBeTruthy();
  });

  test('SB5 distinct frame states: empty shot, blank, pending upload (card vs inspector & preview), upload failure + retry, missing 404 image, recovery', async ({ page }) => {
    await shotProject(page);
    await createShot(page, 'State Shot');
    await page.getByRole('button', { name: 'Open script' }).click();
    await createShot(page, 'Empty Shot', 'car leaves');
    await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();

    const stateGroup = page.locator('.sb-view:visible article.sb-group').filter({ hasText: '1-1 State Shot' });
    const emptyGroup = page.locator('.sb-view:visible article.sb-group').filter({ hasText: '2-1 Empty Shot' });
    const inspector = page.locator('.sb-view:visible').getByRole('region', { name: 'Frame inspector' });

    // 1. Empty shot state.
    await expect(emptyGroup.locator('.sb-empty-shot')).toContainText('Empty shot — no frames yet.');

    // 2. Blank frame state.
    await stateGroup.getByRole('button', { name: 'Add blank frame' }).click();
    await expect(stateGroup.locator('.sb-card .sb-blank')).toHaveText('Blank frame');
    await expect(inspector.locator('.sb-blank')).toHaveText('Blank frame');

    // 3. Upload failure -> shows Upload failed + Retry + Cancel upload -> Retry succeeds!
    let allowUpload = false;
    let failedPostCount = 0;
    await page.route('**/production-media', async route => {
      if (route.request().method() === 'POST' && !allowUpload) {
        failedPostCount++;
        return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Storage temporarily down' }) });
      }
      return route.continue();
    });
    const blue = await pngBuffer('#2980b9');
    await stateGroup.getByLabel('Add image frame to 1-1').setInputFiles({ name: 'blue-fail.png', mimeType: 'image/png', buffer: blue });
    await expect(stateGroup.locator('.sb-card').nth(1).locator('.sb-badge')).toHaveText('Upload failed', { timeout: 15_000 });
    await expect(inspector.locator('.sb-upload-box')).toContainText('Storage temporarily down');
    allowUpload = true;
    await inspector.locator('.sb-upload-box').getByRole('button', { name: 'Retry' }).click();
    await expect(inspector.locator('img.sb-image[src^="/api/"]')).toBeVisible({ timeout: 25_000 });
    await inspector.getByLabel('Image description (alt text)').fill('Blue storyboard panel');
    await page.unroute('**/production-media');
    expect(failedPostCount).toBeGreaterThanOrEqual(1);

    // 4. Missing asset 404 -> shows "Image unavailable" + alt text (distinct from "Blank frame") across grid, inspector, preview!
    const imgSrc = await inspector.locator('img.sb-image[src^="/api/"]').getAttribute('src');
    const assetId = imgSrc!.split('/').at(-1)!.split('?')[0];
    await page.route(`**/production-media/${assetId}*`, route => route.fulfill({ status: 404, body: 'not found' }));
    await page.reload();
    await expect(page.locator('.sb-view:visible h1')).toBeVisible();
    await expect(stateGroup.locator('.sb-card').nth(1).locator('.sb-missing')).toContainText('Image unavailable');
    await expect(stateGroup.locator('.sb-card').nth(1).locator('.sb-missing')).toContainText('Blue storyboard panel');
    await stateGroup.locator('.sb-card').nth(1).getByRole('button', { name: 'Inspect' }).click();
    await expect(inspector.locator('.sb-missing')).toContainText('Image unavailable');
    await inspector.getByRole('button', { name: 'Preview', exact: true }).click();
    const preview = page.getByRole('dialog', { name: /Preview/ });
    await expect(preview.locator('.sb-missing')).toContainText('Image unavailable');
    await preview.getByRole('button', { name: 'Close', exact: true }).last().click();
    await page.unroute(`**/production-media/${assetId}*`);

    // 5. Pending offline upload: card shows local preview + Pending upload, AND inspector & preview must NOT mislabel it as "Blank frame"!
    await page.context().setOffline(true);
    try {
      const green = await pngBuffer('#27ae60');
      await stateGroup.getByLabel('Add image frame to 1-1').setInputFiles({ name: 'offline-green.png', mimeType: 'image/png', buffer: green });
      const pendingCard = stateGroup.locator('.sb-card').nth(2);
      await expect(pendingCard.locator('.sb-badge')).toHaveText('Pending upload', { timeout: 10_000 });
      await expect(pendingCard.locator('img.sb-image[src^="blob:"]')).toBeVisible();

      await page.screenshot({ path: `${OUT}/qa-sb1c-pending-upload.png`, fullPage: true });

      expect.soft(
        await inspector.locator('.sb-frame-media').first().locator('.sb-blank').count(),
        'SB5: Frame inspector main media box mislabels a frame with a pending upload as "Blank frame"',
      ).toBe(0);

      await inspector.getByRole('button', { name: 'Preview', exact: true }).click();
      const pendingPreview = page.getByRole('dialog', { name: /Preview/ });
      await expect(pendingPreview).toBeVisible();
      await page.screenshot({ path: `${OUT}/qa-sb1c-pending-preview.png` });
      expect.soft(
        await pendingPreview.locator('.sb-blank').count(),
        'SB5: Preview modal mislabels a frame with a pending upload as "Blank frame" with no upload indicator',
      ).toBe(0);
      await pendingPreview.getByRole('button', { name: 'Close', exact: true }).last().click();
    } finally {
      await page.context().setOffline(false);
    }
  });

  test('SB6 Module 2 review flags appear on storyboard group, inspector, preview, and clear via Shot inspector without modifying captions', async ({ page }) => {
    await shotProject(page);
    await createShot(page, 'Flagged Master');
    await page.getByRole('button', { name: 'Open script' }).click();
    await createShot(page, 'Clean Close Up', 'car leaves');

    // Add frame with caption & alt text to shot 1-1.
    await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
    const flaggedGroup = page.locator('.sb-view:visible article.sb-group').filter({ hasText: '1-1 Flagged Master' });
    await flaggedGroup.getByRole('button', { name: 'Add blank frame' }).click();
    const inspector = page.locator('.sb-view:visible').getByRole('region', { name: 'Frame inspector' });
    await inspector.getByLabel('Caption', { exact: true }).fill('Preserved director caption');
    await inspector.getByLabel('Image description (alt text)').fill('Preserved alt');

    // Edit anchored script line so shot 1-1 becomes flagged "Needs review".
    await page.getByRole('button', { name: 'Open script' }).click();
    const actionLine = page.locator('.pm-script:visible .el').filter({ hasText: 'private action' });
    await actionLine.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' with revised blocking');
    await expect(page.getByText('Saved & synced')).toBeVisible();

    // Return to Storyboard via pane tab.
    await page.locator('.leaf').getByRole('tab', { name: /Storyboard/ }).click();
    await expect(flaggedGroup.locator('.sb-badge')).toContainText('Needs review');
    await expect(flaggedGroup.getByRole('button', { name: 'Review in shot inspector' })).toBeVisible();
    await expect(inspector).toContainText('Shot needs review');
    await expect(inspector.getByLabel('Caption', { exact: true })).toHaveValue('Preserved director caption');

    // Preview modal shows Needs review badge/text.
    await inspector.getByRole('button', { name: 'Preview', exact: true }).click();
    const preview = page.getByRole('dialog', { name: /Preview/ });
    await expect(preview).toContainText('Needs review');
    await preview.getByRole('button', { name: 'Close', exact: true }).last().click();

    // Needs review filter isolates only the flagged shot.
    const needsReviewCheckbox = page.locator('.sb-filters:visible').getByLabel('Needs review');
    await needsReviewCheckbox.check();
    await expect(page.locator('.sb-view:visible article.sb-group')).toHaveCount(1);
    await expect(flaggedGroup).toBeVisible();
    await needsReviewCheckbox.uncheck();

    // Click "Review in shot inspector" -> mark reviewed -> return to Storyboard -> flag clears, caption untouched!
    await flaggedGroup.getByRole('button', { name: 'Review in shot inspector' }).click();
    const shotInspector = page.getByRole('region', { name: 'Shot inspector' });
    await expect(shotInspector).toBeVisible();
    await shotInspector.getByRole('button', { name: /Mark reviewed/i }).click();
    await shotInspector.getByRole('button', { name: 'Storyboard', exact: true }).click();
    await expect(flaggedGroup.locator('.sb-badge')).toHaveCount(0);
    await expect(inspector.getByLabel('Caption', { exact: true })).toHaveValue('Preserved director caption');
    await expect(inspector.getByLabel('Image description (alt text)')).toHaveValue('Preserved alt');
  });
});
