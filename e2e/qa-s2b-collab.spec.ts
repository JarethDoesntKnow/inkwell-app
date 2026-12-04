import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import * as Y from 'yjs';
import WebSocket from 'ws';
import { HocuspocusProvider } from '@hocuspocus/provider';
import { productionText, projectShots, shotSources, writeFields } from '@inkwell/shared/modules/shot-list';
import { createShot, shotProject } from './fixtures/shots';
import { newUserContext } from './helpers';

const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: true });
const inspector = (page: Page) => page.getByRole('region', { name: 'Shot inspector' });
const summary = (page: Page) => page.locator('.shot-summary:visible');
const line = (page: Page, text: string) => page.locator('.pm-script:visible .el').filter({ hasText: text });
const png = (background = 'navy') => sharp({ create: { width: 12, height: 12, channels: 3, background } }).png().toBuffer();

type Raw = { doc: Y.Doc; provider: HocuspocusProvider; failure?: string; close(): void };
async function raw(page: Page, name: string, tokenOverride?: string, generation: string | null = '0'): Promise<Raw> {
  const session = tokenOverride ?? (await page.context().cookies()).find(c => c.name.includes('session'))!.value;
  const doc = new Y.Doc();
  const socket: Raw = {
    doc,
    provider: new HocuspocusProvider({
      url: `ws://localhost:${process.env.E2E_PORT}/collab`, name, document: doc, WebSocketPolyfill: WebSocket,
      token: generation === null ? session : session + ':' + generation,
      onAuthenticationFailed: ({ reason }) => { socket.failure = reason; },
    }),
    close() { socket.provider.destroy(); doc.destroy(); },
  };
  return socket;
}

async function addMember(owner: Page, browser: Browser, projectId: string, docId: string, role: 'editor' | 'viewer' | 'commenter') {
  const email = `qa-s2b-${role}-${randomUUID()}@example.com`;
  const peer = await newUserContext(browser, `User ${role}`, email);
  const res = await owner.request.post(`/api/projects/${projectId}/members`, { data: { email, role } });
  expect(res.ok(), await res.text()).toBe(true);
  const { user } = await (await peer.page.request.get('/api/me')).json();
  await peer.page.goto(`/p/${projectId}/d/${docId}`);
  await expect(line(peer.page, 'private action')).toBeVisible();
  return { ...peer, userId: user.id as string, memberPath: `/api/projects/${projectId}/members/${user.id}` };
}

async function setProjectOffline(page: Page, ctx: BrowserContext, projectId: string, offline: boolean) {
  if (offline) {
    await page.evaluate((id) => {
      type Transport = { disconnect(): void; connect(): Promise<void>; heldConnect?: () => Promise<void> };
      const globals = globalThis as unknown as {
        __inkConns: Map<string, { provider: { configuration: { websocketProvider: Transport } } }>;
      };
      const transport = globals.__inkConns.get('project:' + id)!.provider.configuration.websocketProvider;
      transport.heldConnect ??= transport.connect;
      transport.connect = async () => {};
      transport.disconnect();
    }, projectId);
    await ctx.setOffline(true);
    await expect(summary(page)).toContainText('Offline');
  } else {
    await ctx.setOffline(false);
    await page.evaluate((id) => {
      type Transport = { disconnect(): void; connect(): Promise<void>; heldConnect?: () => Promise<void> };
      const globals = globalThis as unknown as {
        __inkConns: Map<string, { provider: { configuration: { websocketProvider: Transport } } }>;
      };
      const transport = globals.__inkConns.get('project:' + id)!.provider.configuration.websocketProvider;
      if (transport.heldConnect) transport.connect = transport.heldConnect;
      delete transport.heldConnect;
      void transport.connect();
    }, projectId);
    await expect(summary(page)).toContainText('Saved', { timeout: 20_000 });
  }
}

