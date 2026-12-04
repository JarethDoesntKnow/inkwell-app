import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { createShot, shotProject } from './fixtures/shots';

// qa-s2a: round trips (JSON, FDX, native package, CSV, PDF), cross-script imports and duplication.

const summary = (page: Page) => page.locator('.shot-summary:visible');

function parseCsv(text: string) {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\r') continue;
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
const csv = async (page: Page, docId: string, recovery = true) => {
  const r = await page.request.get('/api/docs/' + docId + '/shot-list/csv' + (recovery ? '?recovery=true' : ''));
  await expect(r).toBeOK();
  return r.text();
};
const rows = async (page: Page, docId: string, recovery = true) => parseCsv(await csv(page, docId, recovery)).slice(1);
const exportFile = async (page: Page, docId: string, format: string) => {
  const r = await page.request.get('/api/docs/' + docId + '/export/' + format);
  await expect(r).toBeOK();
  return r.body();
};
const importInPlace = (page: Page, docId: string, mode: 'restore' | 'merge', name: string, buffer: Buffer) =>
  page.request.post('/api/docs/' + docId + '/import?mode=' + mode, { multipart: { file: { name, mimeType: 'application/octet-stream', buffer } } });

async function editTitle(page: Page, title: string) {
  const field = page.locator('.shot-inspector:visible').getByLabel('Title', { exact: true });
  await field.fill(title);
  await field.press('Tab');
  await expect(summary(page)).toContainText('Saved');
}

for (const [format, name] of [['json', 'Coverage.json'], ['fdx', 'Coverage.fdx'], ['production-package', 'Coverage.inkwell-production.zip']] as const) {
  test(`S1/S9 ${format} restore then merge in place keeps one identity per shot`, async ({ page }) => {
    const { docId } = await shotProject(page);
    await createShot(page, 'Master');
    await page.locator('.shot-inspector:visible').getByLabel('Notes', { exact: true }).fill('Exported notes');
    await page.getByRole('button', { name: 'Go to script' }).click();
    await createShot(page, 'Street', 'A car leaves');
    await expect(summary(page)).toContainText('Saved');
    const before = await rows(page, docId);
    expect(before).toHaveLength(2);
    const file = await exportFile(page, docId, format);
    await page.getByRole('button', { name: '1-1 Master' }).click();
    await editTitle(page, 'Edited after export');

    const restored = await importInPlace(page, docId, 'restore', name, file);
    expect(restored.ok(), await restored.text()).toBe(true);
    const afterRestore = await rows(page, docId);
    expect(afterRestore.map(r => r[0]).sort()).toEqual(before.map(r => r[0]).sort());
    expect(afterRestore.map(r => r[5]).sort()).toEqual(['Master', 'Street']);

    // Merging the same file again must not add copies.
    const merged = await importInPlace(page, docId, 'merge', name, file);
    expect(merged.ok(), await merged.text()).toBe(true);
    const afterMerge = await rows(page, docId);
    expect(afterMerge.map(r => r[0]).sort()).toEqual(before.map(r => r[0]).sort());
    expect(afterMerge.find(r => r[5] === 'Master')?.[15]).toBe('Exported notes');
    // A second export is byte-stable in its shot data.
    expect(await csv(page, docId)).toBe(await csv(page, docId));
  });
}

test('S1 importing script B JSON into script A in place does not move, merge or alter B shots', async ({ page }) => {
  const { projectId, docId: aId } = await shotProject(page);
  await createShot(page, 'A master');
  await expect(summary(page)).toContainText('Saved');
  // B starts as a copy of A's text, so identical line text exists in both scripts.
  const imported = await page.request.post('/api/projects/' + projectId + '/import', { multipart: {
    file: { name: 'B.json', mimeType: 'application/json', buffer: await exportFile(page, aId, 'json') },
  } });
  await expect(imported).toBeOK();
  const bId = (await imported.json()).document.id as string;
  const aRows = await rows(page, aId);
  const bRows = await rows(page, bId);
  expect(bRows).toHaveLength(1);
  expect(bRows[0][0], 'new-script import allocates a fresh identity').not.toBe(aRows[0][0]);

  await page.goto('/p/' + projectId + '/d/' + bId);
  await expect(page.locator('.pm-script:visible')).toContainText('private action');
  await page.getByRole('button', { name: 'Shot list', exact: true }).click();
  await page.getByRole('button', { name: '1-1 A master' }).click();
  await editTitle(page, 'B edited');
  const bBefore = await csv(page, bId);

  // Import B's file into A, in both modes.
  const bFile = await exportFile(page, bId, 'json');
  for (const mode of ['merge', 'restore'] as const) {
    const r = await importInPlace(page, aId, mode, 'B.json', bFile);
    expect(r.ok(), await r.text()).toBe(true);
    expect(await csv(page, bId), 'B is untouched after ' + mode).toBe(bBefore);
    const aAfter = await rows(page, aId);
    expect(new Set(aAfter.map(r => r[0])).size, 'no duplicate IDs in A').toBe(aAfter.length);
    for (const r of aAfter) expect(bRows.map(b => b[0]), 'A never shares an ID with B').not.toContain(r[0]);
  }
});

test('S10 duplicating a project and importing the original JSON into the copy leaves the original alone', async ({ page }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Original master');
  await page.locator('.shot-inspector:visible').getByLabel('Notes', { exact: true }).fill('Original notes');
  await expect(summary(page)).toContainText('Saved');
  const original = await csv(page, docId);
  const dup = await page.request.post('/api/projects/' + projectId + '/duplicate', { data: {} });
  expect(dup.ok(), await dup.text()).toBe(true);
  const { project } = await dup.json();
  let copyDoc = '';
  for (const d of project.documents as { id: string }[]) {
    const r = await page.request.get('/api/docs/' + d.id + '/shot-list/csv?recovery=true');
    if (r.ok() && (await r.text()).includes('Original master')) copyDoc = d.id;
  }
  expect(copyDoc, 'copied script has the shot').not.toBe('');
  const copyRows = await rows(page, copyDoc);
  expect(copyRows).toHaveLength(1);
  expect(copyRows[0][0]).not.toBe(parseCsv(original)[1][0]);
  expect(copyRows[0][15]).toBe('Original notes');
  const r = await importInPlace(page, copyDoc, 'restore', 'Original.json', await exportFile(page, docId, 'json'));
  expect(r.ok(), await r.text()).toBe(true);
  expect(await csv(page, docId), 'original project is untouched').toBe(original);
  const after = await rows(page, copyDoc);
  expect(new Set(after.map(x => x[0])).size).toBe(after.length);
  for (const row of after) expect(row[0]).not.toBe(parseCsv(original)[1][0]);
});

test('S12 PDF keeps scripts outside the Noto ranges explicit, per code point, and keeps CSV exact', async ({ page }, info) => {
  const { docId } = await shotProject(page);
  await createShot(page, 'Ümlaut 東京 카메라');
  const supported = 'Ελληνικά Кириллица 日本語カタカナ 한국어 Łódź';
  const unsupported = ['مرحبا', 'שלום', 'नमस्ते', 'สวัสดี'];
  const emoji = '👩‍💻';
  const notes = [supported, ...unsupported, emoji, 'é'].join(' | ');
  await page.locator('.shot-inspector:visible').getByLabel('Notes', { exact: true }).fill(notes);
  await expect(summary(page)).toContainText('Saved');
  expect(parseCsv(await csv(page, docId, false))[1][15], 'CSV keeps exact Unicode').toBe(notes);
  const r = await page.request.get('/api/docs/' + docId + '/shot-list/pdf');
  await expect(r).toBeOK();
  const text = execFileSync('pdftotext', ['-raw', '-', '-'], { input: await r.body(), encoding: 'utf8' });
  mkdirSync(info.outputDir, { recursive: true });
  writeFileSync(info.outputPath('shots.txt'), text);
  expect(text).toContain('Ümlaut 東京 카메라');
  expect(text).toContain(supported);
  // Characters without a glyph are replaced explicitly, never dropped or mangled.
  for (const word of unsupported) {
    const ok = text.includes(word) || [...word].every(ch => text.includes('[U+' + ch.codePointAt(0)!.toString(16).toUpperCase() + ']'));
    expect.soft(ok, 'explicit for ' + word).toBe(true);
  }
  expect.soft(text).toContain('[U+1F469]');
  expect.soft(text, 'no surrogate halves').not.toMatch(/\[U\+D[89AB][0-9A-F]{2}\]/);
  expect(text).toContain('Warning: Unsupported characters');
});

test('S2/S4/S11 deleting and restoring a covered line moves the shot to recovery and back in every consumer', async ({ page }, info) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Recover me', 'A car leaves');
  await expect(summary(page)).toContainText('Saved');
  const id = (await rows(page, docId))[0][0];
  const share = await page.request.post('/api/projects/' + projectId + '/share-links', { data: { kind: 'shot-list', docId } });
  await expect(share).toBeOK();
  const { link } = await share.json();
  const consumers = async () => {
    const pdf = execFileSync('pdftotext', ['-raw', '-', '-'], { input: await (await page.request.get('/api/docs/' + docId + '/shot-list/pdf')).body(), encoding: 'utf8' });
    const pub = await (await page.request.get('/api/public/share/' + link.token)).json();
    return {
      active: (await csv(page, docId, false)).includes(id),
      recovery: (await csv(page, docId, true)).includes(id),
      pdf: pdf.includes('Recover me'),
      share: JSON.stringify(pub.data.shots).includes('Recover me'),
    };
  };
  expect(await consumers()).toEqual({ active: true, recovery: true, pdf: true, share: true });

  await page.getByRole('button', { name: 'Go to script' }).click();
  const line = page.locator('.pm-script:visible .el').filter({ hasText: 'A car leaves' });
  await line.click();
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+Home');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await expect(page.locator('.pm-script:visible')).not.toContainText('A car leaves');
  await expect(page.getByText('Saved & synced')).toBeVisible();
  await expect.poll(consumers).toEqual({ active: false, recovery: true, pdf: false, share: false });
  await page.getByRole('button', { name: 'Shot list', exact: true }).click();
  await expect(summary(page)).toContainText('0 shots');
  await page.screenshot({ path: info.outputPath('recovery.png') });

  // Undo in the script restores the line and its coverage.
  await page.getByRole('tab', { name: 'Coverage', exact: true }).click();
  await page.locator('.pm-script:visible').focus();
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await expect(page.locator('.pm-script:visible')).toContainText('A car leaves');
  await expect.poll(consumers).toEqual({ active: true, recovery: true, pdf: true, share: true });
  expect((await rows(page, docId)).map(r => r[0])).toEqual([id]);
});

