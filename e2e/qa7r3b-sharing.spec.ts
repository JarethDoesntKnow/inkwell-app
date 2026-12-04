import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { HocuspocusProvider, MessageType } from '@hocuspocus/provider';
import { createDecoder, readVarInt, readVarString, readVarUint } from 'lib0/decoding';
import sharp from 'sharp';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { addMoodCard, finishMoodUpload, moodUploadBasis, moveMoodCard, projectMoodBoards, updateMoodFields } from '@inkwell/shared/modules/moodboards';
import { createCallSheet, daySource, draftDigest, projectCallSheets } from '@inkwell/shared/modules/call-sheets';
import { createSchedule, createShootDay, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';
import { newUserContext } from './helpers';
import { createShot, shotProject } from './fixtures/shots';

test.use({ actionTimeout: 10_000 });

const boardName = 'qa7r3b Camera references';
const pane = (page: Page) => page.locator('.mb-workspace:visible').last();
const inspector = (page: Page) => pane(page).locator('.mb-inspector');
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const button = (scope: Page | Locator, name: string | RegExp) => scope.getByRole('button', { name, exact: true });
const share = (page: Page) => dialog(page, 'Export or share mood board');
const rights = (page: Page) => share(page).getByLabel('I have permission to share these images.');
const publish = (page: Page) => button(share(page), 'Publish and create link');
const keep = (page: Page) => button(inspector(page), /^Keep current image:/);
const use = (page: Page) => button(inspector(page), /^Use image:/);
const privacyHeaders = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex, nofollow',
  'x-content-type-options': 'nosniff',
};

async function command(page: Page, action: string) {
  await button(page, 'Command palette (Ctrl/Cmd+P)').click();
  const palette = dialog(page, 'Command palette');
  await palette.getByRole('combobox').fill(action);
  await palette.getByRole('option').filter({ hasText: action }).first().click();
  await expect(palette).toHaveCount(0);
}

async function image(name: string, background: string) {
  const buffer = await sharp({ create: { width: 800, height: 600, channels: 3, background } })
    .withMetadata({ exif: { IFD0: { Make: 'Private camera' } } }).withIccProfile('srgb')
    .withXmp('<x:xmpmeta xmlns:x="adobe:ns:meta/">qa7r3b private metadata</x:xmpmeta>')
    .jpeg().toBuffer();
  return { name: name + '.jpg', mimeType: 'image/jpeg', buffer };
}

async function member(owner: Page, browser: Browser, root: string) {
  const email = 'qa7r3b-' + crypto.randomUUID() + '@example.test';
  const user = await newUserContext(browser, 'Second coordinator', email);
  expect(await owner.request.post(root + '/members', { data: { email, role: 'editor' } })).toBeOK();
  const { user: { id } } = await (await user.page.request.get('/api/me')).json();
  return { ...user, setRole: async (role: 'editor' | 'viewer') => {
    expect(await owner.request.patch(root + '/members/' + id, { data: { role } })).toBeOK();
  } };
}

async function peer(page: Page, projectId: string, doc = new Y.Doc()) {
  const session = (await page.context().cookies()).find(cookie => cookie.name === 'inkwell_session')!;
  const statuses: boolean[] = [];
  const provider = new HocuspocusProvider({
    name: 'project:' + projectId, url: 'ws://localhost:' + process.env.E2E_PORT + '/collab',
    token: session.value + ':0', document: doc, WebSocketPolyfill: WebSocket,
    onMessage({ event }) {
      if (!event) return;
      const decoder = createDecoder(new Uint8Array(event.data));
      readVarString(decoder);
      if (readVarUint(decoder) === MessageType.SyncStatus) statuses.push(readVarInt(decoder) === 1);
    },
  });
  await expect.poll(() => provider.isSynced).toBe(true);
  return { doc, provider, statuses, close() { provider.destroy(); doc.destroy(); } };
}