test('S5 two users edit live and both go offline, then reconnect and converge cleanly', async ({ page, browser }, info) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Master');
  await expect(summary(page)).toContainText('Saved');
  const peer = await addMember(page, browser, projectId, docId, 'editor');
  try {
    await button(peer.page, 'Shot list').click();
    await button(peer.page, '1-1 Master').click();
    await expect(summary(peer.page)).toContainText('Saved');

    // Live simultaneous edits to different fields and notes.
    await inspector(page).getByLabel('Size').selectOption('CU');
    await inspector(peer.page).getByLabel('Movement').selectOption('dolly');
    await inspector(page).getByRole('textbox', { name: 'Notes' }).click();
    await page.keyboard.type('Owner live. ');
    await expect(inspector(peer.page).getByLabel('Size')).toHaveValue('CU');
    await expect(inspector(page).getByLabel('Movement')).toHaveValue('dolly');
    await expect(inspector(peer.page).getByRole('textbox', { name: 'Notes' })).toHaveValue('Owner live. ');

    // Both users go offline and make independent + conflicting edits.
    await setProjectOffline(page, page.context(), projectId, true);
    await setProjectOffline(peer.page, peer.ctx, projectId, true);

    await inspector(page).getByLabel('Camera').fill('ARRI Alexa');
    await inspector(page).getByLabel('Camera').press('Tab');
    await inspector(page).getByLabel('Angle').selectOption('low');
    await inspector(page).getByRole('textbox', { name: 'Notes' }).click();
    await page.keyboard.press('End');
    await page.keyboard.type('Owner offline.');

    await inspector(peer.page).getByLabel('Lighting').fill('HMI 4K');
    await inspector(peer.page).getByLabel('Lighting').press('Tab');
    await inspector(peer.page).getByLabel('Angle').selectOption('high');
    await inspector(peer.page).getByRole('textbox', { name: 'Notes' }).click();
    await peer.page.keyboard.press('Home');
    await peer.page.keyboard.type('Peer offline. ');

    // Reconnect both and verify convergence on every field and notes.
    await setProjectOffline(page, page.context(), projectId, false);
    await setProjectOffline(peer.page, peer.ctx, projectId, false);

    await expect(inspector(page).getByLabel('Camera')).toHaveValue('ARRI Alexa');
    await expect(inspector(peer.page).getByLabel('Camera')).toHaveValue('ARRI Alexa');
    await expect(inspector(page).getByLabel('Lighting')).toHaveValue('HMI 4K');
    await expect(inspector(peer.page).getByLabel('Lighting')).toHaveValue('HMI 4K');
    // builder: Read both peers on each poll so the expected value follows the merge.
    await expect.poll(async () => {
      const [a, b] = await Promise.all([
        inspector(page).getByLabel('Angle').inputValue(),
        inspector(peer.page).getByLabel('Angle').inputValue(),
      ]);
      return /^(low|high)$/.test(a) && a === b;
    }).toBe(true);
    const angleA = await inspector(page).getByLabel('Angle').inputValue();
    expect(await inspector(peer.page).getByLabel('Angle').inputValue()).toBe(angleA);

    // Concurrent Y.Text notes preserve both users' contributions and match.
    await expect(inspector(page).getByRole('textbox', { name: 'Notes' })).toHaveValue(/Owner live\./);
    await expect(inspector(page).getByRole('textbox', { name: 'Notes' })).toHaveValue(/Owner offline\./);
    await expect(inspector(page).getByRole('textbox', { name: 'Notes' })).toHaveValue(/Peer offline\./);
    const notesA = await inspector(page).getByRole('textbox', { name: 'Notes' }).inputValue();
    await expect(inspector(peer.page).getByRole('textbox', { name: 'Notes' })).toHaveValue(notesA);

    const csv = await (await page.request.get(`/api/docs/${docId}/shot-list/csv`)).text();
    expect(csv).toContain('ARRI Alexa');
    expect(csv).toContain('HMI 4K');
    expect(csv).toContain(angleA);
    await page.screenshot({ path: info.outputPath('s5-converged.png') });
  } finally {
    await page.context().setOffline(false).catch(() => {});
    await peer.ctx.close();
  }
});

