import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { createShot, shotProject } from './fixtures/shots';

test('media validates form shape, origin and dimensions and strips EXIF on both variants', async ({ page }, info) => {
  const { projectId, docId } = await shotProject(page);
  const endpoint = '/api/projects/' + projectId + '/production-media';
  const jpeg = await sharp({ create: { width: 16, height: 12, channels: 3, background: 'blue' } })
    .withMetadata({ orientation: 6 }).jpeg().toBuffer();
  expect((await sharp(jpeg).metadata()).exif).toBeDefined();
  const file = { name: 'photo.jpg', mimeType: 'image/jpeg', buffer: jpeg };
  const crossOrigin = await page.request.post(endpoint, {
    headers: { Origin: 'https://example.invalid' },
    multipart: { docId, file },
  });
  expect(crossOrigin.status()).toBe(403);

  const malformed = await page.request.post(endpoint, { multipart: { docId, file, caption: 'extra field' } });
  expect(malformed.status()).toBe(400);
  expect((await malformed.json()).error).toMatch(/one image file and one script ID/);

  const oversized = await sharp({ create: { width: 6000, height: 5500, channels: 3, background: 'blue' } }).png().toBuffer();
  const dimensions = await page.request.post(endpoint, { multipart: {
    docId, file: { name: 'large.png', mimeType: 'image/png', buffer: oversized },
  } });
  expect(dimensions.status()).toBe(422);
  expect((await dimensions.json()).error).toContain('32 megapixels');

  await createShot(page, 'Image orientation');
  await page.getByLabel('Add reference image').setInputFiles(file);
  const photo = page.locator('.shot-reference[src^="/api/"]');
  await expect(photo).toBeVisible();
  const [asset] = (await photo.getAttribute('src'))!.split('?');
  for (const variant of ['full', 'thumb']) {
    const response = await page.request.get(asset + '?variant=' + variant);
    expect(response.status()).toBe(200);
    const metadata = await sharp(await response.body()).metadata();
    expect(metadata).toMatchObject({ format: 'webp', width: 12, height: 16 });
    expect(metadata.exif).toBeUndefined();
    expect(metadata.orientation).toBeUndefined();
  }
  expect((await page.request.get(asset + '?variant=preview')).status()).toBe(404);
  await photo.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('image-inspector.png'), fullPage: true });
});

const quotaTest = test.extend<{ quotaPage: Page }>({
  quotaPage: async ({ browser }, use, info) => {
    const child = spawn(process.execPath, ['e2e/start-server.mjs'], {
      env: { ...process.env, HOST: '127.0.0.1', PORT: '0', DATA_DIR: info.outputPath('quota-data'),
        BACKUP_ENABLED: '0', PRODUCTION_MEDIA_QUOTA_BYTES: '4096' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const exited = once(child, 'exit');
    let output = '';
    child.stdout.on('data', chunk => { output += chunk.toString(); });
    child.stderr.on('data', chunk => { output += chunk.toString(); });
    const port = () => Number(output.match(/Inkwell listening on http:\/\/localhost:(\d+)/)?.[1] ?? 0);
    try {
      await expect.poll(port, { message: 'The isolated quota server must start', timeout: 15_000 }).toBeGreaterThan(0);
      const context = await browser.newContext({ baseURL: 'http://127.0.0.1:' + port() });
      try {
        await use(await context.newPage());
      } finally {
        await context.close();
      }
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await exited;
      await info.attach('quota-server.log', { body: output, contentType: 'text/plain' });
    }
  },
});

quotaTest('quota rejection leaves the shot and upload queue recoverable', async ({ quotaPage: page }, info) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Quota reference');
  const buffer = await sharp(randomBytes(128 * 128 * 3), { raw: { width: 128, height: 128, channels: 3 } }).png().toBuffer();
  const response = page.waitForResponse(result => result.url().endsWith('/production-media') && result.request().method() === 'POST');
  await page.getByLabel('Add reference image').setInputFiles({ name: 'large.png', mimeType: 'image/png', buffer });
  const rejected = await response;
  expect(rejected.status()).toBe(409);
  expect((await rejected.json()).error).toMatch(/image storage limit/);
  await expect(page.getByText('This project has reached its image storage limit.', { exact: false })).toBeVisible();
  const retry = page.getByRole('button', { name: 'Retry', exact: true });
  await expect(retry).toBeVisible();
  await expect(page.locator('.shot-reference[src^="/api/"]')).toHaveCount(0);
  await retry.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('quota-error.png'), fullPage: true });

  const small = await sharp({ create: { width: 16, height: 16, channels: 3, background: 'red' } }).png().toBuffer();
  const valid = await page.request.post('/api/projects/' + projectId + '/production-media', { multipart: {
    docId, file: { name: 'small.png', mimeType: 'image/png', buffer: small },
  } });
  expect(valid.status()).toBe(201);
});

