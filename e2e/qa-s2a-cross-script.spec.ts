import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { createShot, shotProject } from './fixtures/shots';

// qa-s2a: offline edits to script B's project data (shots, Breakdown) queued before an in-place
// import into script A, plus closed-tab silent-loss checks for both cross-script and same-script restores.

const B_TEXT = 'INT. KITCHEN - NIGHT\n\nMaya grabs a red umbrella and her leather jacket.\n\nEXT. YARD - DAY\n\nThe dog barks at the gate.';
const LOST = 'Your offline edits were not saved because this document was restored or reimported.';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const summary = (page: Page) => page.locator('.shot-summary:visible');

async function cmd(page: Page, name: string) {
  await page.keyboard.press('Control+p');
  await page.getByRole('dialog').getByRole('combobox').or(page.getByRole('dialog').getByRole('textbox')).first().fill(name);
  await page.keyboard.press('Enter');
}

async function select(page: Page, phrase: string) {
  await page.locator('.pm-script:visible').evaluate((root, phrase) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.textContent!.indexOf(phrase);
      if (i < 0) continue;
      (root as HTMLElement).focus();
      const r = document.createRange();
      r.setStart(n, i);
      r.setEnd(n, i + phrase.length);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(r);
      return;
    }
    throw new Error('phrase not found: ' + phrase);
  }, phrase);
}

async function breakdownMode(page: Page) {
  const on = page.getByRole('button', { name: /Breakdown mode/ });
  await page.waitForTimeout(400);
  if (!(await on.isVisible())) await cmd(page, 'Toggle breakdown mode');
  await expect(on).toHaveCount(1);
  await expect(page.locator('.modal')).toHaveCount(0);
}

async function tag(page: Page, phrase: string, category: string) {
  await select(page, phrase);
  const bubble = page.getByRole('dialog', { name: 'Breakdown tagger' });
  await expect(bubble).toBeVisible();
  await bubble.getByRole('button', { name: 'Tag as ' + category, exact: true }).click();
  await expect(bubble).toHaveCount(0);
}