test('S6 concurrent review, relink, reorder and delete converge without duplicates or implicit restoration', async ({ page, browser }, info) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Alpha', 'private action');
  await button(page, 'Go to script').click();
  await createShot(page, 'Beta', 'private action');
  await button(page, 'Go to script').click();
  await createShot(page, 'Gamma', 'private action');
  await expect(summary(page)).toContainText('3 shots');
  await expect(summary(page)).toContainText('Saved');

  const peer = await addMember(page, browser, projectId, docId, 'editor');
  try {
    // Edit the script line so Alpha/Beta/Gamma need review.
    await line(peer.page, 'private action').click();
    await peer.page.keyboard.press('End');
    await peer.page.keyboard.type(' Revised.');
    await expect(peer.page.getByText('Saved & synced')).toBeVisible();
    await expect(page.getByText('Needs review').first()).toBeVisible();

    // Open split view on owner so owner can relink Alpha while offline.
    await button(page, 'Split right').click();
    await page.getByRole('button', { name: 'Open script', exact: true }).first().click();
    await expect(line(page, 'A car leaves.')).toBeVisible();

    // Open Shot list on peer.
    await button(peer.page, 'Shot list').click();
    await expect(summary(peer.page)).toContainText('3 shots');
    await expect(summary(peer.page)).toContainText('Saved');

    // Both go offline.
    await setProjectOffline(page, page.context(), projectId, true);
    await setProjectOffline(peer.page, peer.ctx, projectId, true);

    // 1) Concurrent review + relink on Alpha:
    // Owner relinks Alpha to Scene 2 ("A car leaves.").
    await page.getByRole('button', { name: /Alpha$/ }).click();
    await line(page, 'A car leaves.').click();
    await button(page, 'Relink to selection').click();
    const relinkDialog = page.getByRole('dialog', { name: 'Relink shot' });
    await expect(relinkDialog).toBeVisible();
    await relinkDialog.getByRole('button', { name: 'Relink', exact: true }).click();
    await expect(relinkDialog).toBeHidden();

    // Peer marks Alpha reviewed on the OLD generation.
    await peer.page.getByRole('button', { name: /Alpha$/ }).click();
    await button(peer.page, 'Mark reviewed').click();

    // 2) Concurrent delete + reorder on Beta & Gamma:
    // Owner deletes Beta; Peer moves Gamma earlier (before Beta).
    await page.getByRole('button', { name: /Beta$/ }).click();
    await button(page, 'Delete shot').click();

    await peer.page.getByRole('button', { name: /Gamma$/ }).click();
    await button(peer.page, 'Move earlier').click();

    // Reconnect both and verify convergence!
    await setProjectOffline(page, page.context(), projectId, false);
    await setProjectOffline(peer.page, peer.ctx, projectId, false);

    // Wait for both to reflect 2 active shots (Alpha in Scene 2, Gamma in Scene 1) and Beta staying deleted in recovery.
    await expect(summary(page)).toContainText('2 shots');
    await expect(summary(peer.page)).toContainText('2 shots');

    // Active rows order & labels must be identical on both pages and have no duplicate IDs/titles.
    const rowLabels = async (p: Page) => p.locator('.shot-rows:visible tbody tr th button').allTextContents();
    await expect.poll(async () => rowLabels(peer.page)).toEqual(await rowLabels(page));
    const labels = await rowLabels(page);
    expect(labels.filter(l => l.includes('Alpha'))).toHaveLength(1);
    expect(labels.filter(l => l.includes('Beta'))).toHaveLength(1);
    expect(labels.filter(l => l.includes('Gamma'))).toHaveLength(1);

    // Alpha moved to Scene 2 (2-1) and is reviewed (stale review of old gen did NOT corrupt or unreview it).
    await peer.page.getByRole('button', { name: '2-1 Alpha' }).click();
    await expect(inspector(peer.page)).toContainText('EXT. STREET - NIGHT');
    await expect(inspector(peer.page)).not.toContainText('line edited');

    // Beta stays deleted (NOT implicitly restored by peer's concurrent reorder).
    await peer.page.getByRole('button', { name: /Beta$/ }).click();
    await expect(button(peer.page, 'Restore shot')).toBeVisible();

    // CSV also confirms no duplicate shot IDs.
    const csv = await (await page.request.get(`/api/docs/${docId}/shot-list/csv?recovery=true`)).text();
    const ids = csv.trim().split('\n').slice(1).map(row => row.split(',')[0]);
    expect(new Set(ids).size).toBe(3);
    expect(ids).toHaveLength(3);
    await peer.page.screenshot({ path: info.outputPath('s6-concurrent-converged.png') });
  } finally {
    await page.context().setOffline(false).catch(() => {});
    await peer.ctx.close();
  }
});

