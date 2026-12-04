import { execFileSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { createShot, shotProject } from './fixtures/shots';

const panel = (page: Page) => page.locator('[role="tabpanel"]:visible');
const inspector = (page: Page) => panel(page).getByRole('region', { name: 'Frame inspector' });
const captions = (page: Page) => panel(page).locator('article.sb-group .sb-card-caption');
const recovery = (page: Page) => panel(page).getByRole('region', { name: 'Recovery' });
const address = (project: string, doc: string) => `/p/${project}/d/${doc}`;

async function openBoard(page: Page, project: string, doc: string) {
  await page.goto(address(project, doc));
  await page.getByRole('button', { name: 'Storyboard', exact: true }).click();
}

async function useShotInspectorBoard(page: Page) {
  await page.getByRole('region', { name: 'Shot inspector' })
    .getByRole('button', { name: 'Storyboard', exact: true }).click();
}

const formats = [
  { route: 'json', name: 'Source.json', mimeType: 'application/json' },
  { route: 'fdx', name: 'Source.fdx', mimeType: 'application/xml' },
  { route: 'production-package', name: 'Source.inkwell-production.zip', mimeType: 'application/zip' },
];

async function exportFile(page: Page, doc: string, format = formats[0]) {
  const response = await page.request.get(`/api/docs/${doc}/export/${format.route}`);
  expect(response.ok(), await response.text()).toBe(true);
  return { name: format.name, mimeType: format.mimeType, buffer: await response.body() };
}

for (const format of formats) {
  test(`${format.route}: live order and bytes survive new-script import, repeat merge and duplication`, async ({ page }, info) => {
    test.setTimeout(120_000);
    const { docId } = await shotProject(page);
    await createShot(page, 'Order probe');
    await useShotInspectorBoard(page);
    const group = page.locator('article.sb-group');
    for (const caption of ['First', 'Delete me', 'Last']) {
      await group.getByRole('button', { name: 'Add blank frame' }).click();
      await inspector(page).getByLabel('Caption', { exact: true }).fill(caption);
    }
    await group.locator('.sb-card').nth(1).getByRole('button', { name: 'Inspect' }).click();
    await inspector(page).getByRole('button', { name: 'Delete frame' }).click();
    const png = await sharp({ create: { width: 72, height: 120, channels: 3, background: '#167866' } }).png().toBuffer();
    await group.getByLabel('Add image frame to 1-1').setInputFiles({ name: 'art.png', mimeType: 'image/png', buffer: png });
    await expect(inspector(page).locator('img[src^="/api/"]')).toBeVisible();
    await inspector(page).getByLabel('Caption', { exact: true }).fill('Middle with art');
    await inspector(page).getByLabel('Image description (alt text)').fill('Tall teal panel');
    await inspector(page).getByRole('button', { name: 'Move earlier' }).click();
    const sequence = ['First', 'Middle with art', 'Last'];
    await expect(captions(page)).toHaveText(sequence);
    await expect(page.getByText('Saved & synced')).toBeVisible();
    const originalSrc = await group.locator('img[alt="Tall teal panel"]').getAttribute('src');
    const originalImage = await page.request.get(originalSrc!.replace('variant=thumb', 'variant=full'));
    expect(originalImage.ok()).toBe(true);
    const originalBytes = await originalImage.body();
    if (format.route === 'json') {
      await page.evaluate(() => window.dispatchEvent(new Event('beforeunload')));
      const assetId = new URL(originalSrc!, page.url()).pathname.split('/').at(-1);
      await expect.poll(() => page.evaluate(async ({ docId, assetId }) => {
        type Backup = {
          docId: string;
          incomplete?: string;
          script?: { meta?: { inkwellAssets?: Record<string, { assets: { id: string; data: string }[] }> } };
        };
        return new Promise<string | undefined>(resolve => {
          const request = indexedDB.open('inkwell-local-backups', 1);
          request.onupgradeneeded = () => {
            if (!request.result.objectStoreNames.contains('backups')) {
              request.result.createObjectStore('backups', { keyPath: 'key' });
            }
          };
          request.onerror = () => resolve(undefined);
          request.onsuccess = () => {
            const database = request.result;
            const query = database.transaction('backups', 'readonly').objectStore('backups').getAll();
            query.onerror = () => { database.close(); resolve(undefined); };
            query.onsuccess = () => {
              const assets = (query.result as Backup[])
                .filter(item => item.docId === docId && !item.incomplete)
                .flatMap(item => Object.values(item.script?.meta?.inkwellAssets ?? {}).flatMap(store => store.assets));
              database.close();
              resolve(assets.find(asset => asset.id === assetId)?.data);
            };
          };
        });
      }, { docId, assetId }), { timeout: 25_000 }).toBe(originalBytes.toString('base64'));
    }
    const file = await exportFile(page, docId, format);
    const targetResponse = await page.request.post('/api/projects', { data: { name: 'Import order probe' } });
    expect(targetResponse.ok()).toBe(true);
    const { project: target } = await targetResponse.json();
    const imported = await page.request.post(`/api/projects/${target.id}/import`, { multipart: { file } });
    expect(imported.ok(), await imported.text()).toBe(true);
    const { document: importedDoc } = await imported.json();

    async function assertBoard(project: string, doc: string, expected: string[]) {
      await openBoard(page, project, doc);
      await expect(captions(page)).toHaveText(expected);
      await expect(recovery(page)).toContainText('Delete me');
      const src = await panel(page).locator('article.sb-group img[alt="Tall teal panel"]').getAttribute('src');
      expect(src).toContain(`/api/projects/${project}/production-media/`);
      const response = await page.request.get(src!.replace('variant=thumb', 'variant=full'));
      expect(response.ok()).toBe(true);
      expect(await response.body()).toEqual(originalBytes);
    }

    await assertBoard(target.id, importedDoc.id, sequence);
    await panel(page).locator('article.sb-group .sb-card').first().getByRole('button', { name: 'Inspect' }).click();
    await inspector(page).getByLabel('Caption', { exact: true }).fill('First edited locally');
    await inspector(page).getByRole('button', { name: 'Move later' }).click();
    const edited = ['Middle with art', 'First edited locally', 'Last'];
    await expect(captions(page)).toHaveText(edited);
    await expect(page.getByText('Saved & synced')).toBeVisible();
    const duplicate = await page.request.post(`/api/projects/${target.id}/duplicate`, { data: { name: 'Order copy' } });
    expect(duplicate.ok(), await duplicate.text()).toBe(true);
    const { project: copy } = await duplicate.json();
    const copyDoc = copy.documents.find((doc: { kind: string; name: string }) => doc.kind === 'script' && doc.name === importedDoc.name);
    for (const [project, doc] of [[target.id, importedDoc.id], [copy.id, copyDoc.id]]) {
      await assertBoard(project, doc, edited);
      for (let i = 0; i < 2; i++) {
        const merge = await page.request.post(`/api/docs/${doc}/import?mode=merge`, { multipart: { file } });
        expect(merge.ok(), await merge.text()).toBe(true);
        await assertBoard(project, doc, edited);
      }
    }
    await page.screenshot({ path: info.outputPath('qa-sb2a-imported-order.png'), fullPage: true });
  });
}

test('recovery with only peer-authored text survives a JSON restore and can be reassigned', async ({ page, browser }, info) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Recovery owner');
  await useShotInspectorBoard(page);
  const peerContext = await browser.newContext({ storageState: await page.context().storageState() });
  try {
    const peer = await peerContext.newPage();
    await openBoard(peer, projectId, docId);
    await page.getByRole('button', { name: 'Add blank frame' }).click();
    await peer.locator('article.sb-group').getByRole('button', { name: 'Inspect' }).click();
    const caption = 'Peer caption survives creator undo';
    await inspector(peer).getByLabel('Caption', { exact: true }).fill(caption);
    await inspector(peer).getByLabel('Image description (alt text)').fill('Peer image description');
    await expect(captions(page)).toHaveText([caption]);
    await page.getByRole('heading', { name: 'Coverage storyboard', level: 1 }).click();
    await page.keyboard.press('Control+z');
    await expect(recovery(peer)).toContainText(caption);
    await peer.screenshot({ path: info.outputPath('qa-sb2a-text-only-recovery.png'), fullPage: true });
    await expect(peer.getByText('Saved & synced')).toBeVisible();

    const activePdf = await peer.request.get(`/api/docs/${docId}/storyboard/pdf`);
    const recoveryPdf = await peer.request.get(`/api/docs/${docId}/storyboard/pdf?recovery=true`);
    expect(activePdf.ok()).toBe(true);
    expect(recoveryPdf.ok()).toBe(true);
    const extract = (buffer: Buffer) => execFileSync('pdftotext', ['-raw', '-', '-'], { input: buffer, encoding: 'utf8' });
    expect(extract(await activePdf.body())).not.toContain(caption);
    const recoveryText = extract(await recoveryPdf.body());
    expect(recoveryText).toContain(caption);
    expect(recoveryText).not.toContain('Frame 0');
    expect.soft(recoveryText).toContain('1 shot /');

    await peer.getByRole('button', { name: 'Export PDF' }).click();
    const pdfDialog = peer.getByRole('dialog', { name: 'Export storyboard PDF' });
    await expect(pdfDialog).toContainText('1 shot and 0 active frames');
    await pdfDialog.getByLabel('Include recovery items (1)').check();
    const download = peer.waitForEvent('download');
    await pdfDialog.getByRole('button', { name: 'Download PDF' }).click();
    const pdf = info.outputPath('qa-sb2a-text-only-recovery.pdf');
    await (await download).saveAs(pdf);
    const browserText = execFileSync('pdftotext', ['-raw', pdf, '-'], { encoding: 'utf8' });
    expect(browserText).toContain(caption);
    expect(browserText).not.toContain('Frame 0');
    expect.soft(browserText).toContain('1 shot /');

    const file = await exportFile(peer, docId);
    const restored = await peer.request.post(`/api/docs/${docId}/import?mode=restore`, { multipart: { file } });
    expect(restored.ok(), await restored.text()).toBe(true);
    await openBoard(peer, projectId, docId);
    await expect(recovery(peer)).toContainText(caption);
    await recovery(peer).getByRole('button', { name: 'Move to shot' }).click();
    const dialog = peer.getByRole('dialog', { name: 'Move frame to shot' });
    await dialog.getByRole('radio', { name: /Recovery owner/ }).check();
    await dialog.getByRole('button', { name: 'Move frame' }).click();
    await expect(captions(peer)).toHaveText([caption]);
    await expect(inspector(peer).getByLabel('Image description (alt text)')).toHaveValue('Peer image description');
  } finally {
    await peerContext.close();
  }
});

