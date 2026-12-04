import { expect, test } from '@playwright/test';
import sharp from 'sharp';
import { createShot, shotProject } from './fixtures/shots';
import { newUserContext } from './helpers';

test('S2 split and join keep the original shot on the retained script line', async ({ page }, info) => {
  await shotProject(page);
  await createShot(page, 'Split coverage');
  await page.getByLabel('Notes', { exact: true }).fill('Keep the source identity.');
  await page.getByRole('button', { name: 'Go to script' }).click();
  const action = page.locator('.pm-script:visible .el').filter({ hasText: 'private action' });
  await action.click();
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Enter');
  await expect(page.locator('.pm-script:visible .shot-mark')).toHaveCount(1);
  await expect(page.locator('.pm-script:visible .shot-mark')).toHaveText('The camera follows a private actio');
  await page.getByRole('button', { name: 'Shot list', exact: true }).click();
  await expect(page.locator('.shot-inspector')).toContainText('line edited');
  await expect(page.getByLabel('Notes', { exact: true })).toHaveValue('Keep the source identity.');
  await page.screenshot({ path: info.outputPath('split-review.png') });
  await page.getByRole('button', { name: 'Go to script' }).click();
  await page.locator('.pm-script:visible .el-action').filter({ hasText: /^n\.$/ }).click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Backspace');
  await expect(page.locator('.pm-script:visible .shot-mark')).toContainText('private action.');
  await page.getByRole('button', { name: 'Shot list', exact: true }).click();
  await expect(page.locator('.shot-inspector')).not.toContainText('line edited');
  await expect(page.getByLabel('Notes', { exact: true })).toHaveValue('Keep the source identity.');
});

test('S4 upload finishing after deletion stays queued and does not resurrect or attach to the shot', async ({ page }) => {
  const { projectId } = await shotProject(page);
  await createShot(page, 'Deleting during upload');
  const endpoint = '/api/projects/' + projectId + '/production-media';
  let releaseResponse!: () => void;
  const responseGate = new Promise<void>(resolve => { releaseResponse = resolve; });
  let uploaded!: (status: number) => void;
  const committed = new Promise<number>(resolve => { uploaded = resolve; });
  await page.route('**' + endpoint, async route => {
    const response = await route.fetch();
    uploaded(response.status());
    await responseGate;
    await route.fulfill({ response });
  });
  try {
    const buffer = await sharp({ create: { width: 13, height: 13, channels: 3, background: 'orange' } }).png().toBuffer();
    await page.getByLabel('Add reference image').setInputFiles({ name: 'delayed.png', mimeType: 'image/png', buffer });
    expect(await committed).toBe(201);
    await page.getByRole('button', { name: 'Delete shot' }).click();
    await expect(page.locator('.shot-summary')).toContainText('0 shots');
    releaseResponse();
    await expect(page.getByText(/Restore the shot before attaching/)).toBeVisible();
    await expect(page.locator('.shot-reference[src^="/api/"]')).toHaveCount(0);
    await page.getByRole('button', { name: 'Restore shot' }).click();
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(page.locator('.shot-reference[src^="/api/"]')).toHaveCount(1);
  } finally {
    releaseResponse();
  }
});

test('an upload response arriving after editor demotion leaves the shot unchanged', async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Retain after demotion');
  await expect(page.locator('.shot-summary')).toContainText('Saved');
  const email = 'qa-s1a-' + crypto.randomUUID() + '@example.com';
  const editor = await newUserContext(browser, 'QA upload editor', email);
  let releaseResponse!: () => void;
  const responseGate = new Promise<void>(resolve => { releaseResponse = resolve; });
  try {
    const { user } = await (await editor.page.request.get('/api/me')).json();
    const membership = '/api/projects/' + projectId + '/members';
    await expect(await page.request.post(membership, { data: { email, role: 'editor' } })).toBeOK();
    await editor.page.goto('/p/' + projectId + '/d/' + docId);
    await editor.page.getByRole('button', { name: 'Shot list', exact: true }).click();
    await editor.page.getByRole('button', { name: '1-1 Retain after demotion' }).click();
    let uploaded!: (status: number) => void;
    const committed = new Promise<number>(resolve => { uploaded = resolve; });
    const endpoint = '/api/projects/' + projectId + '/production-media';
    await editor.page.route('**' + endpoint, async route => {
      const response = await route.fetch();
      uploaded(response.status());
      await responseGate;
      await route.fulfill({ response });
    });
    const buffer = await sharp({ create: { width: 13, height: 13, channels: 3, background: 'blue' } }).png().toBuffer();
    const finished = editor.page.waitForResponse(r => r.url().endsWith(endpoint) && r.request().method() === 'POST');
    await editor.page.getByLabel('Add reference image').setInputFiles({ name: 'demotion.png', mimeType: 'image/png', buffer });
    expect(await committed).toBe(201);
    await expect(await page.request.patch(membership + '/' + user.id, { data: { role: 'viewer' } })).toBeOK();
    await expect(editor.page.getByLabel('Add reference image')).toHaveCount(0);
    releaseResponse();
    expect((await finished).status()).toBe(201);
    await expect(editor.page.getByText('Editing access changed. The uploaded image has not been attached.')).toBeVisible();
    await expect(page.locator('.shot-reference[src^="/api/"]')).toHaveCount(0);
  } finally {
    releaseResponse();
    await editor.ctx.close();
  }
});