test('S13 viewer and commenter roles are read-only in UI and sync; live demotion locks inspector and open modals', async ({ page, browser }, info) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Master');
  await inspector(page).getByRole('textbox', { name: 'Notes' }).fill('Director notes');
  await page.getByLabel('Add reference image').setInputFiles({ name: 'ref.png', mimeType: 'image/png', buffer: await png('teal') });
  await expect(page.locator('.shot-reference[src^="/api/"]')).toHaveCount(1);
  await expect(summary(page)).toContainText('Saved');

  const sockets: Raw[] = [];
  const contexts: BrowserContext[] = [];
  try {
    // 1) Viewer and Commenter in UI + raw sync socket.
    for (const role of ['viewer', 'commenter'] as const) {
      const m = await addMember(page, browser, projectId, docId, role);
      contexts.push(m.ctx);
      await button(m.page, 'Shot list').click();
      await button(m.page, '1-1 Master').click();
      await expect(inspector(m.page)).toContainText('Director notes');
      await expect(m.page.locator('.shot-reference[src^="/api/"]')).toHaveCount(1);
      // Read-only exports are visible; all mutation buttons/inputs are absent.
      await expect(button(m.page, 'Export CSV (1)')).toBeVisible();
      await expect(button(m.page, 'Manage share links')).toHaveCount(0);
      await expect(button(m.page, 'Mark reviewed')).toHaveCount(0);
      await expect(button(m.page, 'Relink to selection')).toHaveCount(0);
      await expect(button(m.page, 'Duplicate shot')).toHaveCount(0);
      await expect(button(m.page, 'Delete shot')).toHaveCount(0);
      await expect(button(m.page, 'Move earlier')).toHaveCount(0);
      await expect(button(m.page, 'Remove image')).toHaveCount(0);
      await expect(m.page.getByLabel('Add reference image')).toHaveCount(0);
      await expect(m.page.locator('.shot-drag')).toHaveCount(0);
      await expect(inspector(m.page).getByRole('textbox', { name: 'Notes' })).toHaveCount(0);
      if (role === 'viewer') await m.page.screenshot({ path: info.outputPath('s13-viewer-readonly.png') });

      // Raw sync socket for viewer/commenter cannot persist writes.
      const sock = await raw(m.page, 'project:' + projectId);
      sockets.push(sock);
      await expect.poll(() => sock.provider.isSynced).toBe(true);
      const shotId = projectShots(sock.doc, docId, null).shots[0].id;
      writeFields(sock.doc, docId, [['shotFields', shotId, 'title', `${role} hacked`]]);
      productionText(sock.doc, 'shotNotes', docId, shotId)?.insert(0, `${role} hacked `);
    }

    // 2) Live demotion of an editor who has the Create Shot modal open.
    const ed = await addMember(page, browser, projectId, docId, 'editor');
    contexts.push(ed.ctx);
    await line(ed.page, 'private action').click();
    await button(ed.page, 'Create shot from selection').click();
    const dialog = ed.page.getByRole('dialog', { name: 'Create shot from selection' });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Title').fill('After demotion');

    // Owner demotes editor to viewer before submit.
    expect((await page.request.patch(ed.memberPath, { data: { role: 'viewer' } })).ok()).toBe(true);
    // Wait for access change to reach editor's browser.
    await expect(dialog.getByRole('button', { name: 'Save shot' })).toBeDisabled({ timeout: 10_000 });
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await button(ed.page, 'Shot list').click();
    await button(ed.page, '1-1 Master').click();
    await expect(button(ed.page, 'Delete shot')).toHaveCount(0);

    await page.waitForTimeout(1_000);
    const csv = await (await page.request.get(`/api/docs/${docId}/shot-list/csv?recovery=true`)).text();
    expect(csv).toContain('Master');
    expect(csv).not.toMatch(/viewer hacked|commenter hacked|After demotion/);
  } finally {
    for (const s of sockets) s.close();
    for (const c of contexts) await c.close();
  }
});

