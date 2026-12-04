import { expect, test, type Page } from '@playwright/test';
import { asAdmin } from './helpers';

const US_LETTER_RATIO = 8.5 / 11;

async function openScript(page: Page) {
  await asAdmin(page);
  const { project } = await (await page.request.post('/api/projects', { data: { name: `Title preview ${Date.now()}` } })).json();
  const { document } = await (await page.request.post(`/api/projects/${project.id}/import`, {
    multipart: {
      file: {
        name: 'Pilot.fountain',
        mimeType: 'text/plain',
        buffer: Buffer.from('Title: THE MIDNIGHT EXPRESS\nCredit: Written by\nAuthor: Jane Writer\nDraft date: November 2026\nContact: agent@example.com\n\nINT. STATION - NIGHT\n\nA whistle echoes.\n'),
      },
    },
  })).json();
  await page.goto(`/p/${project.id}/d/${document.id}`);
  await expect(page.locator('.pm-script:visible')).toContainText('A whistle echoes.');
  return { pid: project.id as string, docId: document.id as string };
}

test('title page preview is large and legible on laptop viewports with no overflow', async ({ page }, testInfo) => {
  await openScript(page);
  await page.getByRole('button', { name: 'Title page', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Title page' });
  await expect(dialog).toBeVisible();
  const preview = dialog.getByLabel('Title page preview', { exact: true });
  const stage = dialog.locator('.titlepage-preview-stage');

  for (const vp of [{ width: 1280, height: 800 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(vp);
    await expect.poll(async () => (await preview.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(420);

    const previewBox = (await preview.boundingBox())!;
    const stageBox = (await stage.boundingBox())!;
    const dialogBox = (await dialog.boundingBox())!;
    const saveBtn = dialog.getByRole('button', { name: 'Save title page' });
    const saveBox = (await saveBtn.boundingBox())!;

    expect(previewBox.width).toBeGreaterThanOrEqual(420);
    expect(Math.abs(previewBox.width / previewBox.height - US_LETTER_RATIO)).toBeLessThan(0.02);
    expect(previewBox.x).toBeGreaterThanOrEqual(stageBox.x - 1);
    expect(previewBox.x + previewBox.width).toBeLessThanOrEqual(stageBox.x + stageBox.width + 1);
    expect(previewBox.y).toBeGreaterThanOrEqual(stageBox.y - 1);
    expect(previewBox.y + previewBox.height).toBeLessThanOrEqual(stageBox.y + stageBox.height + 1);
    expect(dialogBox.x + dialogBox.width).toBeLessThanOrEqual(vp.width + 1);
    expect(dialogBox.y + dialogBox.height).toBeLessThanOrEqual(vp.height + 1);
    expect(saveBox.y + saveBox.height).toBeLessThanOrEqual(vp.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(vp.width);
    expect(await dialog.locator('.titlepage-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);

    await page.screenshot({ path: testInfo.outputPath(`title-page-${vp.width}x${vp.height}.png`) });
  }
});

test('typing updates the preview live, and Enlarge opens a larger view closed only by Escape or click', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openScript(page);
  await page.getByRole('button', { name: 'Title page', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Title page' });
  const titleInput = dialog.getByRole('textbox', { name: 'Title', exact: true });
  const preview = dialog.getByLabel('Title page preview', { exact: true });

  await titleInput.fill('SUNSET BOULEVARD');
  await expect(preview).toContainText('SUNSET BOULEVARD');

  const inlineBox = (await preview.boundingBox())!;
  expect(inlineBox.width).toBeGreaterThanOrEqual(420);

  // Open via Enlarge button
  await dialog.getByRole('button', { name: 'Enlarge', exact: true }).click();
  const enlargedDialog = page.getByRole('dialog', { name: 'Enlarged preview' });
  await expect(enlargedDialog).toBeVisible();
  const enlargedPage = enlargedDialog.getByLabel('Enlarged title page preview', { exact: true });
  await expect(enlargedPage).toContainText('SUNSET BOULEVARD');
  await expect.poll(async () => (await enlargedPage.boundingBox())?.width ?? 0).toBeGreaterThan(inlineBox.width + 20);
  const enlargedBox = (await enlargedPage.boundingBox())!;
  expect(enlargedBox.height).toBeGreaterThan(inlineBox.height + 20);
  expect(Math.abs(enlargedBox.width / enlargedBox.height - US_LETTER_RATIO)).toBeLessThan(0.02);
  await page.screenshot({ path: testInfo.outputPath('title-page-enlarged-1440x900.png') });

  // Escape closes ONLY the enlarged view, keeping dialog open and typed text intact
  await page.keyboard.press('Escape');
  await expect(enlargedDialog).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(titleInput).toHaveValue('SUNSET BOULEVARD');
  await expect(preview).toContainText('SUNSET BOULEVARD');

  // Keyboard activation on the preview itself also opens Enlarge, and clicking closes it
  const trigger = dialog.getByRole('button', { name: 'Enlarge title page preview' });
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(enlargedDialog).toBeVisible();
  await enlargedPage.click();
  await expect(enlargedDialog).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(titleInput).toHaveValue('SUNSET BOULEVARD');
});

test('phone layout stacks cleanly with no horizontal overflow and reachable footer', async ({ page, browser }, testInfo) => {
  const { pid, docId } = await openScript(page);
  const phone = await browser.newContext({
    storageState: await page.context().storageState(),
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const p = await phone.newPage();
  await p.goto(`/p/${pid}/d/${docId}`);
  await expect(p.locator('.pm-script:visible')).toContainText('A whistle echoes.');
  await p.getByRole('button', { name: 'Title page', exact: true }).tap();

  const dialog = p.getByRole('dialog', { name: 'Title page' });
  await expect(dialog).toBeVisible();
  expect(await p.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  expect(await dialog.locator('.titlepage-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);

  const saveBtn = dialog.getByRole('button', { name: 'Save title page' });
  await expect(saveBtn).toBeVisible();
  const saveBox = (await saveBtn.boundingBox())!;
  expect(saveBox.y + saveBox.height).toBeLessThanOrEqual(844);
  expect(saveBox.x + saveBox.width).toBeLessThanOrEqual(390);
  await p.screenshot({ path: testInfo.outputPath('title-page-phone-390x844.png') });

  const preview = dialog.getByLabel('Title page preview', { exact: true });
  await preview.scrollIntoViewIfNeeded();
  await expect(preview).toBeVisible();
  await expect.poll(async () => (await preview.boundingBox())?.width ?? 0).toBeGreaterThan(260);
  const previewBox = (await preview.boundingBox())!;
  expect(previewBox.x).toBeGreaterThanOrEqual(0);
  expect(previewBox.x + previewBox.width).toBeLessThanOrEqual(390);
  expect(Math.abs(previewBox.width / previewBox.height - US_LETTER_RATIO)).toBeLessThan(0.02);
  expect(await p.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await p.screenshot({ path: testInfo.outputPath('title-page-phone-preview-390x844.png') });

  await phone.close();
});

test('below 900px wide stacks the preview below the form at full width', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 800 });
  await openScript(page);
  await page.getByRole('button', { name: 'Title page', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Title page' });
  await expect(dialog).toBeVisible();
  const formBox = (await dialog.locator('.titlepage-form').boundingBox())!;
  const paneBox = (await dialog.locator('.titlepage-preview-pane').boundingBox())!;
  expect(paneBox.y).toBeGreaterThanOrEqual(formBox.y + formBox.height - 2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(820);
  expect(await dialog.locator('.titlepage-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
});
