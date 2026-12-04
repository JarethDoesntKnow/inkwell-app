import { expect, test, type Page } from '@playwright/test';
import { createShot, shotProject } from './fixtures/shots';

// qa-s3a BUG REPRO (Critical, S24):
// When a peer reconnects after an unrelated script A is restored, replaceGeneration() clears
// inkwell:dirty:project:<id>:G0, advances inkwell:generation:project:<id> to G1, wipes old IDB,
// and holds the salvaged script B edits ONLY in RAM (next.pendingReplay).
// If the network drops or the user reloads before next.onSynced completes (reloading mid-replay),
// all salvaged offline edits for script B are silently and permanently lost with NO toast.

const B_TEXT = 'INT. KITCHEN - NIGHT\n\nMaya grabs a red umbrella.\n\nEXT. YARD - DAY\n\nThe dog barks.';
const LOST = 'Your offline edits were not saved because this document was restored or reimported.';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const summary = (page: Page) => page.locator('.shot-summary:visible');

function socket(page: Page, projectId: string, offline: boolean) {
  return page.evaluate(({ id, offline }) => {
    type Transport = { disconnect(): void; connect(): Promise<void>; heldConnect?: () => Promise<void> };
    const globals = globalThis as unknown as {
      __inkConns: Map<string, { provider: { configuration: { websocketProvider: Transport } } }>;
    };
    const transport = globals.__inkConns.get('project:' + id)!.provider.configuration.websocketProvider;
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
}

test('S24 BUG REPRO: reloading mid-replay silently loses salvaged offline edits to unaffected script B', async ({ page, browser }, info) => {
  test.setTimeout(90_000);
  const { projectId, docId: aId } = await shotProject(page);
  const imp = await page.request.post('/api/projects/' + projectId + '/import', {
    multipart: { file: { name: 'Second.fountain', mimeType: 'text/plain', buffer: Buffer.from(B_TEXT) } },
  });
  await expect(imp).toBeOK();
  const bId = (await imp.json()).document.id as string;

  // Script A gets one shot and we take a backup of A.
  await createShot(page, 'A master');
  await expect(summary(page)).toContainText('Saved');
  const backupA = await (await page.request.get('/api/docs/' + aId + '/export/json')).body();

  // Script B gets one shot online.
  await page.goto('/p/' + projectId + '/d/' + bId);
  await expect(page.locator('.pm-script:visible')).toContainText('red umbrella');
  await createShot(page, 'B master', 'red umbrella');
  await expect(summary(page)).toContainText('Saved');

  const peerContext = await browser.newContext({ storageState: await page.context().storageState() });
  try {
    const peer = await peerContext.newPage();
    await peer.goto('/p/' + projectId + '/d/' + bId);
    await expect(peer.locator('.pm-script:visible')).toContainText('red umbrella');
    await button(peer, 'Shot list').click();
    await button(peer, '1-1 B master').click();
    await expect(summary(peer)).toContainText('Saved');

    // Warm the Create shot modal chunk so creating a shot works offline.
    await button(peer, 'Go to script').click();
    await button(peer, 'Create shot from selection').click();
    await expect(peer.getByRole('dialog', { name: 'Create shot from selection' })).toBeVisible();
    await peer.keyboard.press('Escape');
    await button(peer, 'Shot list').click();

    // Peer goes offline and edits script B's shot + notes + adds a new shot on script B.
    await socket(peer, projectId, true);
    await peerContext.setOffline(true);
    await expect(summary(peer)).toContainText('Offline');
    await peer.locator('.shot-inspector:visible').getByLabel('Title', { exact: true }).fill('B offline title');
    await peer.locator('.shot-inspector:visible').getByLabel('Title', { exact: true }).press('Tab');
    await peer.locator('.shot-inspector:visible').getByLabel('Notes', { exact: true }).fill('B offline notes');
    await button(peer, 'Go to script').click();
    await createShot(peer, 'B offline new shot', 'dog barks');
    await expect(summary(peer)).toContainText('2 shots');

    // While peer is offline, restore unrelated script A (advances project generation 0 -> G1).
    const restoreRes = await page.request.post('/api/docs/' + aId + '/import?mode=restore', {
      multipart: { file: { name: 'A.json', mimeType: 'application/json', buffer: backupA } },
    });
    await expect(restoreRes).toBeOK();

    // Simulate a flaky network drop right as sync-replacements resolves, before G1 can finish syncing:
    // replaceGeneration() receives replacedDocs=[aId], extracts script B's replay into RAM,
    // clears dirty:0, writes generation=G1 to localStorage, wipes old IDB, and opens G1 offline.
    let sawSyncReplacements = false;
    await peer.route('**/api/projects/*/sync-replacements*', async route => {
      const response = await route.fetch();
      sawSyncReplacements = true;
      // Disconnect WS before fulfilling so the fresh G1 connection cannot complete onSynced yet.
      await socket(peer, projectId, true);
      await route.fulfill({ response });
    });

    // Bring peer online to initiate reconnect -> replacement:G1 -> sync-replacements.
    await peerContext.setOffline(false);
    await socket(peer, projectId, false);
    await expect.poll(() => sawSyncReplacements, { timeout: 15_000 }).toBe(true);
    // Wait until replaceGeneration has advanced localStorage to the new generation (mid-replay!).
    await expect.poll(() => peer.evaluate(pid => localStorage.getItem('inkwell:generation:project:' + pid), projectId), { timeout: 10_000 }).not.toBeNull();
    await expect.poll(() => peer.evaluate(pid => localStorage.getItem('inkwell:generation:project:' + pid), projectId), { timeout: 10_000 }).not.toBe('0');

    // User reloads the page mid-replay (with network back online).
    await peer.unroute('**/api/projects/*/sync-replacements*');
    await peer.reload();
    await expect(peer.locator('.shot-summary:visible, .pm-script:visible').first()).toBeVisible({ timeout: 20_000 });
    if (!(await summary(peer).isVisible())) await button(peer, 'Shot list').click();
    await expect(summary(peer)).toContainText('Saved', { timeout: 20_000 });

    await peer.screenshot({ path: info.outputPath('qa-s3a-reload-mid-replay.png'), fullPage: true });

    // Check whether any loss was announced — if edits were lost, silent loss violates S24.
    const toastVisible = await peer.getByText(LOST).isVisible().catch(() => false);
    const csvB = await (await page.request.get('/api/docs/' + bId + '/shot-list/csv?recovery=true')).text();
    expect(csvB, `Script B offline edits vanished after reload mid-replay (toastVisible=${toastVisible})`).toContain('B offline title');
    expect(csvB).toContain('B offline notes');
    expect(csvB).toContain('B offline new shot');
  } finally {
    await peerContext.close();
  }
});