/** Close the shared socket and hold reconnects (same technique as m2-r1-restore.spec.ts). */
function socket(page: Page, projectId: string, offline: boolean) {
  return page.evaluate(({ id, offline }) => {
    type Transport = { disconnect(): void; connect(): Promise<void>; heldConnect?: () => Promise<void> };
    const globals = globalThis as unknown as { __inkConns: Map<string, { provider: { configuration: { websocketProvider: Transport } } }> };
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

async function twoScripts(page: Page) {
  const { projectId, aId, bId } = await (async () => {
    const { projectId, docId: aId } = await shotProject(page);
    const imported = await page.request.post('/api/projects/' + projectId + '/import', { multipart: {
      file: { name: 'Second.fountain', mimeType: 'text/plain', buffer: Buffer.from(B_TEXT) },
    } });
    await expect(imported).toBeOK();
    const bId = (await imported.json()).document.id as string;
    return { projectId, aId, bId };
  })();
  return { projectId, aId, bId };
}

const shotsCsv = async (page: Page, docId: string) => {
  const r = await page.request.get('/api/docs/' + docId + '/shot-list/csv?recovery=true');
  await expect(r).toBeOK();
  return r.text();
};
const elementsCsv = async (page: Page, docId: string) => (await page.request.get('/api/docs/' + docId + '/breakdown/elements.csv')).text();
const breakdownCsv = async (page: Page, docId: string) => (await page.request.get('/api/docs/' + docId + '/breakdown/sheets.csv')).text();
const scriptJson = async (page: Page, docId: string) => (await page.request.get('/api/docs/' + docId + '/export/json')).text();

for (const mode of ['none (control)', 'restore', 'merge'] as const) {
  test(`in-place ${mode} of script A keeps a peer's offline shot and Breakdown edits to script B`, async ({ page, browser }, info) => {
    test.setTimeout(120_000);
    const { projectId, aId, bId } = await twoScripts(page);
    // Script A has one shot. Script B has one shot and one tagged element, made online.
    await createShot(page, 'A master');
    await expect(summary(page)).toContainText('Saved');
    const backupA = await (await page.request.get('/api/docs/' + aId + '/export/json')).body();
    await page.goto('/p/' + projectId + '/d/' + bId);
    await expect(page.locator('.pm-script:visible')).toContainText('red umbrella');
    await createShot(page, 'B master', 'red umbrella');
    await page.locator('.shot-inspector:visible').getByLabel('Notes', { exact: true }).fill('B online notes');
    await expect(summary(page)).toContainText('Saved');
    await button(page, 'Go to script').click();
    await breakdownMode(page);
    await tag(page, 'red umbrella', 'Props');
    await expect.poll(() => elementsCsv(page, bId)).toContain('Red umbrella');

    const peerContext = await browser.newContext({ storageState: await page.context().storageState() });
    try {
      const peer = await peerContext.newPage();
      await peer.goto('/p/' + projectId + '/d/' + bId);
      await expect(peer.locator('.pm-script:visible')).toContainText('red umbrella');
      await breakdownMode(peer);
      await button(peer, 'Shot list').click();
      await button(peer, '1-1 B master').click();
      await expect(summary(peer)).toContainText('Saved');
      await button(peer, 'Go to script').click();

      // builder: Let the fresh peer's service worker finish caching lazy UI before disconnecting.
      await expect.poll(() => peer.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 15_000 }).toBe(true);
      await socket(peer, projectId, true);
      await peerContext.setOffline(true);
      // Offline edits, all to script B.
      await tag(peer, 'leather jacket', 'Wardrobe');
      await expect(peer.locator('.pm-script:visible .tag')).toHaveCount(2);
      // Project-level Breakdown edits: manual (untagged) element, scene note, and element status.
      await peer.keyboard.press('Control+Alt+k');
      const sheet1 = peer.getByRole('article', { name: 'Breakdown sheet for scene 1' });
      await expect(sheet1).toBeVisible();
      await sheet1.getByLabel('Element to add to this scene').fill('Smoke machine');
      await sheet1.getByLabel('Element to add to this scene').press('Enter');
      await expect(sheet1).toContainText('Smoke machine');
      await sheet1.getByLabel('Notes for this scene').fill('B offline breakdown scene note');
      await sheet1.getByRole('button', { name: /^Red umbrella/ }).click();
      await peer.locator('.entity-page:visible').getByRole('combobox', { name: 'Status' }).selectOption('Sourced');
      await peer.getByRole('tab', { name: 'Second', exact: true }).click();
      await expect(peer.locator('.pm-script:visible')).toContainText('red umbrella');
      await button(peer, 'Shot list').click();
      await button(peer, '1-1 B master').click();
      await expect(summary(peer)).toContainText('Offline');
      await peer.locator('.shot-inspector:visible').getByLabel('Title', { exact: true }).fill('B offline title');
      await peer.locator('.shot-inspector:visible').getByLabel('Title', { exact: true }).press('Tab');
      await peer.locator('.shot-inspector:visible').getByLabel('Notes', { exact: true }).fill('B offline notes');
      await button(peer, 'Go to script').click();
      await createShot(peer, 'B offline shot', 'dog barks');
      await expect(summary(peer)).toContainText('2 shots');
      await button(peer, 'Go to script').click();
      await peer.locator('.pm-script:visible .el').filter({ hasText: 'dog barks' }).click();
      await peer.keyboard.press('End');
      await peer.keyboard.press('Enter');
      await peer.keyboard.insertText('OFFLINE B LINE');
      await expect(peer.locator('.pm-script:visible')).toContainText('OFFLINE B LINE');
      await peer.waitForTimeout(500);

      // Owner imports script A in place while the peer is offline.
      if (mode !== 'none (control)') {
        const response = await page.request.post('/api/docs/' + aId + '/import?mode=' + mode, { multipart: {
          file: { name: 'Coverage.json', mimeType: 'application/json', buffer: backupA },
        } });
        await expect(response).toBeOK();
      }

      await peerContext.setOffline(false);
      await socket(peer, projectId, false);
      const toast = peer.getByText(LOST);
      await expect.poll(async () => (await peer.getByText('Saved & synced').isVisible()) || (await toast.isVisible()), { timeout: 25_000 }).toBe(true);
      await peer.waitForTimeout(3000);

      const shots = await shotsCsv(page, bId);
      const elements = await elementsCsv(page, bId);
      const sheets = await breakdownCsv(page, bId);
      const json = await scriptJson(page, bId);
      mkdirSync(info.outputDir, { recursive: true });
      writeFileSync(info.outputPath('script-b.json'), json);
      const measured = {
        lostToastShown: await toast.isVisible(),
        shotTitleKept: shots.includes('B offline title'),
        shotNotesKept: shots.includes('B offline notes'),
        newShotKept: shots.includes('B offline shot'),
        breakdownTaggedElementKept: elements.includes('Leather jacket'),
        breakdownManualElementKept: elements.includes('Smoke machine') || sheets.includes('Smoke machine'),
        breakdownSceneNoteKept: sheets.includes('B offline breakdown scene note') || json.includes('B offline breakdown scene note'),
        breakdownStatusKept: /Red umbrella[^\n]*Sourced/.test(elements),
        scriptLineKept: json.includes('OFFLINE B LINE'),
        tagMarkInScript: /leather jacket[^]*?elementId|elementId[^]*?leather jacket/i.test(json) && (json.match(/"tags?"/g)?.length ?? 0) > 0,
        scriptAShotsCsv: await shotsCsv(page, aId),
      };
      await peer.screenshot({ path: info.outputPath('peer-after-reconnect.png') });
      await page.goto('/p/' + projectId + '/d/' + bId);
      await expect(page.locator('.pm-script:visible')).toContainText('red umbrella');
      await page.screenshot({ path: info.outputPath('owner-script-b.png') });
      const ownerTags = await page.locator('.pm-script:visible .tag').allTextContents();
      await info.attach('measured.json', { body: JSON.stringify({ ...measured, ownerTagsInB: ownerTags, shots, elements, sheets }, null, 2), contentType: 'application/json' });
      console.log('qa-s2a measured ' + mode + ': ' + JSON.stringify({ ...measured, scriptAShotsCsv: undefined, ownerTagsInB: ownerTags }));

      // Expected: an import into A leaves B's queued edits intact.
      expect.soft(measured.shotTitleKept, 'B shot title edit').toBe(true);
      expect.soft(measured.shotNotesKept, 'B shot notes edit').toBe(true);
      expect.soft(measured.newShotKept, 'new B shot').toBe(true);
      expect.soft(measured.breakdownTaggedElementKept, 'B Breakdown tagged element').toBe(true);
      expect.soft(measured.breakdownManualElementKept, 'B Breakdown manual element').toBe(true);
      expect.soft(measured.breakdownSceneNoteKept, 'B Breakdown scene note').toBe(true);
      expect.soft(measured.breakdownStatusKept, 'B Breakdown element status').toBe(true);
      expect.soft(measured.scriptLineKept, 'B script text').toBe(true);
      if (ownerTags.includes('leather jacket')) expect.soft(elements, 'tag without element').toContain('Leather jacket');
      expect(measured.scriptAShotsCsv).toContain('A master');
    } finally {
      await peerContext.close();
    }
  });
}

for (const variant of ['no import (control)', 'import into script A'] as const) {
  test(`offline B shot notes from a closed tab survive reopening after ${variant}`, async ({ page, browser }) => {
    test.setTimeout(90_000);
    const { projectId, aId, bId } = await twoScripts(page);
    const backupA = await (await page.request.get('/api/docs/' + aId + '/export/json')).body();
    await page.goto('/p/' + projectId + '/d/' + bId);
    await expect(page.locator('.pm-script:visible')).toContainText('red umbrella');
    await createShot(page, 'B master', 'red umbrella');
    await expect(summary(page)).toContainText('Saved');

    const peerContext = await browser.newContext({ storageState: await page.context().storageState() });
    try {
      let peer = await peerContext.newPage();
      await peer.goto('/p/' + projectId + '/d/' + bId);
      await button(peer, 'Shot list').click();
      await button(peer, '1-1 B master').click();
      await expect(summary(peer)).toContainText('Saved');
      await socket(peer, projectId, true);
      await peerContext.setOffline(true);
      await peer.locator('.shot-inspector:visible').getByLabel('Notes', { exact: true }).fill('Notes typed offline before closing');
      await expect(summary(peer)).toContainText('Offline');
      await peer.waitForTimeout(1500);
      await peer.close();

      if (variant === 'import into script A') {
        const response = await page.request.post('/api/docs/' + aId + '/import?mode=restore', { multipart: {
          file: { name: 'Coverage.json', mimeType: 'application/json', buffer: backupA },
        } });
        await expect(response).toBeOK();
      }
      await peerContext.setOffline(false);
      peer = await peerContext.newPage();
      await peer.goto('/p/' + projectId + '/d/' + bId);
      await expect(peer.getByText('Saved & synced')).toBeVisible({ timeout: 20_000 });
      await peer.waitForTimeout(3000);
      const kept = (await shotsCsv(page, bId)).includes('Notes typed offline before closing');
      const warned = await peer.getByText(LOST).isVisible();
      console.log('qa-s2a closed-tab ' + variant + ': ' + JSON.stringify({ kept, warned }));
      expect(kept || warned, 'offline notes neither saved nor reported lost').toBe(true);
      expect(kept, 'offline notes to an unrelated script').toBe(true);
    } finally {
      await peerContext.close();
    }
  });
}

test('S22 closed-tab offline edits to the restored script do not resurrect, and notify the user when dropped', async ({ page, browser }) => {
  test.setTimeout(90_000);
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Restored master');
  await page.locator('.shot-inspector:visible').getByLabel('Notes', { exact: true }).fill('Original server notes');
  await expect(summary(page)).toContainText('Saved');
  const backup = await (await page.request.get('/api/docs/' + docId + '/export/json')).body();

  const peerContext = await browser.newContext({ storageState: await page.context().storageState() });
  try {
    let peer = await peerContext.newPage();
    await peer.goto('/p/' + projectId + '/d/' + docId);
    await button(peer, 'Shot list').click();
    await button(peer, '1-1 Restored master').click();
    await expect(summary(peer)).toContainText('Saved');
    await socket(peer, projectId, true);
    await peerContext.setOffline(true);
    await peer.locator('.shot-inspector:visible').getByLabel('Notes', { exact: true }).fill('Stale closed-tab notes');
    await expect(summary(peer)).toContainText('Offline');
    await peer.waitForTimeout(1500);
    await peer.close();

    const restored = await page.request.post('/api/docs/' + docId + '/import?mode=restore', { multipart: {
      file: { name: 'Coverage.json', mimeType: 'application/json', buffer: backup },
    } });
    await expect(restored).toBeOK();

    await peerContext.setOffline(false);
    peer = await peerContext.newPage();
    await peer.goto('/p/' + projectId + '/d/' + docId);
    await expect(peer.getByText('Saved & synced')).toBeVisible({ timeout: 20_000 });
    await peer.waitForTimeout(2500);

    const csvAfter = await shotsCsv(page, docId);
    // S22 holds: restored notes are intact and stale closed-tab notes did not overwrite them.
    expect(csvAfter).toContain('Original server notes');
    expect(csvAfter).not.toContain('Stale closed-tab notes');
    // Sibling bug check: the user must be warned that their persisted offline edits were discarded.
    const warned = await peer.getByText(LOST).isVisible();
    console.log('qa-s2a same-script closed-tab restore: ' + JSON.stringify({ warned }));
    expect(warned, 'reopening after restore silently dropped persisted offline edits without warning').toBe(true);
  } finally {
    await peerContext.close();
  }
});