async function setup(page: Page) {
  const { projectId, docId } = await shotProject(page);
  const root = '/api/projects/' + projectId;
  await command(page, 'New mood board');
  const create = dialog(page, 'New mood board');
  await create.getByLabel('Board name').fill(boardName);
  await button(create, 'Create mood board').click();
  await pane(page).getByLabel('Choose board images').setInputFiles([
    await image('Selected', 'orange'), await image('Private', 'purple'), await image('Alternative', 'teal'),
  ]);
  await expect(pane(page).locator('.mb-preview img[src^="/api/"]')).toHaveCount(3);
  await button(pane(page), 'Details for Selected').click();
  await inspector(page).getByLabel('Decorative image').check();
  return { projectId, root, workspace: '/p/' + projectId + '/d/' + docId };
}

async function openBoard(page: Page, workspace: string) {
  await page.goto(workspace);
  await command(page, 'Open Mood Boards');
  await button(pane(page), boardName).click();
  await button(pane(page), 'Details for Selected').click();
}

async function partition(page: Page, projectId: string) {
  await page.evaluate(project => {
    const connections = (globalThis as typeof globalThis & {
      __inkConns: Map<string, { provider: { configuration: { websocketProvider: {
        connect: () => Promise<void>; disconnect: () => void; resumeForTest?: () => Promise<void>;
      } } } }>;
    }).__inkConns;
    const socket = connections.get('project:' + project)!.provider.configuration.websocketProvider;
    socket.resumeForTest = socket.connect.bind(socket);
    socket.connect = async () => {};
    socket.disconnect();
  }, projectId);
  return () => page.evaluate(project => {
    const socket = (globalThis as typeof globalThis & {
      __inkConns: Map<string, { provider: { configuration: { websocketProvider: {
        connect: () => Promise<void>; resumeForTest?: () => Promise<void>;
      } } } }>;
    }).__inkConns.get('project:' + project)!.provider.configuration.websocketProvider;
    socket.connect = socket.resumeForTest!;
    delete socket.resumeForTest;
    void socket.connect();
  }, projectId);
}

async function review(page: Page) {
  const response = page.waitForResponse(r => r.url().includes('/export/preview?') && r.ok());
  await button(share(page), 'Preview selection').click();
  const reviewed = await (await response).json();
  await rights(page).check();
  await expect(publish(page)).toHaveAttribute('aria-disabled', 'false');
  return reviewed;
}

