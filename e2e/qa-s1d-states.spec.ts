import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { createShot, shotProject } from './fixtures/shots';
import { asAdmin, newUserContext } from './helpers';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const input = (page: Page, name: string) => page.getByLabel(name, { exact: true });
const shotStatus = (page: Page) => page.locator('.shot-summary');
async function command(page: Page, name: string) {
  await page.keyboard.press('Control+p');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByRole('combobox').fill(name);
  await palette.getByRole('option').filter({ hasText: name }).first().click();
  // builder: Palette stays open while a lazy command chunk downloads (S21/S25); wait for it to close
  // before checking whether the command opened a follow-up dialog.
  await expect(palette).toHaveCount(0);
}

for (const change of ['delete shot', 'demote editor'] as const) {
  test('held upload response cannot publish after ' + change, async ({ page, browser }) => {
    const { projectId, docId } = await shotProject(page);
    await createShot(page, 'Upload target');
    await expect(shotStatus(page)).toContainText('Saved');
    const email = 'qa-s1d-' + crypto.randomUUID() + '@example.com';
    const { ctx, page: peer } = await newUserContext(browser, 'Camera operator', email);
    try {
      const members = '/api/projects/' + projectId + '/members';
      expect((await page.request.post(members, { data: { email, role: 'editor' } })).ok()).toBe(true);
      const userId = (await (await peer.request.get('/api/me')).json()).user.id;
      await peer.goto('/p/' + projectId + '/d/' + docId);
      await button(peer, 'Shot list').click();
      await button(peer, '1-1 Upload target').click();
      const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'gold' } }).png().toBuffer();
      let release!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      let report!: (status: number) => void;
      const accepted = new Promise<number>(resolve => { report = resolve; });
      const url = '**/api/projects/' + projectId + '/production-media';
      await peer.route(url, async route => {
        if (route.request().method() !== 'POST') return route.continue();
        const response = await route.fetch();
        report(response.status());
        await held;
        await route.fulfill({ response });
      });
      try {
        await input(peer, 'Add reference image').setInputFiles({ name: 'held.png', mimeType: 'image/png', buffer: png });
        expect(await accepted).toBe(201);
        await expect(peer.getByText('held.png · Uploading')).toBeVisible();
        if (change === 'delete shot') {
          await button(page, 'Delete shot').click();
          await expect(peer.getByRole('heading', { name: 'Removed from script' })).toBeVisible();
        } else {
          expect((await page.request.patch(members + '/' + userId, { data: { role: 'viewer' } })).ok()).toBe(true);
          await expect(input(peer, 'Add reference image')).toHaveCount(0, { timeout: 15000 });
        }
        release();
        await expect(peer.getByText(change === 'delete shot' ? /Restore the shot before attaching/ : /Editing access changed.*not been attached/)).toBeVisible();
        await expect(peer.locator('.shot-reference[src^="/api/"]')).toHaveCount(0);
        if (change === 'delete shot') await button(peer, 'Restore shot').click();
        await expect(page.locator('.shot-reference[src^="/api/"]')).toHaveCount(0);
      } finally { release(); }
    } finally { await ctx.close(); }
  });
}

test('a stale review does not replace the baseline of a concurrently relinked shot', async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Moving coverage');
  await button(page, 'Go to script').click();
  await createShot(page, 'Street reference', 'A car leaves');
  await expect(shotStatus(page)).toContainText('Saved');
  const ctx = await browser.newContext();
  try {
    const peer = await ctx.newPage();
    await asAdmin(peer);
    await peer.goto('/p/' + projectId + '/d/' + docId);
    await button(peer, 'Shot list').click();
    await button(peer, '1-1 Moving coverage').click();
    await ctx.setOffline(true);
    await page.getByRole('row', { name: /Moving coverage/ }).getByRole('img', { name: 'Drag to reorder' })
      .dragTo(page.getByRole('row', { name: /Street reference/ }).getByRole('cell', { name: 'unspecified' }));
    const relink = page.getByRole('dialog', { name: 'Relink shot' });
    await relink.getByRole('checkbox', { name: 'A car leaves.' }).check();
    await relink.getByRole('button', { name: 'Relink', exact: true }).click();
    await expect(page.getByRole('button', { name: /2-\d Moving coverage/ })).toBeVisible();
    await expect(shotStatus(page)).toContainText('Saved');
    await button(peer, 'Mark reviewed').click();
    await ctx.setOffline(false);
    await expect(peer.getByRole('button', { name: /2-\d Moving coverage/ })).toBeVisible({ timeout: 20000 });
    await expect(shotStatus(peer)).toContainText('Saved');
    await expect(peer.getByRole('row', { name: /Moving coverage/ })).not.toContainText('Needs review');
    await button(peer, 'Go to script').click();
    await expect.poll(() => peer.evaluate(() => getSelection()?.toString())).toBe('A car leaves.');
  } finally { await ctx.close(); }
});

