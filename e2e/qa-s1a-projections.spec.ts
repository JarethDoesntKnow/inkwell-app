import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { createShot, shotProject } from './fixtures/shots';

async function download(page: Page, info: TestInfo, button: string, filename: string) {
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: button, exact: true }).click();
  const path = info.outputPath(filename);
  await (await pending).saveAs(path);
  return path;
}

test('S11 active shot order, labels and estimates match in the list, CSV, PDF and public view', async ({ page, browser }, info) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Master coverage');
  await page.getByLabel('Estimated minutes').fill('0');
  await page.getByLabel('Estimated minutes').press('Tab');
  await page.getByRole('button', { name: 'Go to script' }).click();
  await createShot(page, 'Close insert');
  await page.getByRole('button', { name: 'Move earlier' }).click();
  const labels = ['1-1 Close insert', '1-2 Master coverage'];
  await expect(page.locator('.shot-rows tbody button')).toHaveText(labels);
  await expect(page.locator('.shot-summary')).toContainText('2 shots · 0 min · 1 unestimated');
  await expect(page.locator('.shot-summary')).toContainText('Saved');
  const csvPath = await download(page, info, 'Export CSV (2)', 'active.csv');
  const csv = await readFile(csvPath, 'utf8');
  const rows = csv.trimEnd().split('\r\n').slice(1).map(row => row.split(','));
  expect(rows.map(row => [row[4], row[5], row[14]])).toEqual([
    ['1-1', 'Close insert', ''], ['1-2', 'Master coverage', '0'],
  ]);
  const pdfPath = await download(page, info, 'Export PDF (2)', 'active.pdf');
  const pdf = execFileSync('pdftotext', ['-layout', pdfPath, '-'], { encoding: 'utf8' });
  expect(pdf).toMatch(/1-1 +INT\. TEST ROOM - DAY.*Unknown[\s\S]*Close insert[\s\S]*1-2 +INT\. TEST ROOM - DAY.*\b0\b[\s\S]*Master coverage/);
  expect(pdf).toContain('2 shots / 0 min / 1 unestimated');
  const response = await page.request.post('/api/projects/' + projectId + '/share-links', { data: { kind: 'shot-list', docId } });
  await expect(response).toBeOK();
  const { link } = await response.json();
  const guest = await browser.newContext();
  try {
    const shared = await guest.newPage();
    await shared.goto(link.url);
    await expect(shared.locator('article h3')).toHaveText(labels);
    await expect(shared.locator('article').first()).toContainText('Time unknown');
    await expect(shared.locator('article').last()).toContainText('0 min');
    await shared.screenshot({ path: info.outputPath('public-shot-list.png') });
  } finally {
    await guest.close();
  }
  await page.getByRole('button', { name: 'Open script', exact: true }).click();
  await page.locator('.pm-script:visible .el').filter({ hasText: 'private action' }).click();
  await page.getByRole('tab', { name: 'Links', exact: true }).click();
  const backlinks = page.getByRole('region', { name: 'Links on this line' });
  await expect(backlinks.getByRole('button')).toHaveText(labels);
  await page.getByRole('button', { name: 'Graph view', exact: true }).click();
  for (const label of labels) await expect(page.getByRole('button', { name: 'shot ' + label, exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('active-shot-graph.png') });
});

test('S11 omitted shots leave active CSV, public output and graph', async ({ page }, info) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Omitted master');
  const share = await page.request.post('/api/projects/' + projectId + '/share-links', { data: { kind: 'shot-list', docId } });
  await expect(share).toBeOK();
  const { link } = await share.json();
  await page.getByRole('button', { name: 'Go to script' }).click();
  await page.locator('.pm-script:visible .el-scene').first().click();
  await page.keyboard.press('Control+p');
  await page.getByPlaceholder('Type a command…').fill('Omit scene');
  await page.keyboard.press('Enter');
  await expect(page.locator('.pm-script:visible .el-scene').first()).toHaveClass(/omitted/);
  await page.getByRole('button', { name: 'Shot list', exact: true }).click();
  await expect(page.locator('.shot-summary')).toContainText('0 shots');
  await expect(page.getByRole('heading', { name: 'Removed from script' })).toBeVisible();
  const csv = await page.request.get('/api/docs/' + docId + '/shot-list/csv');
  await expect(csv).toBeOK();
  expect(await csv.text()).not.toContain('Omitted master');
  const pdf = await page.request.get('/api/docs/' + docId + '/shot-list/pdf');
  await expect(pdf).toBeOK();
  const text = execFileSync('pdftotext', ['-raw', '-', '-'], { input: await pdf.body(), encoding: 'utf8' });
  expect(text).toContain('0 shots / 0 min / 0 unestimated');
  expect(text).not.toContain('Omitted master');
  const data = await page.request.get('/api/public/share/' + link.token);
  await expect(data).toBeOK();
  expect((await data.json()).data.shots).toEqual([]);
  await page.getByRole('button', { name: 'Graph view', exact: true }).click();
  await expect(page.getByRole('button', { name: /^scene .*STREET/ })).toBeVisible();
  await expect.soft(page.getByRole('button', { name: /shot .*Omitted master/ })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('omitted-shot-graph.png') });
});

test('S12 full PDF extraction preserves long multilingual notes and continuation pages', async ({ page }, info) => {
  const { projectId, docId } = await shotProject(page);
  const endpoint = '/api/docs/' + docId;
  const exported = await page.request.get(endpoint + '/export/json');
  await expect(exported).toBeOK();
  const malformed = await exported.json();
  Object.assign(malformed.document.meta, {
    template: 'unknown-template',
    lang: { invalid: true },
    lockedPages: { locked: true, anchors: [{ blockId: 'missing', offset: -999, label: 'invalid' }] },
  });
  const restored = await page.request.post(endpoint + '/import', { multipart: {
    file: { name: 'Malformed-settings.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(malformed)) },
  } });
  await expect(restored).toBeOK();
  await page.goto('/p/' + projectId + '/d/' + docId);
  await createShot(page, 'Multilingual master');
  const parts = Array.from({ length: 120 }, (_, i) => 'NOTE' + String(i).padStart(4, '0'));
  const notes = 'Résumé Δοκιμή 東京 🎬\n' + parts.join('\n') + '\nENDNOTES';
  await page.getByLabel('Notes', { exact: true }).fill(notes);
  await expect(page.locator('.shot-summary')).toContainText('Saved');
  const csvPath = await download(page, info, 'Export CSV (1)', 'unicode.csv');
  expect(await readFile(csvPath, 'utf8')).toContain(notes);
  const pdfPath = await download(page, info, 'Export PDF (1)', 'unicode.pdf');
  const extracted = execFileSync('pdftotext', ['-raw', pdfPath, '-'], { encoding: 'utf8' });
  const server = await page.request.get('/api/docs/' + docId + '/shot-list/pdf?paper=invalid-setting');
  // builder: invalid paper is a request error under the strict export contract.
  expect(server.status()).toBe(400);
  expect(extracted).toContain('1-1 continued');
  expect(extracted.match(/NOTE\d{4}/g)).toEqual(parts);
  expect(extracted).toContain('ENDNOTES');
  expect(extracted).toContain('Résumé Δοκιμή 東京 [U+1F3AC]');
  expect(extracted).toContain('Warning: Unsupported characters');
});
