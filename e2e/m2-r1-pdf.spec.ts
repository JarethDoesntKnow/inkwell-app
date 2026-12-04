import { execFileSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import { createShot, shotProject } from './fixtures/shots';

test('shot PDF extracts extended Latin, Greek, Cyrillic and CJK and marks missing glyphs', async ({ page }) => {
  const { docId } = await shotProject(page);
  await createShot(page, 'Unicode coverage');
  const notes = 'Résumé Łódź Δοκιμή 東京 Привет';
  await page.getByLabel('Notes', { exact: true }).fill(notes + ' 🎬');
  await expect(page.locator('.shot-summary')).toContainText('Saved');
  const response = await page.request.get('/api/docs/' + docId + '/shot-list/pdf');
  await expect(response).toBeOK();
  const contents = execFileSync('pdftotext', ['-raw', '-', '-'], { input: await response.body(), encoding: 'utf8' });
  expect(contents).toContain(notes + ' [U+1F3AC]');
  expect(contents).toContain('Warning: Unsupported characters');
});