test('reconnecting an offline editor does not reintroduce a shot after document restore', async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Restored baseline');
  await expect(shotStatus(page)).toContainText('Saved');
  const exported = await page.request.get('/api/docs/' + docId + '/export/json');
  expect(exported.ok()).toBe(true);
  const archive = await exported.body();
  const ctx = await browser.newContext();
  try {
    const peer = await ctx.newPage();
    await asAdmin(peer);
    await peer.goto('/p/' + projectId + '/d/' + docId);
    await expect(peer.getByText('Saved & synced')).toBeVisible();
    await button(peer, 'Shot list').click();
    await button(peer, '1-1 Restored baseline').click();
    await ctx.setOffline(true);
    await button(peer, 'Duplicate shot').click();
    await expect(shotStatus(peer)).toContainText('2 shots');
    const restored = await page.request.post('/api/docs/' + docId + '/import?mode=restore', { multipart: {
      file: { name: 'Coverage.json', mimeType: 'application/json', buffer: archive },
    } });
    expect(restored.ok(), await restored.text()).toBe(true);
    await expect(shotStatus(page)).toContainText('1 shot');
    await ctx.setOffline(false);
    await expect(shotStatus(peer)).toContainText('Saved', { timeout: 20000 });
    await expect(shotStatus(page)).toContainText('1 shot');
    await expect(shotStatus(peer)).toContainText('1 shot');
  } finally { await ctx.close(); }
});

test('empty, cross-scene validation, omitted source, and recovery explain what to do', async ({ page }) => {
  await shotProject(page);
  const editor = page.locator('.pm-script:visible');
  await editor.press('Control+Home');
  await page.keyboard.press('Control+Shift+End');
  await button(page, 'Create shot from selection').click();
  await expect(page.getByText('Create separate shots for each scene.')).toBeVisible();
  await button(page, 'Shot list').click();
  await expect(page.getByText(/Select printable lines in the script/)).toBeVisible();
  await button(page, 'Open script').click();
  await createShot(page, 'Omission');
  await button(page, 'Go to script').click();
  await command(page, 'Omit scene (leave OMITTED placeholder)');
  const confirm = page.getByRole('dialog');
  if (await confirm.isVisible()) await confirm.getByRole('button', { name: /Omit/ }).click();
  await button(page, 'Shot list').click();
  await expect(page.getByRole('heading', { name: 'Removed from script' })).toBeVisible();
  await expect(page.getByText(/Restore the original lines or relink/)).toBeVisible();
  await button(page, 'Mark reviewed').click();
  await expect(page.getByRole('heading', { name: 'Removed from script' })).toBeVisible();
});

test('filtered state offers a direct way to clear the active filters', async ({ page }) => {
  await shotProject(page);
  await createShot(page, 'Coverage');
  await page.getByRole('textbox', { name: 'Search', exact: true }).fill('no match');
  await expect(page.getByText('No shots match these filters.')).toBeVisible();
  await expect(page.getByRole('button', { name: /Clear|Reset filters/ })).toBeVisible({ timeout: 2000 });
});

test('invalid estimate explains accepted values and retains the last valid value', async ({ page }) => {
  await shotProject(page);
  await createShot(page, 'Coverage');
  const estimate = input(page, 'Estimated minutes');
  await estimate.fill('12');
  await estimate.press('Tab');
  await expect(estimate).toHaveValue('12');
  await estimate.fill('-1');
  await estimate.press('Tab');
  await expect(estimate).toHaveValue('12');
  await expect(page.getByText(/0.{1,12}1440|Enter a valid estimate/)).toBeVisible({ timeout: 2000 });
});

test('shot list waits for collaboration data without claiming the source is gone', async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Waiting shot');
  await expect(shotStatus(page)).toContainText('Saved');
  const ctx = await browser.newContext({ storageState: await page.context().storageState() });
  try {
    const peer = await ctx.newPage();
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    await peer.routeWebSocket('**/collab', socket => {
      const server = socket.connectToServer();
      server.onMessage(message => { void hold.then(() => socket.send(message)); });
    });
    await peer.goto('/p/' + projectId + '/d/' + docId);
    await peer.getByRole('tab', { name: 'Shot list: Coverage', exact: true }).click();
    await expect(peer.getByRole('status').filter({ hasText: 'Loading shot list and script' })).toBeVisible();
    await expect(peer.getByText('Source unavailable', { exact: true })).toHaveCount(0);
    release();
    await expect(button(peer, '1-1 Waiting shot')).toBeVisible();
  } finally { await ctx.close(); }
});

test('a rejected image identifies the file and offers retry or cancellation', async ({ page }) => {
  await shotProject(page);
  await createShot(page, 'Coverage');
  await input(page, 'Add reference image').setInputFiles({
    name: 'bad.png', mimeType: 'image/png', buffer: Buffer.from('invalid image bytes'),
  });
  const state = page.getByRole('status').filter({ hasText: 'bad.png' });
  await expect(state).toContainText(/bad\.png · (?!Uploading|Queued).*(?:JPEG|PNG|image|decode)/i);
  await expect(state.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
  await state.getByRole('button', { name: 'Cancel upload', exact: true }).click();
  await expect(state).toHaveCount(0);
});

test('review identifies which covered line changed before acknowledgement', async ({ page }) => {
  await shotProject(page);
  await createShot(page, 'Changed action');
  await button(page, 'Go to script').click();
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe('The camera follows a private action.');
  await page.keyboard.type('The camera stops.');
  await expect(page.locator('.pm-script:visible .shot-mark')).toContainText('The camera stops.');
  await button(page, 'Shot list').click();
  const detail = page.getByRole('region', { name: 'Shot inspector' });
  await expect(detail).toContainText('line edited');
  await expect(detail).toContainText('The camera stops.', { timeout: 2000 });
});