test('a self-restore preserves provenance for subsequent merges of the original file', async ({ page }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Provenance owner');
  await useShotInspectorBoard(page);
  await page.getByRole('button', { name: 'Add blank frame' }).click();
  await inspector(page).getByLabel('Caption', { exact: true }).fill('Original caption');
  await expect(page.getByText('Saved & synced')).toBeVisible();
  const original = await exportFile(page, docId);
  const imported = await page.request.post(`/api/projects/${projectId}/import`, { multipart: { file: original } });
  expect(imported.ok(), await imported.text()).toBe(true);
  const { document: copied } = await imported.json();
  await openBoard(page, projectId, copied.id);
  await expect(captions(page)).toHaveText(['Original caption']);
  await panel(page).locator('article.sb-group').getByRole('button', { name: 'Inspect' }).click();
  await inspector(page).getByLabel('Caption', { exact: true }).fill('Edited caption');
  await expect(page.getByText('Saved & synced')).toBeVisible();
  const backup = await exportFile(page, copied.id);
  const restore = await page.request.post(`/api/docs/${copied.id}/import?mode=restore`, { multipart: { file: backup } });
  expect(restore.ok(), await restore.text()).toBe(true);
  await openBoard(page, projectId, copied.id);
  await expect(captions(page)).toHaveText(['Edited caption']);
  const merge = await page.request.post(`/api/docs/${copied.id}/import?mode=merge`, { multipart: { file: original } });
  expect(merge.ok(), await merge.text()).toBe(true);
  await openBoard(page, projectId, copied.id);
  await expect(captions(page)).toHaveText(['Edited caption']);
});