test('S2/S3 editing a covered line flags the shot, and a whitespace-only edit does not', async ({ page }) => {
  const { docId } = await shotProject(page);
  await createShot(page, 'Flag me');
  await expect(summary(page)).toContainText('Saved');
  const status = async () => (await rows(page, docId, false))[0][16];
  expect(await status()).toBe('Reviewed');
  await page.getByRole('button', { name: 'Go to script' }).click();
  const line = page.locator('.pm-script:visible .el').filter({ hasText: 'private action' });
  await line.click();
  await page.keyboard.press('End');
  await page.keyboard.insertText('  ');
  await expect(page.getByText('Saved & synced')).toBeVisible();
  await page.waitForTimeout(800);
  expect(await status(), 'trailing whitespace leaves printed content unchanged').toBe('Reviewed');
  await page.keyboard.insertText('quickly.');
  await expect(page.getByText('Saved & synced')).toBeVisible();
  await expect.poll(status).not.toBe('Reviewed');
  const flagged = await status();
  // A JSON round trip keeps the unreviewed flag.
  const json = await exportFile(page, docId, 'json');
  const r = await importInPlace(page, docId, 'restore', 'Flag.json', json);
  expect(r.ok(), await r.text()).toBe(true);
  expect(await status()).toBe(flagged);
});