test('S13 locked lines refuse shot creation, relink and mid-modal lock races in UI without partial shots', async ({ page, browser }, info) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Master', 'private action');
  await expect(summary(page)).toContainText('Saved');
  const { user } = await (await page.request.get('/api/me')).json();

  const sockets: Raw[] = [];
  let peer: BrowserContext | undefined;
  try {
    // Owner locks "A car leaves." on the script Y.Doc.
    const scriptSock = await raw(page, 'doc:' + docId);
    sockets.push(scriptSock);
    await expect.poll(() => scriptSock.provider.isSynced).toBe(true);
    const fragment = scriptSock.doc.getXmlFragment('prosemirror');
    const carEl = fragment.toArray().find(n => n instanceof Y.XmlElement && n.toString().includes('A car leaves.')) as Y.XmlElement;
    carEl.setAttribute('lockedBy', user.id);

    const ed = await addMember(page, browser, projectId, docId, 'editor');
    peer = ed.ctx;
    await expect(line(ed.page, 'A car leaves.')).toHaveClass(/locked-other/);

    // 1) Editor tries to create a shot on the locked line.
    await line(ed.page, 'A car leaves.').click();
    await button(ed.page, 'Create shot from selection').click();
    await expect(ed.page.getByText(/locked/i)).toBeVisible();
    await expect(ed.page.getByRole('dialog', { name: 'Create shot from selection' })).toHaveCount(0);

    // 2) Editor opens Create Shot modal on a FREE line, then owner locks that line before editor clicks Save shot.
    await line(ed.page, 'private action').click();
    await button(ed.page, 'Create shot from selection').click();
    const dialog = ed.page.getByRole('dialog', { name: 'Create shot from selection' });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Title').fill('Race locked');
    const actionEl = fragment.toArray().find(n => n instanceof Y.XmlElement && n.toString().includes('private action')) as Y.XmlElement;
    actionEl.setAttribute('lockedBy', user.id);
    await expect(line(ed.page, 'private action')).toHaveClass(/locked-other/);
    await dialog.getByRole('button', { name: 'Save shot' }).click();
    await expect(dialog.getByRole('alert')).toContainText(/locked/i);
    await ed.page.screenshot({ path: info.outputPath('s13-locked-race.png') });
    await dialog.getByRole('button', { name: 'Cancel' }).click();

    // Verify zero partial shots were created.
    const csv = await (await page.request.get(`/api/docs/${docId}/shot-list/csv?recovery=true`)).text();
    expect(csv.trim().split('\n')).toHaveLength(2); // header + Master only
    expect(csv).not.toContain('Race locked');
  } finally {
    for (const s of sockets) s.close();
    await peer?.close();
  }
});