test('browser PDF distinguishes a pending image from a genuinely blank frame', async ({ page }, info) => {
  await shotProject(page);
  await createShot(page, 'Two image states');
  await useShotInspectorBoard(page);
  const group = page.locator('article.sb-group');
  await group.getByRole('button', { name: 'Add blank frame' }).click();
  await inspector(page).getByLabel('Caption', { exact: true }).fill('Intentional blank panel');
  let releaseUpload!: () => void;
  const heldUpload = new Promise<void>(resolve => { releaseUpload = resolve; });
  await page.route('**/production-media', async route => {
    if (route.request().method() === 'POST') await heldUpload;
    await route.continue();
  });
  try {
    const png = await sharp({ create: { width: 48, height: 27, channels: 3, background: 'navy' } }).png().toBuffer();
    await group.getByLabel('Add image frame to 1-1').setInputFiles({ name: 'pending.png', mimeType: 'image/png', buffer: png });
    await inspector(page).getByLabel('Caption', { exact: true }).fill('Image upload in progress');
    await expect(group.locator('.sb-card').first()).toContainText('Blank frame');
    await expect(group.locator('.sb-card').nth(1)).toContainText(/Uploading|Pending upload/);
    await page.screenshot({ path: info.outputPath('qa-sb2a-pending-vs-blank.png'), fullPage: true });
    await page.getByRole('button', { name: 'Export PDF' }).click();
    const dialog = page.getByRole('dialog', { name: 'Export storyboard PDF' });
    const download = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Download PDF' }).click();
    const pdf = info.outputPath('qa-sb2a-pending.pdf');
    await (await download).saveAs(pdf);
    const text = execFileSync('pdftotext', ['-raw', pdf, '-'], { encoding: 'utf8' });
    expect(text).toContain('Intentional blank panel');
    expect(text).toContain('Image upload in progress');
    expect(text).toMatch(/pending upload|upload pending|uploading/i);
    expect(text.match(/Blank frame/g)).toHaveLength(1);
  } finally {
    releaseUpload();
  }
});

