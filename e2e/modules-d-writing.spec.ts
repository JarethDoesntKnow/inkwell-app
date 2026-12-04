import { expect, test } from '@playwright/test';
import { asAdmin, newProject } from './helpers';

test('regex replace all changes matching text and leaves other words intact', async ({ page }) => {
  await asAdmin(page);
  await newProject(page, 'Regex replacement');
  const line = page.locator('.pm-script .el').first();
  await line.click();
  await page.keyboard.insertText('Take 12, take 34, scene 56.');
  await page.keyboard.press('Control+f');
  await page.getByRole('button', { name: '.*', exact: true }).click();
  await page.getByRole('textbox', { name: 'Find', exact: true }).fill('take [0-9]+');
  await page.getByRole('button', { name: 'Replace…' }).click();
  await page.getByRole('textbox', { name: 'Replace with' }).fill('ready');
  await page.getByRole('button', { name: 'Replace all (2)' }).click();
  await expect(line).toHaveText('ready, ready, scene 56.');
});

test('a composed word commits once and leaves the caret ready to type', async ({ page }) => {
  await asAdmin(page);
  await newProject(page, 'Composition input');
  const line = page.locator('.pm-script .el').first();
  await line.click();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'to', selectionStart: 2, selectionEnd: 2 });
  await cdp.send('Input.imeSetComposition', { text: '東京', selectionStart: 2, selectionEnd: 2 });
  await cdp.send('Input.insertText', { text: '東京' });
  await expect(line).toHaveText('東京');
  await page.keyboard.insertText(' at dawn.');
  await expect(line).toHaveText('東京 at dawn.');
});
