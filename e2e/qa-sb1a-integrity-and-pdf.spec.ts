import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import sharp from 'sharp';
import { createShot, shotProject } from './fixtures/shots';

const outDir = process.env.E2E_OUT || 'test-results/qa-sb1a-out';

async function pngBuffer(color: string, width: number, height: number) {
  return sharp({ create: { width, height, channels: 3, background: color } }).png().toBuffer();
}

function extractPdfText(bytes: Uint8Array): string {
  return execFileSync('pdftotext', ['-raw', '-', '-'], { input: Buffer.from(bytes), encoding: 'utf8' });
}

test.describe('qa-sb1a E2E: integrity, flags, share & PDF agreement, missing images, ordering collision', () => {
  test('SB1/SB4/SB6/SB9: shot duplicate, inherited flags, app/share/browser-PDF/server-PDF agreement, CJK/Emoji/RTL, aspect ratios, missing-image Retry & Placeholders', async ({ page, browser }) => {
    mkdirSync(outDir, { recursive: true });
    const { projectId, docId } = await shotProject(page);

    // Create 2 shots on Scene 1 and Scene 2
    await createShot(page, 'Opening Wide');
    await page.getByRole('button', { name: 'Open script' }).click();
    await createShot(page, 'Empty Coverage', 'car leaves');

    // Open Storyboard
    await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
    // builder: wait for the Storyboard heading instead of the persistent workspace heading.
    await expect(page.locator('.sb-view:visible').getByRole('heading', { level: 1 })).toBeVisible();

    const shot1Group = page.locator('article.sb-group').filter({ hasText: '1-1 Opening Wide' });
    const inspector = page.getByRole('region', { name: 'Frame inspector' });

    // Frame 1: Wide 6:1 red image with CJK + Emoji + RTL + long continuation caption
    const wideRed = await pngBuffer('#cc2222', 240, 40);
    await shot1Group.getByLabel('Add image frame to 1-1').setInputFiles({
      name: 'wide-panorama.png',
      mimeType: 'image/png',
      buffer: wideRed,
    });
    await expect(inspector.locator('img.sb-image[src^="/api/"]')).toBeVisible({ timeout: 25_000 });
    const cjkCaption = '日本語テスト 中文测试 한국어 🎬 مرحبا بالعالم שלום ' + 'Continuation word '.repeat(35);
    await inspector.getByLabel('Caption', { exact: true }).fill(cjkCaption);
    await inspector.getByLabel('Image description (alt text)').fill('Wide 6:1 panorama');

    // Frame 2: Tall 1:6 blue image
    const tallBlue = await pngBuffer('#2244cc', 40, 240);
    await shot1Group.getByLabel('Add image frame to 1-1').setInputFiles({
      name: 'tall-portrait.png',
      mimeType: 'image/png',
      buffer: tallBlue,
    });
    await expect(shot1Group.locator('.sb-card')).toHaveCount(2, { timeout: 25_000 });
    await expect(inspector.locator('img.sb-image[src^="/api/"]')).toBeVisible({ timeout: 25_000 });
    await inspector.getByLabel('Caption', { exact: true }).fill('Tall portrait frame');
    await inspector.getByLabel('Image description (alt text)').fill('Tall 1:6 portrait alt');

    // Frame 3: Blank frame
    await shot1Group.getByRole('button', { name: 'Add blank frame' }).click();
    await expect(shot1Group.locator('.sb-card')).toHaveCount(3);
    await inspector.getByLabel('Caption', { exact: true }).fill('Blank placeholder frame');

    // Frame 4: Deleted frame (moves to Recovery)
    await shot1Group.getByRole('button', { name: 'Add blank frame' }).click();
    await expect(shot1Group.locator('.sb-card')).toHaveCount(4);
    await inspector.getByLabel('Caption', { exact: true }).fill('Deleted frame in recovery');
    await inspector.getByRole('button', { name: 'Delete frame' }).click();
    await expect(page.getByRole('region', { name: 'Recovery' })).toContainText('Deleted frame');

    // SB1: Duplicate Shot 1-1 in Shot List -> duplicated shot starts empty; all 3 live frames stay on 1-1!
    await page.getByRole('button', { name: 'Open shot list' }).click();
    await page.getByRole('button', { name: '1-1 Opening Wide' }).click();
    await page.getByRole('button', { name: 'Duplicate shot' }).click();

    // SB6: Substantive script edit raises Needs review flag on Shot 1-1 without mutating frame captions
    await page.getByRole('button', { name: 'Go to script' }).click();
    const editor = page.locator('.pm-script:visible');
    await editor.getByText('private action').click();
    await page.keyboard.type(' slowly');
    // Return to Storyboard
    await page.getByRole('tab', { name: 'Storyboard: Coverage' }).click();
    await expect(shot1Group).toContainText('Needs review');
    await expect(shot1Group.locator('.sb-card')).toHaveCount(3);
    const dupGroup = page.locator('article.sb-group').filter({ hasText: '1-2 Opening Wide' });
    await expect(dupGroup.locator('.sb-card')).toHaveCount(0);
    await expect(page.getByRole('status').filter({ hasText: 'empty shots' })).toContainText('3 shots · 3 frames · 1 blank · 2 empty shots');

    // Inspect Frame 1 to confirm caption & alt untouched after script edit
    await shot1Group.getByRole('button', { name: 'Inspect', exact: true }).first().click();
    await expect(inspector.getByLabel('Caption', { exact: true })).toHaveValue(cjkCaption);
    await expect(inspector.getByLabel('Image description (alt text)')).toHaveValue('Wide 6:1 panorama');

    // Screenshot of Storyboard with active frames, Needs review badge, empty duplicated shot, and Recovery
    await page.screenshot({ path: join(outDir, 'qa-sb1a-storyboard.png'), fullPage: true });

    // Create public Storyboard share link and verify App == Share counts & order
    const shareRes = await page.request.post(`/api/projects/${projectId}/share-links`, {
      data: { kind: 'storyboard', docId, label: 'QA Share' },
    });
    expect(shareRes.ok()).toBe(true);
    const { link } = (await shareRes.json()) as { link: { token: string; url: string } };
    const pubCtx = await browser.newContext();
    try {
      const pubPage = await pubCtx.newPage();
      await pubPage.goto(link.url);
      await expect(pubPage.locator('body')).toContainText('3 shots');
      await expect(pubPage.locator('body')).toContainText('3 frames');
      await expect(pubPage.locator('body')).toContainText('Tall portrait frame');
      await expect(pubPage.locator('body')).toContainText('Blank placeholder frame');
      await expect(pubPage.locator('body')).not.toContainText('Deleted frame in recovery');
      await pubPage.screenshot({ path: join(outDir, 'qa-sb1a-share.png'), fullPage: true });
    } finally {
      await pubCtx.close();
    }

    // Export Browser PDF (happy path): verify counts, order, CJK, continuation page, and render pages to PNG
    await page.getByRole('button', { name: 'Export PDF' }).click();
    const pdfModal = page.getByRole('dialog', { name: 'Export storyboard PDF' });
    await expect(pdfModal).toBeVisible();
    const [dl] = await Promise.all([
      page.waitForEvent('download'),
      pdfModal.getByRole('button', { name: 'Download PDF' }).click(),
    ]);
    const pdfPath = join(outDir, 'qa-sb1a-browser.pdf');
    await dl.saveAs(pdfPath);
    const browserPdfBytes = new Uint8Array(readFileSync(pdfPath));
    const browserPdfText = extractPdfText(browserPdfBytes);
    expect(browserPdfText).toContain('3 shots / 3 frames / 1 blank / 2 empty shots');
    expect(browserPdfText).toContain('日本語テスト 中文测试 한국어');
    expect(browserPdfText).toContain('Caption continuations');
    expect(browserPdfText).not.toContain('Deleted frame in recovery');
    const p1 = browserPdfText.indexOf('日本語テスト');
    const p2 = browserPdfText.indexOf('Tall portrait frame');
    const p3 = browserPdfText.indexOf('Blank placeholder frame');
    expect(p1).toBeGreaterThan(-1);
    expect(p2).toBeGreaterThan(p1);
    expect(p3).toBeGreaterThan(p2);

    // Render PDF pages to PNG for visual inspection
    execFileSync('pdftoppm', ['-png', '-r', '130', pdfPath, join(outDir, 'qa-sb1a-pdf-page')]);

    // Compare against Server PDF for exact count/order agreement
    const srvPdfRes = await page.request.get(`/api/docs/${docId}/storyboard/pdf?layout=4&paper=a4`);
    expect(srvPdfRes.ok()).toBe(true);
    const srvPdfBytes = new Uint8Array(await srvPdfRes.body());
    writeFileSync(join(outDir, 'qa-sb1a-server.pdf'), srvPdfBytes);
    const srvPdfText = extractPdfText(srvPdfBytes);
    expect(srvPdfText).toContain('3 shots / 3 frames / 1 blank / 2 empty shots');
    expect(srvPdfText).toContain('日本語テスト 中文测试 한국어');
    expect(srvPdfText).not.toContain('Deleted frame in recovery');

    // Missing-image partial failure in Browser PDF modal -> Retry + Export with placeholders
    let failImages = true;
    await page.route('**/api/projects/*/production-media/*', route => {
      if (failImages) return route.fulfill({ status: 500, body: 'Injected failure' });
      return route.continue();
    });
    await page.getByRole('button', { name: 'Export PDF' }).click();
    await expect(pdfModal).toBeVisible();
    await pdfModal.getByRole('button', { name: 'Download PDF' }).click();
    await expect(pdfModal.getByRole('alert')).toContainText('could not be loaded');
    await expect(pdfModal.getByRole('button', { name: 'Retry' })).toBeVisible();
    await expect(pdfModal.getByRole('button', { name: 'Export with placeholders' })).toBeVisible();

    const [phDl] = await Promise.all([
      page.waitForEvent('download'),
      pdfModal.getByRole('button', { name: 'Export with placeholders' }).click(),
    ]);
    const phPath = join(outDir, 'qa-sb1a-placeholders.pdf');
    await phDl.saveAs(phPath);
    const phText = extractPdfText(new Uint8Array(readFileSync(phPath)));
    expect(phText).toContain('Unavailable image (Wide 6:1 panorama)');
    expect(phText).toContain('Unavailable image (Tall 1:6 portrait alt)');

    // Now test Retry after restoring media route
    await page.getByRole('button', { name: 'Export PDF' }).click();
    await pdfModal.getByRole('button', { name: 'Download PDF' }).click();
    await expect(pdfModal.getByRole('alert')).toContainText('could not be loaded');
    failImages = false;
    const [retryDl] = await Promise.all([
      page.waitForEvent('download'),
      pdfModal.getByRole('button', { name: 'Retry' }).click(),
    ]);
    const retryPath = join(outDir, 'qa-sb1a-retry.pdf');
    await retryDl.saveAs(retryPath);
    const retryText = extractPdfText(new Uint8Array(readFileSync(retryPath)));
    expect(retryText).not.toContain('Unavailable image');
  });

  test('SB3 BUG (UI): deleting a middle frame, moving a frame into its slot, and restoring it causes colliding positions that block Move later', async ({ page }) => {
    await shotProject(page);
    await createShot(page, 'Order Shot');
    await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
    const shot1Group = page.locator('article.sb-group').filter({ hasText: '1-1 Order Shot' });
    const inspector = page.getByRole('region', { name: 'Frame inspector' });

    // Create F1 ('a0'), F2 ('a1'), F4 ('a2')
    for (const cap of ['F1', 'F2', 'F4']) {
      await shot1Group.getByRole('button', { name: 'Add blank frame' }).click();
      await inspector.getByLabel('Caption', { exact: true }).fill(cap);
    }
    // Delete F2 ('a1')
    await shot1Group.locator('.sb-card').nth(1).getByRole('button', { name: 'Inspect' }).click();
    await expect(inspector.getByLabel('Caption', { exact: true })).toHaveValue('F2');
    await inspector.getByRole('button', { name: 'Delete frame' }).click();
    await expect(shot1Group.locator('.sb-card')).toHaveCount(2);

    // Add F3 ('a3') and Move earlier -> takes 'a1' (same position as deleted F2!)
    await shot1Group.getByRole('button', { name: 'Add blank frame' }).click();
    await inspector.getByLabel('Caption', { exact: true }).fill('F3');
    await inspector.getByRole('button', { name: 'Move earlier' }).click();
    await expect(shot1Group.locator('.sb-card').nth(1)).toContainText('F3');

    // Restore F2 from Recovery -> now F2 and F3 collide on position 'a1'!
    await page.getByRole('region', { name: 'Recovery' }).getByRole('button', { name: 'Restore frame' }).click();
    await expect(shot1Group.locator('.sb-card')).toHaveCount(4);

    // Select F1 (first card) and click Move later -> should succeed without "no room between these items" error!
    await shot1Group.locator('.sb-card').nth(0).getByRole('button', { name: 'Inspect' }).click();
    await expect(inspector.getByLabel('Caption', { exact: true })).toHaveValue('F1');
    await inspector.getByRole('button', { name: 'Move later' }).click();

    await expect(page.locator('p[role="alert"]')).toHaveCount(0);
    await expect(shot1Group.locator('.sb-card').nth(1)).toContainText('F1');
  });
});