test('app, share view, server PDF and browser PDF agree on counts, order, empty shots, deleted exclusion and SB6 flags', async ({ page, browser }, info) => {
  test.setTimeout(90_000);
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Flagged shot');
  await page.getByRole('button', { name: 'Open script' }).click();
  await createShot(page, 'Empty coverage', 'A car leaves.');
  await useShotInspectorBoard(page);

  const flaggedGroup = panel(page).locator('article.sb-group').filter({ hasText: '1-1 Flagged shot' });
  const png = await sharp({ create: { width: 96, height: 54, channels: 3, background: '#2e6f40' } }).png().toBuffer();
  await flaggedGroup.getByLabel('Add image frame to 1-1').setInputFiles({ name: 'green.png', mimeType: 'image/png', buffer: png });
  await expect(inspector(page).locator('img[src^="/api/"]')).toBeVisible({ timeout: 20_000 });
  await inspector(page).getByLabel('Caption', { exact: true }).fill('Hero panel untouched');
  await inspector(page).getByLabel('Image description (alt text)').fill('Green widescreen panel');

  await flaggedGroup.getByRole('button', { name: 'Add blank frame' }).click();
  await inspector(page).getByLabel('Caption', { exact: true }).fill('Second blank panel');

  await flaggedGroup.getByRole('button', { name: 'Add blank frame' }).click();
  await inspector(page).getByLabel('Caption', { exact: true }).fill('Deleted recovery panel');
  await inspector(page).getByRole('button', { name: 'Delete frame' }).click();

  // Trigger a Module 2 flag by editing the anchored line in the script.
  await panel(page).getByRole('button', { name: 'Open script' }).click();
  const line = page.locator('.pm-script:visible .el').filter({ hasText: 'private action' });
  await line.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Revised.');
  await expect(page.getByText('Saved & synced')).toBeVisible();

  await page.getByRole('tab', { name: /^Storyboard:/ }).click();
  await expect(flaggedGroup).toContainText(/Needs review/i);
  await expect(captions(page)).toHaveText(['Hero panel untouched', 'Second blank panel']);
  await expect(panel(page).getByRole('status').first()).toContainText('2 shots · 2 frames · 1 blank · 1 empty shot');
  await page.screenshot({ path: info.outputPath('qa-sb2a-agreement-app.png'), fullPage: true });

  // Server PDF check.
  const serverPdfRes = await page.request.get(`/api/docs/${docId}/storyboard/pdf`);
  expect(serverPdfRes.ok()).toBe(true);
  const serverPdfText = execFileSync('pdftotext', ['-raw', '-', '-'], { input: await serverPdfRes.body(), encoding: 'utf8' });
  expect(serverPdfText).toContain('2 shots / 2 frames / 1 blank / 1 empty shot');
  expect(serverPdfText).toContain('Needs review');
  expect(serverPdfText).toContain('Hero panel untouched');
  expect(serverPdfText).toContain('Second blank panel');
  expect(serverPdfText).toContain('No frames yet');
  expect(serverPdfText).not.toContain('Deleted recovery panel');
  expect(serverPdfText.indexOf('Hero panel untouched')).toBeLessThan(serverPdfText.indexOf('Second blank panel'));

  // Browser PDF check.
  await panel(page).getByRole('button', { name: 'Export PDF' }).click();
  const pdfDialog = page.getByRole('dialog', { name: 'Export storyboard PDF' });
  await expect(pdfDialog).toContainText('2 shots and 2 active frames');
  const download = page.waitForEvent('download');
  await pdfDialog.getByRole('button', { name: 'Download PDF' }).click();
  const browserPdfPath = info.outputPath('qa-sb2a-agreement-browser.pdf');
  await (await download).saveAs(browserPdfPath);
  const browserPdfText = execFileSync('pdftotext', ['-raw', browserPdfPath, '-'], { encoding: 'utf8' });
  expect(browserPdfText).toContain('2 shots / 2 frames / 1 blank / 1 empty shot');
  expect(browserPdfText).toContain('Needs review');
  expect(browserPdfText).toContain('Hero panel untouched');
  expect(browserPdfText).toContain('Second blank panel');
  expect(browserPdfText).not.toContain('Deleted recovery panel');
  expect(browserPdfText.indexOf('Hero panel untouched')).toBeLessThan(browserPdfText.indexOf('Second blank panel'));

  // Share view check (logged-out guest).
  const shareRes = await page.request.post(`/api/projects/${projectId}/share-links`, { data: { kind: 'storyboard', docId } });
  expect(shareRes.ok(), await shareRes.text()).toBe(true);
  const { link } = await shareRes.json();
  const guest = await browser.newContext();
  try {
    const shared = await guest.newPage();
    await shared.goto(`/share/${link.token}`);
    await expect(shared.getByText('2 shots · 2 frames · 1 blank · 1 empty shot')).toBeVisible();
    await expect(shared.getByText('Needs review')).toBeVisible();
    await expect(shared.locator('.sb-shared-frame figcaption')).toHaveText(['Hero panel untouched', 'Second blank panel']);
    await expect(shared.locator('.sb-shared-frame img[alt="Green widescreen panel"]')).toBeVisible();
    await expect(shared.getByText('Empty shot — no frames')).toBeVisible();
    await expect(shared.getByText('Deleted recovery panel')).toHaveCount(0);
    await shared.screenshot({ path: info.outputPath('qa-sb2a-agreement-share.png'), fullPage: true });
  } finally {
    await guest.close();
  }
});
