import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { createShot, shotProject } from './fixtures/shots';
import { newUserContext } from './helpers';

const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: true });
const inspector = (page: Page) => page.locator('.shot-inspector:visible');
const summary = (page: Page) => page.locator('.shot-summary:visible');
const line = (page: Page, text: string) => page.locator('.pm-script:visible .el').filter({ hasText: text });
const file = async () => ({
  name: 'reference.png',
  mimeType: 'image/png',
  buffer: await sharp({ create: { width: 12, height: 12, channels: 3, background: 'blue' } }).png().toBuffer(),
});


async function setOffline(ctx: BrowserContext, page: Page, projectId: string, offline: boolean) {
  if (offline) await ctx.setOffline(true);
  else await ctx.setOffline(false);
  // Chromium's network emulation leaves existing WebSockets open until they time out.
  await page.evaluate(({ projectId, offline }) => {
    type Socket = { disconnect(): void; connect(): Promise<void> };
    const connections = (globalThis as unknown as {
      __inkConns: Map<string, { provider: { configuration: { websocketProvider: Socket } } }>;
    }).__inkConns;
    const socket = connections.get('project:' + projectId)!.provider.configuration.websocketProvider;
    if (offline) socket.disconnect();
    else void socket.connect();
  }, { projectId, offline });
}

async function member(owner: Page, browser: Browser, projectId: string, docId: string, role: 'editor' | 'viewer' | 'commenter') {
  const email = `qa-s1b-${role}-${randomUUID()}@example.com`;
  const peer = await newUserContext(browser, 'Shot crew', email);
  const response = await owner.request.post(`/api/projects/${projectId}/members`, { data: { email, role } });
  expect(response.ok(), await response.text()).toBe(true);
  const { user } = await (await peer.page.request.get('/api/me')).json();
  await peer.page.goto(`/p/${projectId}/d/${docId}`);
  await expect(line(peer.page, 'private action')).toBeVisible();
  return { ...peer, path: `/api/projects/${projectId}/members/${user.id}` };
}

async function openMaster(page: Page) {
  await button(page, 'Shot list').click();
  await button(page, '1-1 Master').click();
}

for (const role of ['viewer', 'commenter'] as const) {
  test(`S13 ${role} loses mutations through UI, HTTP and offline sync after downgrade`, async ({ page, browser }, info) => {
    const { projectId, docId } = await shotProject(page);
    await createShot(page, 'Master');
    const { ctx, page: peer, path } = await member(page, browser, projectId, docId, 'editor');
    try {
      await openMaster(peer);
      await expect(summary(peer)).toContainText('Saved');
      await setOffline(ctx, peer, projectId, true);
      await expect(summary(peer)).toContainText('Offline');
      await inspector(peer).getByRole('textbox', { name: 'Notes' }).fill('Rejected offline note');
      await inspector(peer).getByLabel('Angle').selectOption('overhead');
      expect((await page.request.patch(path, { data: { role } })).ok()).toBe(true);
      await setOffline(ctx, peer, projectId, false);
      await expect(button(peer, 'Delete shot')).toHaveCount(0, { timeout: 20_000 });
      await expect(inspector(peer).getByText('Master', { exact: true })).toBeVisible();
      await expect(inspector(peer).getByLabel('Add reference image')).toHaveCount(0);
      await expect(inspector(peer)).not.toContainText('Rejected offline note');
      await peer.screenshot({ path: info.outputPath(role + '.png') });

      const media = await peer.request.post(`/api/projects/${projectId}/production-media`, {
        multipart: { docId, file: await file() },
      });
      expect(media.status()).toBe(403);
      const share = await peer.request.post(`/api/projects/${projectId}/share-links`, { data: { kind: 'shot-list', docId } });
      expect(share.status()).toBe(403);
      const csv = await peer.request.get(`/api/docs/${docId}/shot-list/csv`);
      expect(csv.ok()).toBe(true);
      const saved = await csv.text();
      expect(saved).toContain('Master');
      expect(saved).not.toMatch(/Rejected offline note|overhead/);
      await expect(inspector(page).getByLabel('Angle')).toHaveValue('unspecified');
      await expect(inspector(page).getByRole('textbox', { name: 'Notes' })).toHaveValue('');
      await button(peer, 'Open script').click();
      await line(peer, 'private action').click();
      await expect(button(peer, 'Create shot from selection')).toHaveCount(0);
    } finally { await ctx.close(); }
  });
}

