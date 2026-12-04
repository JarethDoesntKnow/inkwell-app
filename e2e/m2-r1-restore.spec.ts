import { expect, test, type Page } from '@playwright/test';
import { createShot, shotProject } from './fixtures/shots';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const summary = (page: Page) => page.locator('.shot-summary:visible');

for (const mode of ['restore', 'merge'] as const) {
  test(`in-place ${mode} rejects queued creates, duplicates, fields, notes and deletions`, async ({ page, browser }) => {
    const { docId, projectId } = await shotProject(page);
    await createShot(page, 'Master');
    await page.getByLabel('Notes', { exact: true }).fill('Saved notes');
    await button(page, 'Go to script').click();
    await createShot(page, 'Insert');
    await expect(summary(page)).toContainText('Saved');

    const base = '/api/docs/' + docId;
    const backup = await page.request.get(base + '/export/json');
    await expect(backup).toBeOK();
    const csv = async () => {
      const response = await page.request.get(base + '/shot-list/csv?recovery=true');
      await expect(response).toBeOK();
      return response.text();
    };
    const before = await csv();
    const context = await browser.newContext({ storageState: await page.context().storageState() });
    try {
      const peer = await context.newPage();
      await peer.goto('/p/' + projectId + '/d/' + docId);
      await peer.getByRole('tab', { name: 'Shot list: Coverage' }).click();
      await button(peer, '1-1 Master').click();
      await expect(summary(peer)).toContainText('Saved');
      await button(peer, 'Go to script').click();
      await button(peer, 'Create shot from selection').click();
      await expect(peer.getByRole('dialog', { name: 'Create shot from selection' })).toBeVisible();
      await peer.keyboard.press('Escape');
      await button(peer, 'Shot list').click();
      const socket = (offline: boolean) => peer.evaluate(({ id, offline }) => {
        type Transport = { disconnect(): void; connect(): Promise<void>; heldConnect?: () => Promise<void> };
        const globals = globalThis as unknown as {
          __inkConns: Map<string, { provider: { configuration: { websocketProvider: Transport } } }>;
        };
        const transport = globals.__inkConns.get('project:' + id)!.provider.configuration.websocketProvider;
        // A provider attached while offline would reconnect the shared socket. Hold connect()
        // until the test reconnects.
        if (offline) {
          transport.heldConnect ??= transport.connect;
          transport.connect = async () => {};
          transport.disconnect();
        } else {
          if (transport.heldConnect) transport.connect = transport.heldConnect;
          delete transport.heldConnect;
          void transport.connect();
        }
      }, { id: projectId, offline });
      // Close the socket before emulating offline so the close handshake completes.
      await socket(true);
      await context.setOffline(true);
      await expect(summary(peer)).toContainText('Offline');
      await peer.getByLabel('Title', { exact: true }).fill('Offline title');
      await peer.getByLabel('Title', { exact: true }).press('Tab');
      await peer.getByLabel('Notes', { exact: true }).fill('Offline notes');
      await button(peer, 'Duplicate shot').click();
      await peer.getByRole('button', { name: /^1-\d+ Insert$/ }).click();
      await button(peer, 'Delete shot').click();
      await button(peer, 'Go to script').click();
      await createShot(peer, 'Offline new shot');
      await expect(summary(peer)).toContainText('3 shots');
      expect(await csv()).toBe(before);

      const response = await page.request.post(base + '/import?mode=' + mode, { multipart: {
        file: { name: 'Coverage.json', mimeType: 'application/json', buffer: await backup.body() },
      } });
      await expect(response).toBeOK();
      await context.setOffline(false);
      await socket(false);
      await expect(summary(peer)).toContainText('Saved', { timeout: 20_000 });
      await expect(summary(peer)).toContainText('2 shots');
      expect(await csv()).toBe(before);
    } finally {
      await context.close();
    }
  });
}