test('S16 upload races: shot deleted mid-upload, uploader demoted mid-upload, and upload cancelled mid-flight', async ({ page, browser }, info) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'First');
  await button(page, 'Go to script').click();
  await createShot(page, 'Second');
  await expect(summary(page)).toContainText('Saved');

  const ed = await addMember(page, browser, projectId, docId, 'editor');
  try {
    await button(ed.page, 'Shot list').click();
    await button(ed.page, '1-1 First').click();
    await expect(summary(ed.page)).toContainText('Saved');

    // 1) Upload finishes after peer deletes the shot -> shot must stay deleted, no image attached.
    let releaseFirst!: () => void;
    let firstInFlight!: () => void;
    const firstReached = new Promise<void>(r => { firstInFlight = r; });
    const firstGate = new Promise<void>(r => { releaseFirst = r; });
    let firstHandled = false;
    await ed.page.route(`**/api/projects/${projectId}/production-media`, async route => {
      if (route.request().method() !== 'POST' || firstHandled) return route.continue();
      firstHandled = true;
      firstInFlight();
      await firstGate;
      await route.continue();
    });

    await ed.page.getByLabel('Add reference image').setInputFiles({ name: 'deleted-race.png', mimeType: 'image/png', buffer: await png('red') });
    await firstReached;
    // Owner deletes First while editor's POST is paused.
    await button(page, '1-1 First').click();
    await button(page, 'Delete shot').click();
    await expect(button(ed.page, 'Restore shot')).toBeVisible();
    releaseFirst();

    // Editor sees recovery error and shot stays deleted with 0 attached images.
    await expect(ed.page.getByText(/Restore the shot before attaching/i)).toBeVisible({ timeout: 10_000 });
    await expect(ed.page.locator('.shot-reference[src^="/api/"]')).toHaveCount(0);
    await expect(button(page, 'Restore shot')).toBeVisible();
    await ed.page.screenshot({ path: info.outputPath('s16-deleted-mid-upload.png') });
    await button(ed.page, 'Cancel upload').click();

    // 2) Cancel upload while in flight -> no image attached even if request completes.
    await button(ed.page, '1-1 Second').click();
    let releaseCancel!: () => void;
    let cancelInFlight!: () => void;
    const cancelReached = new Promise<void>(r => { cancelInFlight = r; });
    const cancelGate = new Promise<void>(r => { releaseCancel = r; });
    await ed.page.unrouteAll({ behavior: 'ignoreErrors' });
    let cancelHandled = false;
    await ed.page.route(`**/api/projects/${projectId}/production-media`, async route => {
      if (route.request().method() !== 'POST' || cancelHandled) return route.continue();
      cancelHandled = true;
      cancelInFlight();
      await cancelGate;
      await route.continue().catch(() => {});
    });
    await ed.page.getByLabel('Add reference image').setInputFiles({ name: 'cancel-race.png', mimeType: 'image/png', buffer: await png('orange') });
    await cancelReached;
    await button(ed.page, 'Cancel upload').click();
    releaseCancel();
    await ed.page.waitForTimeout(800);
    await expect(ed.page.locator('.shot-reference[src^="/api/"]')).toHaveCount(0);

    // 3) Upload finishes after uploader is demoted to viewer -> image must NOT be attached.
    let releaseDemote!: () => void;
    let demoteInFlight!: () => void;
    const demoteReached = new Promise<void>(r => { demoteInFlight = r; });
    const demoteGate = new Promise<void>(r => { releaseDemote = r; });
    await ed.page.unrouteAll({ behavior: 'ignoreErrors' });
    let demoteHandled = false;
    await ed.page.route(`**/api/projects/${projectId}/production-media`, async route => {
      if (route.request().method() !== 'POST' || demoteHandled) return route.continue();
      demoteHandled = true;
      // Let the server store the media BEFORE demotion, then hold the 201 response until after demotion!
      const response = await route.fetch();
      demoteInFlight();
      await demoteGate;
      await route.fulfill({ response });
    });
    await ed.page.getByLabel('Add reference image').setInputFiles({ name: 'demote-race.png', mimeType: 'image/png', buffer: await png('purple') });
    await demoteReached;
    expect((await page.request.patch(ed.memberPath, { data: { role: 'viewer' } })).ok()).toBe(true);
    await expect(button(ed.page, 'Delete shot')).toHaveCount(0, { timeout: 10_000 });
    releaseDemote();
    await ed.page.waitForTimeout(1_000);
    await expect(ed.page.locator('.shot-reference[src^="/api/"]')).toHaveCount(0);
    await button(page, '1-1 Second').click();
    await expect(page.locator('.shot-reference[src^="/api/"]')).toHaveCount(0);
    const csv = await (await page.request.get(`/api/docs/${docId}/shot-list/csv?recovery=true`)).text();
    expect(csv).not.toMatch(/,1\r?$/m);
  } finally {
    await ed.ctx.close();
  }
});