test('S13 locked lines refuse new coverage and relink with no changes to the shot', async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Master');
  await button(page, 'Go to script').click();
  await line(page, 'A car leaves.').click();
  await page.keyboard.press('Control+p');
  const palette = page.getByRole('dialog');
  await palette.getByRole('combobox').or(palette.getByRole('textbox')).first().fill('Lock / unlock line');
  await palette.getByText('Lock / unlock line', { exact: true }).click();
  await expect(line(page, 'A car leaves.')).toHaveClass(/locked-me/);

  const { ctx, page: peer } = await member(page, browser, projectId, docId, 'editor');
  try {
    await expect(line(peer, 'A car leaves.')).toHaveClass(/locked-other/);
    await line(peer, 'A car leaves.').click();
    await button(peer, 'Create shot from selection').click();
    await expect(peer.getByText(/locked/i).filter({ hasText: /line/i }).last()).toBeVisible();
    await expect(peer.getByRole('dialog', { name: 'Create shot from selection' })).toHaveCount(0);
    await openMaster(peer);
    await button(peer, 'Split right').click();
    await button(peer, 'Open script').first().click();
    await line(peer, 'A car leaves.').click();
    await button(peer, 'Relink to selection').click();
    await expect(peer.getByRole('dialog', { name: 'Relink shot' })).toHaveCount(0);
    await expect(inspector(peer)).toContainText('INT. TEST ROOM - DAY');
    await expect(summary(peer)).toContainText('1 shot');
    await expect(button(page, 'Shot list')).toBeVisible();
    await button(page, 'Shot list').click();
    await expect(inspector(page)).toContainText('INT. TEST ROOM - DAY');
    await expect(summary(page)).toContainText('1 shot');
  } finally { await ctx.close(); }
});

for (const action of ['delete', 'downgrade', 'cancel'] as const) {
  test(`S16 an upload response released after ${action} cannot publish a reference`, async ({ page, browser }, info) => {
    const { projectId, docId } = await shotProject(page);
    await createShot(page, 'Master');
    await inspector(page).getByRole('textbox', { name: 'Notes' }).fill('Keep the shot data');
    const { ctx, page: peer, path } = await member(page, browser, projectId, docId, 'editor');
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let stored = 0;
    const receivedAssetIds: string[] = [];
    const endpoint = `/api/projects/${projectId}/production-media`;
    try {
      await openMaster(peer);
      await expect(inspector(peer).getByRole('textbox', { name: 'Notes' })).toHaveValue('Keep the shot data');
      await peer.route('**' + endpoint, async route => {
        const result = await route.fetch();
        stored = result.status();
        if (result.ok()) receivedAssetIds.push((await result.json()).assetId);
        await gate;
        await route.fulfill({ response: result }).catch(() => {});
      });
      await peer.getByLabel('Add reference image').setInputFiles(await file());
      await expect.poll(() => stored).toBe(201);
      await expect(peer.getByText('reference.png · Uploading')).toBeVisible();
      if (action === 'delete') {
        await button(page, 'Delete shot').click();
        await expect(button(peer, 'Restore shot')).toBeVisible();
      } else if (action === 'downgrade') {
        expect((await page.request.patch(path, { data: { role: 'viewer' } })).ok()).toBe(true);
        await expect(peer.getByLabel('Add reference image')).toHaveCount(0);
      } else {
        await button(peer, 'Cancel upload').click();
        await expect(peer.getByText(/reference\.png/)).toHaveCount(0);
      }
      release();
      if (action === 'delete') {
        await expect(peer.getByText(/Restore the shot before attaching/)).toBeVisible();
        await peer.screenshot({ path: info.outputPath('deleted-upload.png') });
        await button(page, 'Restore shot').click();
        await expect(inspector(peer).getByRole('textbox', { name: 'Notes' })).toHaveValue('Keep the shot data');
        // Explicit retry may attach the retained asset once the shot is restored.
        await button(peer, 'Retry').click();
        await expect(peer.locator('.shot-reference[src^="/api/"]:visible')).toHaveCount(1);
        await expect(page.locator('.shot-reference[src^="/api/"]:visible')).toHaveCount(1);
        expect(receivedAssetIds).toHaveLength(2);
        expect(new Set(receivedAssetIds).size).toBe(1);
      } else {
        if (action === 'downgrade') await expect(peer.getByText(/Editing access changed/)).toBeVisible();
        await expect(page.locator('.shot-reference:visible')).toHaveCount(0);
        await expect(peer.locator('.shot-reference[src^="/api/"]:visible')).toHaveCount(0);
        await expect(inspector(page).getByRole('textbox', { name: 'Notes' })).toHaveValue('Keep the shot data');
      }
    } finally {
      release();
      await ctx.close();
    }
  });
}
