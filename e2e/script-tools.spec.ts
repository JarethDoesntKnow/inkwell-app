import { expect, test, type Page } from '@playwright/test';
import { asAdmin } from './helpers';

async function openScript(page: Page, text: string) {
  await asAdmin(page);
  const { project } = await (await page.request.post('/api/projects', { data: { name: 'Script tools' } })).json();
  const { document } = await (await page.request.post(`/api/projects/${project.id}/import`, {
    multipart: { file: { name: 'Test script.fountain', mimeType: 'text/plain', buffer: Buffer.from(text) } },
  })).json();
  await page.goto(`/p/${project.id}/d/${document.id}`);
  return project.id as string;
}

test('a complete character name wins over longer matches unless explicitly changed', async ({ page }) => {
  await openScript(page, "INT. STUDIO - DAY\n\nCHARLIE'S DAD\nHello.\n\nCHARLIE'S MOM\nHi.\n\nCHARLIE\nHey.\n\nCharlie leaves.\n");
  const action = page.locator('.el-action').filter({ hasText: 'Charlie leaves.' });
  await action.click();
  const selector = page.getByRole('combobox', { name: 'Line type' });
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await selector.selectOption('character');
  await page.keyboard.type('CHARLI');
  const popup = page.getByRole('listbox');
  await expect(popup.getByRole('option')).toHaveCount(3);
  await page.keyboard.type('E');
  await expect(popup.getByRole('option', { selected: true })).toHaveText('CHARLIE');
  await page.keyboard.press('Enter');
  await page.keyboard.type('I am here.');
  await expect(page.locator('.el-character').last()).toHaveText('CHARLIE');
  await expect(page.locator('.el-dialogue').last()).toHaveText('I am here.');
  await page.keyboard.press('Enter');
  await page.keyboard.type('CHARLIE');
  await expect(popup.getByRole('option', { selected: true })).toHaveText('CHARLIE');
  await page.keyboard.press('ArrowDown');
  const alternate = await popup.getByRole('option', { selected: true }).textContent();
  expect(alternate).toMatch(/^CHARLIE'S (DAD|MOM)$/);
  await page.keyboard.press('Enter');
  await expect(page.locator('.el-character').last()).toHaveText(alternate!);
});

test('mouse tools apply line types and marks, pair dialogue, and download a restorable script', async ({ page, browser }, testInfo) => {
  const pid = await openScript(page, "INT. STUDIO - DAY\n\nCHARLIE\nHello.\n\nSAM\nHi.\n\nChange this line.\n");
  const line = page.locator('.el').filter({ hasText: 'Change this line.' });
  await line.click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  const type = page.getByRole('combobox', { name: 'Line type' });
  await type.selectOption('dialogue');
  await expect(line).toHaveAttribute('data-type', 'dialogue');
  for (const name of ['Bold', 'Italic', 'Underline']) {
    const button = page.getByRole('button', { name, exact: true });
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
  }
  await expect.poll(async () => await line.evaluate((node) => window.getSelection()?.toString())).toBe('Change this line.');
  await type.selectOption({ label: 'Dual dialogue' });
  await expect(page.locator('.columns-dual').filter({ hasText: 'Change this line.' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('script-tools-desktop.png') });
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save a copy' }).click()]);
  expect(file.suggestedFilename()).toMatch(/backup\.json$/);
  const bytes = Buffer.concat(await (await file.createReadStream()).toArray());
  const backup = JSON.parse(bytes.toString());
  expect(backup.format).toBe('inkwell-screenplay');
  const dual = backup.document.blocks.find((block: { variant?: string }) => block.variant === 'dual');
  expect(dual.columns.flat()).toContainEqual(expect.objectContaining({
    type: 'dialogue',
    runs: [expect.objectContaining({ text: 'Change this line.', bold: true, italic: true, underline: true })],
  }));
  const response = await page.request.post(`/api/projects/${pid}/import`, {
    multipart: { file: { name: 'Restored.json', mimeType: 'application/json', buffer: bytes } },
  });
  expect(response.ok()).toBe(true);
  const { document } = await response.json();
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, storageState: await page.context().storageState() });
  try {
    const restored = await phone.newPage();
    await restored.goto(`/p/${pid}/d/${document.id}`);
    await expect(restored.getByRole('textbox', { name: 'Screenplay' }).locator('.columns-dual').filter({ hasText: 'Change this line.' })).toBeVisible();
    const save = restored.getByRole('button', { name: 'Save a copy' });
    await expect(save).toBeInViewport();
    expect((await save.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await restored.screenshot({ path: testInfo.outputPath('script-tools-phone.png') });
  } finally {
    await phone.close();
  }
});