test('S8 malformed live Yjs shot map entries report repair alert, block exports with 422, and keep public share safe', async ({ page, browser }, info) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Valid shot');
  await expect(summary(page)).toContainText('Saved');
  const shareRes = await page.request.post(`/api/projects/${projectId}/share-links`, { data: { kind: 'shot-list', docId } });
  const token = (await shareRes.json()).link.token as string;

  const sock = await raw(page, 'project:' + projectId);
  const guest = await browser.newContext();
  try {
    await expect.poll(() => sock.provider.isSynced).toBe(true);
    // Inject malformed entries directly into shotFields.
    sock.doc.getMap('shotFields').set('not-a-json-key', { bad: true });
    sock.doc.getMap('shotFields').set(JSON.stringify([docId, 'bad-shot', 'lensMm', 'op1']), { v: -999, t: [Date.now(), 0], w: 'hostile' });

    // UI stays alive, renders valid shot, displays repair alert, and disables exports.
    await expect(page.getByRole('alert')).toContainText('Some shot data needs repair');
    await expect(button(page, '1-1 Valid shot')).toBeVisible();
    await expect(button(page, 'Export CSV (1)')).toBeDisabled();
    await page.screenshot({ path: info.outputPath('s8-malformed-live.png') });

    // HTTP exports return clear 422 (never 500).
    expect((await page.request.get(`/api/docs/${docId}/shot-list/csv`)).status()).toBe(422);
    expect((await page.request.get(`/api/docs/${docId}/shot-list/pdf`)).status()).toBe(422);

    // Public share still resolves 200 with only valid active shots.
    const pub = await guest.request.get(`/api/public/share/${token}`);
    expect(pub.status()).toBe(200);
    const body = await pub.json();
    expect(body.data.shots.map((s: { title: string }) => s.title)).toEqual(['Valid shot']);
  } finally {
    sock.close();
    await guest.close();
  }
});

test('S22 stale-generation socket cannot write shotNotes Y.Text and forged auth with valid generation is refused', async ({ page }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Master');
  await inspector(page).getByRole('textbox', { name: 'Notes' }).fill('Original note');
  await expect(summary(page)).toContainText('Saved');

  const name = 'project:' + projectId;
  const sockets: Raw[] = [];
  try {
    const owner = await raw(page, name);
    sockets.push(owner);
    await expect.poll(() => owner.provider.isSynced).toBe(true);
    const shotId = projectShots(owner.doc, docId, null).shots[0].id;

    // Restore in-place to advance the project generation.
    const backup = await (await page.request.get(`/api/docs/${docId}/export/json`)).body();
    expect((await page.request.post(`/api/docs/${docId}/import?mode=restore`, {
      multipart: { file: { name: 'Coverage.json', mimeType: 'application/json', buffer: backup } },
    })).ok()).toBe(true);

    // Old-generation socket tries to mutate shotNotes Y.Text.
    productionText(owner.doc, 'shotNotes', docId, shotId)!.insert(0, 'STALE YTEXT ');

    // Discover the new generation, then try authenticating with a bogus session token + valid generation.
    const probe = await raw(page, name, undefined, '0');
    sockets.push(probe);
    await expect.poll(() => probe.failure).toMatch(/^replacement:/);
    const currentGen = probe.failure!.slice('replacement:'.length);

    const bogus = await raw(page, name, 'forged-session-token', currentGen);
    sockets.push(bogus);
    await expect.poll(() => bogus.failure).toBe('permission-denied');
    expect(bogus.provider.isSynced).toBe(false);

    await page.waitForTimeout(1_000);
    const csv = await (await page.request.get(`/api/docs/${docId}/shot-list/csv?recovery=true`)).text();
    expect(csv).toContain('Original note');
    expect(csv).not.toContain('STALE YTEXT');
  } finally {
    for (const s of sockets) s.close();
  }
});