test('damaged imports return client errors and leave existing documents intact', async ({ page }) => {
  const { projectId, docId } = await shotProject(page);
  const project = '/api/projects/' + projectId;
  const doc = '/api/docs/' + docId;
  const before = await (await page.request.get(doc + '/script')).json();
  const projectBefore = await (await page.request.get(project)).json();
  const malformedShotList = {
    ...before.script,
    meta: { ...before.script.meta, shotList: { version: 1, records: 'Expected a list' } },
  };
  for (const endpoint of [project + '/import', doc + '/import?mode=restore']) {
    for (const name of ['invalid.json', 'invalid.fdx', 'invalid.pdf', 'invalid.docx', 'invalid.inkwell-production.zip']) {
      const response = await page.request.post(endpoint, { multipart: {
        file: { name, mimeType: 'application/octet-stream', buffer: Buffer.from('Incomplete file') },
      } });
      expect.soft(response.status(), name + ' at ' + endpoint).toBe(422);
      expect.soft((await response.json()).error, name).toMatch(/could not|invalid/i);
    }
    const response = await page.request.post(endpoint, { multipart: {
      file: { name: 'invalid-shots.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(malformedShotList)) },
    } });
    expect.soft(response.status(), 'Malformed shot list at ' + endpoint).toBe(422);
    expect.soft((await response.json()).error).toContain('Invalid or oversized portable shot list');
  }
  expect(await (await page.request.get(doc + '/script')).json()).toEqual(before);
  expect(await (await page.request.get(project)).json()).toEqual(projectBefore);
  expect((await page.request.get('/api/docs/' + randomUUID() + '/shot-list/csv')).status()).toBe(404);
});

test('CSV protects formula-like text and PDF extraction preserves multilingual notes', async ({ page }, info) => {
  const { docId } = await shotProject(page);
  await createShot(page, '=1+1');
  const lines = Array.from({ length: 50 }, (_, i) => 'Éclairage 東京 Καλημέρα — ' + String(i).padStart(2, '0'));
  const notes = lines.join('\n');
  await page.getByRole('textbox', { name: 'Notes', exact: true }).fill(notes);
  const endpoint = '/api/docs/' + docId + '/shot-list/';
  await expect.poll(async () => (await (await page.request.get(endpoint + 'csv')).text())).toContain(lines.at(-1));
  const csv = await (await page.request.get(endpoint + 'csv')).text();
  expect(csv).toMatch(/,"?'=1\+1"?,/);
  expect(csv).toContain('"' + notes + '"');

  const pdf = await page.request.get(endpoint + 'pdf?paper=letter');
  expect(pdf.ok(), 'Shot PDF request').toBe(true);
  const extracted = execFileSync('pdftotext', ['-layout', '-', '-'], { input: await pdf.body(), encoding: 'utf8' });
  await info.attach('extracted-pdf-text', { body: extracted, contentType: 'text/plain' });
  expect(extracted.match(/Notes \/ review/g)?.length).toBeGreaterThan(1);
  const missing = lines.filter(line => !extracted.includes(line));
  expect(missing.length, 'Missing extracted lines, starting with ' + missing.slice(0, 2).join(' / ')).toBe(0);
});