test('partitioned attachment choices converge and Keep/Use requires edit access and fresh release approval', async ({ page, browser }, info) => {
  test.setTimeout(90_000);
  const { projectId, root, workspace } = await setup(page);
  const coordinator = await member(page, browser, root);
  const online = await peer(page, projectId);
  const offline = new Y.Doc();
  try {
    const board = projectMoodBoards(online.doc).boards[0];
    const selected = board.cards.find(card => card.title === 'Selected')!;
    const excluded = board.cards.find(card => card.title === 'Private')!;
    const alternative = board.cards.find(card => card.title === 'Alternative')!;
    const choose = (doc: Y.Doc, writer: string, id: string, time: number) =>
      expect(finishMoodUpload(doc, { writer, clock: 0 }, selected.id, moodUploadBasis(doc, selected.id), id, undefined, time)).toBe(true);
    Y.applyUpdate(offline, Y.encodeStateAsUpdate(online.doc));
    choose(offline, 'offline coordinator', alternative.assetId!, 100);
    choose(online.doc, 'online coordinator', selected.assetId!, 200);
    await expect.poll(() => online.provider.hasUnsyncedChanges).toBe(false);

    // Reconnect the partitioned coordinator with its locally committed choice.
    const remote = await peer(coordinator.page, projectId, offline);
    try {
      for (const doc of [online.doc, remote.doc]) {
        await expect.poll(() => projectMoodBoards(doc).byCard.get(selected.id)).toMatchObject({
          assetId: selected.assetId, conflicts: ['assetId'],
        });
      }
      await openBoard(coordinator.page, workspace);
      await expect(keep(coordinator.page)).toBeVisible();
      await expect(use(coordinator.page)).toBeVisible();
      await coordinator.page.screenshot({ path: info.outputPath('editor-image-choice.png') });

      // Use consumes the conflict and replaces the visible image while the owner is reviewing it.
      await button(pane(page), 'Export or share').click();
      for (const card of [excluded, alternative]) await share(page).getByLabel(card.title, { exact: true }).uncheck();
      const reviewed = await review(page);
      const releasePath = root + '/moodboards/' + board.id + '/releases';
      const publishReviewed = () => page.request.post(releasePath, { data: {
        cards: [selected.id], basis: reviewed.basis, rights: true, targets: false,
      } });
      await use(coordinator.page).click();
      await expect(publish(page)).toHaveAttribute('aria-disabled', 'true');
      await expect(rights(page)).not.toBeChecked();
      expect((await publishReviewed()).status()).toBe(409);
      for (const doc of [online.doc, remote.doc]) {
        await expect.poll(() => projectMoodBoards(doc).byCard.get(selected.id)).toMatchObject({
          assetId: alternative.assetId, conflicts: [],
        });
      }
      await review(page);
      await publish(page).click();
      const link = share(page).getByLabel('Share URL');
      await expect(link).toHaveValue(/\/mood-board\//);
      const publicUrl = await link.inputValue();
      const guest = await browser.newContext();
      try {
        const publicPage = await guest.newPage();
        const html = await publicPage.goto(publicUrl);
        expect(html!.headers()).toMatchObject(privacyHeaders);
        await expect(publicPage.getByRole('heading', { name: boardName })).toBeVisible();
        await expect(publicPage.locator('figure')).toHaveCount(1);
        const publicApi = '/api/public/moodboards/' + publicUrl.split('/').at(-1);
        const data = await guest.request.get(publicApi + '/view');
        expect(data.headers()).toMatchObject(privacyHeaders);
        expect(await data.json()).toMatchObject({ data: { cards: [{ title: 'Selected', assetId: alternative.assetId }] } });
        const derivative = await guest.request.get(publicApi + '/media/' + alternative.assetId);
        expect(derivative).toBeOK();
        expect(derivative.headers()).toMatchObject(privacyHeaders);
        const metadata = await sharp(await derivative.body()).metadata();
        expect([metadata.exif, metadata.xmp, metadata.iptc, metadata.icc]).toEqual([undefined, undefined, undefined, undefined]);
        const denied = await guest.request.get(publicApi + '/media/' + excluded.assetId);
        expect(denied.status()).toBe(404);
        await publicPage.screenshot({ path: info.outputPath('public-selection.png') });
      } finally { await guest.close(); }

      // Introduce another partitioned choice and leave it open when access drops.
      const fork = new Y.Doc();
      try {
        Y.applyUpdate(fork, Y.encodeStateAsUpdate(online.doc));
        choose(fork, 'second offline choice', selected.assetId!, 300);
        choose(online.doc, 'second online choice', excluded.assetId!, 400);
        Y.applyUpdate(remote.doc, Y.encodeStateAsUpdate(fork, Y.encodeStateVector(remote.doc)));
      } finally { fork.destroy(); }
      await expect(keep(coordinator.page)).toBeVisible();
      await expect(use(coordinator.page)).toBeVisible();

      // Wait for a recoverable card before forcing the same domain writes through the existing session.
      const replica = { writer: 'recovery fixture', clock: 0 };
      online.doc.transact(() => {
        const section = addMoodCard(online.doc, replica, board.id, 'section', 'Removed section');
        moveMoodCard(online.doc, replica, excluded.id, section);
        updateMoodFields(online.doc, replica, 'mbCards', section, { exists: false });
      });
      await expect.poll(() => projectMoodBoards(remote.doc).byCard.get(excluded.id)?.recovery).toBeTruthy();
      await coordinator.setRole('viewer');
      await expect(keep(coordinator.page)).toHaveCount(0);
      await expect(use(coordinator.page)).toHaveCount(0);
      await expect(inspector(coordinator.page)).toContainText('Conflicting image');
      await coordinator.page.screenshot({ path: info.outputPath('viewer-image-choice.png') });

      const prior = remote.statuses.length;
      updateMoodFields(remote.doc, { writer: 'demoted coordinator', clock: 0 }, 'mbCards', selected.id, { assetId: selected.assetId });
      await expect.poll(() => remote.statuses.slice(prior)).toContain(false);
      expect(projectMoodBoards(online.doc).byCard.get(selected.id)?.conflicts).toContain('assetId');
      const next = remote.statuses.length;
      moveMoodCard(remote.doc, { writer: 'demoted coordinator', clock: 0 }, excluded.id, board.id);
      await expect.poll(() => remote.statuses.slice(next)).toContain(false);
      expect(projectMoodBoards(online.doc).byCard.get(excluded.id)?.recovery).toBeTruthy();

      // Keep preserves the rendered image but still changes the reviewed operation history.
      remote.provider.configuration.websocketProvider.disconnect();
      await coordinator.setRole('editor');
      await expect(keep(coordinator.page)).toBeVisible();
      await review(page);
      await keep(coordinator.page).click();
      await expect(publish(page)).toHaveAttribute('aria-disabled', 'true');
      await expect(rights(page)).not.toBeChecked();
      await expect.poll(() => projectMoodBoards(online.doc).byCard.get(selected.id)).toMatchObject({
        assetId: excluded.assetId, conflicts: [],
      });
    } finally { remote.close(); }
  } finally {
    online.close();
    if (!offline.isDestroyed) offline.destroy();
    await coordinator.ctx.close();
  }
});

test('a newer image chosen offline is considered when an online coordinator replaces the same image', async ({ page, browser }, info) => {
  test.setTimeout(90_000);
  const { projectId, root, workspace } = await setup(page);
  const coordinator = await member(page, browser, root);
  try {
    await openBoard(coordinator.page, workspace);
    await expect(inspector(coordinator.page).getByLabel('Choose replacement image')).toBeAttached();
    const original = await pane(page).locator('.mb-preview img[src^="/api/"]').first().getAttribute('src');
    const reconnect = await partition(coordinator.page, projectId);
    await coordinator.ctx.setOffline(true);
    await inspector(page).getByLabel('Choose replacement image').setInputFiles(await image('Online choice', 'navy'));
    await expect(pane(page).locator('.mb-preview img[src^="/api/"]').first()).not.toHaveAttribute('src', original!);
    await inspector(coordinator.page).getByLabel('Choose replacement image').setInputFiles(await image('Newer offline choice', 'yellow'));
    await expect(pane(coordinator.page)).toContainText('Upload pending');
    await coordinator.ctx.setOffline(false);
    await reconnect();
    await expect(pane(coordinator.page).getByText('Upload pending', { exact: true })).toHaveCount(0);
    await coordinator.page.screenshot({ path: info.outputPath('offline-choice-after-reconnect.png') });
    await expect(keep(coordinator.page)).toBeVisible({ timeout: 5000 });
    await expect(use(page)).toBeVisible();
  } finally { await coordinator.ctx.close(); }
});

test('open production dialogs lose editor controls on live demotion and member previews and exports still work', async ({ page, browser }, info) => {
  test.setTimeout(120_000);
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Master');
  await button(page, 'Open script').click();
  await createShot(page, 'Close-up', 'car leaves');

  const root = '/api/projects/' + projectId;
  const coordinator = await member(page, browser, root);
  const editor = coordinator.page;
  const workspace = '/p/' + projectId + '/d/' + docId;
  const seed = await peer(page, projectId);
  const writer = { writer: 'production setup', clock: 0 };
  const schedule = createSchedule(seed.doc, writer, 'qa7r3b schedule', [docId]);
  createShootDay(seed.doc, writer, schedule, 'Stage', 'America/Toronto', undefined, {
    date: '2026-12-03', generalCall: { minute: 420, dayOffset: 0, fold: null },
  });
  const day = projectSchedule(seed.doc).days[0];
  const sheetId = createCallSheet(seed.doc, writer, day);
  const draftPath = root + '/callsheets/' + sheetId;
  try {
    await expect.poll(() => seed.provider.hasUnsyncedChanges).toBe(false);
    const publication = {
      key: crypto.randomUUID(), draftHash: await draftDigest(projectCallSheets(seed.doc).sheets[0]),
      dayHash: daySource(day).sourceHash, acknowledge: true,
    };

    await test.step('Contacts', async () => {
      await editor.goto(workspace);
      await command(editor, 'Open Contacts');
      await button(editor, 'New person').click();
      const newPerson = dialog(editor, 'New person');
      await newPerson.getByLabel('Display name').fill('Unsaved coordinator');
      await expect(button(newPerson, 'Create person')).toBeEnabled();
      await coordinator.setRole('viewer');
      await expect(newPerson).toHaveCount(0);
      await expect(button(editor, 'New person')).toHaveCount(0);
      await button(editor, 'Export directory').click();
      const download = editor.waitForEvent('download');
      await button(dialog(editor, 'Export contact directory'), 'Download CSV').click();
      expect(await (await download).failure()).toBeNull();
    });

    await test.step('Schedule and shared link dialog', async () => {
      await coordinator.setRole('editor');
      await editor.goto(workspace);
      await command(editor, 'Open Shooting Schedule');
      await button(editor, 'Add shoot day').click();
      const addDay = dialog(editor, 'Add shoot day');
      await addDay.getByLabel('Day label').fill('Unsaved second day');
      await expect(button(addDay, 'Save')).toBeVisible();
      await coordinator.setRole('viewer');
      await expect(addDay).toHaveCount(0);
      await expect(button(editor, 'Add shoot day')).toHaveCount(0);
      await button(editor, 'Preview exports').click();
      const exports = dialog(editor, 'Schedule exports');
      await expect(exports).toContainText('Stage');
      expect(await editor.request.get((await exports.getByRole('link', { name: 'Download PDF', exact: true }).getAttribute('href'))!)).toBeOK();
      await editor.keyboard.press('Escape');

      await coordinator.setRole('editor');
      await button(editor, 'Manage share links').click();
      const shared = editor.getByRole('dialog', { name: /^Share:/ });
      const create = button(shared, 'Create view-only link');
      await expect(create).toBeVisible();
      const created = editor.waitForResponse(r => r.url().endsWith('/share-links') && r.request().method() === 'POST');
      await create.click();
      const { link } = await (await created).json();
      await expect(button(shared, 'Turn off link')).toBeVisible();
      await coordinator.setRole('viewer');
      await expect(create).toHaveCount(0);
      await expect(button(shared, 'Turn off link')).toHaveCount(0);
      await expect(shared).toContainText('Sharing requires editor access.');
      const tokenPath = root + '/share-links/' + link.token;
      expect((await editor.request.delete(tokenPath)).status()).toBe(403);
      expect((await editor.request.post(root + '/share-links', { data: { kind: link.kind, resourceId: link.resourceId } })).status()).toBe(403);
      const token = link.url.split('/').at(-1);
      for (const path of [link.url, '/api/public/share/' + token]) {
        const result = await editor.request.get(path);
        expect(result).toBeOK();
        expect(result.headers()).toMatchObject(privacyHeaders);
      }
      await editor.screenshot({ path: info.outputPath('viewer-shared-links.png') });
    });

    await test.step('Call Sheets draft and published link dialogs', async () => {
      await coordinator.setRole('editor');
      await editor.goto(workspace);
      await command(editor, 'Open Call Sheets');
      await button(editor.locator('.cs-shell:visible').last(), 'Stage').click();
      const draft = editor.getByRole('region', { name: /^Call sheet draft/ });
      await button(draft, 'Publish…').click();
      const publishSheet = dialog(editor, 'Publish call sheet');
      await expect(button(publishSheet, 'Publish release')).toBeVisible();
      await coordinator.setRole('viewer');
      await expect(publishSheet).toHaveCount(0);
      await expect(button(draft, 'Publish…')).toHaveCount(0);
      expect((await editor.request.post(draftPath + '/publish', { data: publication })).status()).toBe(403);
      expect(await editor.request.get((await draft.getByRole('link', { name: 'Recipient calls CSV', exact: true }).getAttribute('href'))!)).toBeOK();

      await coordinator.setRole('editor');
      await expect(button(draft, 'Publish…')).toBeVisible();
      if (!await publishSheet.isVisible()) await button(draft, 'Publish…').click();
      await publishSheet.getByLabel('Acknowledge remaining warnings').check();
      const releaseResponse = editor.waitForResponse(r => r.url().endsWith('/publish') && r.ok());
      await button(publishSheet, 'Publish release').click();
      const { release } = await (await releaseResponse).json();
      const releasePane = editor.getByRole('region', { name: /^Call sheet release/ });
      await button(releasePane, 'Manage links…').click();
      const links = dialog(editor, 'Call sheet links');
      const create = button(links, 'Create link');
      await expect(create).toBeEnabled();
      const grantResponse = editor.waitForResponse(r => r.url().endsWith('/grants') && r.request().method() === 'POST' && r.ok());
      await create.click();
      const { grant } = await (await grantResponse).json();
      const guest = await browser.newContext();
      try {
        for (const path of [grant.url, '/api/public/callsheets/' + grant.url.split('/').at(-1) + '/view']) {
          const response = await guest.request.get(path);
          expect(response).toBeOK();
          expect(response.headers()).toMatchObject(privacyHeaders);
        }
      } finally { await guest.close(); }
      await coordinator.setRole('viewer');
      await expect(links).toHaveCount(0);
      expect((await editor.request.post(root + '/callsheets/releases/' + release.id + '/grants', { data: { projection: 'general' } })).status()).toBe(403);
      expect(await editor.request.get((await releasePane.getByRole('link', { name: 'Download preview PDF' }).getAttribute('href'))!)).toBeOK();
    });

    await test.step('Storyboard move dialog', async () => {
      await coordinator.setRole('editor');
      await editor.goto(workspace);
      await command(editor, 'Open storyboard');
      const group = editor.locator('article.sb-group').filter({ hasText: '1-1 Master' });
      await button(group, 'Add blank frame').click();
      const frame = editor.getByRole('region', { name: 'Frame inspector' });
      await button(frame, 'Move to shot').click();
      const move = dialog(editor, 'Move frame to shot');
      await move.getByRole('radio', { name: /Close-up/ }).check();
      await coordinator.setRole('viewer');
      await expect(move).toHaveCount(0);
      await expect(button(frame, 'Move to shot')).toHaveCount(0);
      await button(frame, 'Preview').click();
      await expect(editor.getByRole('dialog', { name: /^Preview/ })).toContainText('1-1 Master');
      await editor.keyboard.press('Escape');
      await button(editor, 'Export PDF').click();
      const pdf = dialog(editor, 'Export storyboard PDF');
      await expect(pdf).toBeVisible();
      const download = editor.waitForEvent('download');
      await button(pdf, 'Download PDF').click();
      expect(await (await download).failure()).toBeNull();
    });
  } finally {
    seed.close();
    await coordinator.ctx.close();
  }
});