for (const [format, name] of [['json', 'Coverage.json'], ['fdx', 'Coverage.fdx'], ['production-package', 'Coverage.inkwell-production.zip']] as const) {
  test(`S9 in-place ${format} restore brings back a removed reference image with exact bytes`, async ({ page }) => {
    const { projectId, docId } = await shotProject(page);
    await createShot(page, 'Image master');
    const sharp = (await import('sharp')).default;
    const buffer = await sharp({ create: { width: 31, height: 19, channels: 3, background: 'red' } }).png().toBuffer();
    await page.getByLabel('Add reference image').setInputFiles({ name: 'qa-s2a.png', mimeType: 'image/png', buffer });
    await expect(page.locator('.shot-reference[src^="/api/"]')).toBeVisible();
    await page.getByLabel('Image description').fill('Red frame');
    await expect(summary(page)).toContainText('Saved');
    const src = (await page.getByAltText('Red frame').getAttribute('src'))!;
    const bytes = await (await page.request.get(src.replace('variant=thumb', 'variant=full'))).body();
    const file = await exportFile(page, docId, format);
    await page.getByRole('button', { name: 'Remove image' }).click();
    await expect(page.getByAltText('Red frame')).toHaveCount(0);
    await expect(summary(page)).toContainText('Saved');

    const r = await importInPlace(page, docId, 'restore', name, file);
    expect(r.ok(), await r.text()).toBe(true);
    await page.goto('/p/' + projectId + '/d/' + docId);
    await page.getByRole('button', { name: 'Shot list', exact: true }).click();
    await page.getByRole('button', { name: '1-1 Image master' }).click();
    const image = page.getByAltText('Red frame');
    await expect(image).toBeVisible();
    const after = (await image.getAttribute('src'))!;
    expect(after).toContain('/api/projects/' + projectId + '/production-media/');
    expect(await (await page.request.get(after.replace('variant=thumb', 'variant=full'))).body()).toEqual(bytes);
    expect((await rows(page, docId)).length).toBe(1);
  });
}
