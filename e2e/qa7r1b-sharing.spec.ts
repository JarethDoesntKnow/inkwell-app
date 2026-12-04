import { execFileSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { HocuspocusProvider } from '@hocuspocus/provider';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { editMoodText, projectMoodBoards, updateMoodFields } from '@inkwell/shared/modules/moodboards';
import { newUserContext } from './helpers';
import { shotProject } from './fixtures/shots';

const boardPane = (page: Page) => page.locator('.mb-workspace:visible').last();
const shareDialog = (page: Page) => page.getByRole('dialog', { name: 'Export or share mood board' });
const preview = (page: Page) => shareDialog(page).getByRole('region', { name: 'Release preview' });
const rights = (page: Page) => shareDialog(page).getByLabel('I have permission to share these images.');
const publish = (page: Page) => shareDialog(page).getByRole('button', { name: 'Publish and create link' });

async function command(page: Page, action: string) {
  await page.getByRole('button', { name: 'Command palette (Ctrl/Cmd+P)', exact: true }).click();
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByRole('combobox').fill(action);
  await palette.getByRole('option').filter({ hasText: action }).first().click();
  await expect(palette).toHaveCount(0);
}

async function newBoard(page: Page, name: string) {
  await command(page, 'New mood board');
  const dialog = page.getByRole('dialog', { name: 'New mood board' });
  await dialog.getByLabel('Board name').fill(name);
  await dialog.getByRole('button', { name: 'Create mood board' }).click();
  await expect(boardPane(page).getByRole('heading', { name })).toBeVisible();
}

async function addSection(page: Page, name: string) {
  await boardPane(page).getByRole('button', { name: 'Add section', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add section' });
  await dialog.getByLabel('Section title').fill(name);
  await dialog.getByRole('button', { name: 'Add section' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(boardPane(page).getByRole('button', { name: 'Details for ' + name })).toBeVisible();
}

async function peer(page: Page, projectId: string) {
  const session = (await page.context().cookies()).find(cookie => cookie.name === 'inkwell_session')!;
  const doc = new Y.Doc();
  const provider = new HocuspocusProvider({
    name: 'project:' + projectId, url: 'ws://localhost:' + process.env.E2E_PORT + '/collab',
    token: session.value + ':0', document: doc, WebSocketPolyfill: WebSocket,
  });
  await expect.poll(() => provider.isSynced).toBe(true);
  return { doc, provider, close() { provider.destroy(); doc.destroy(); } };
}

function image(color: string, width = 32) {
  return sharp({ create: { width, height: 24, channels: 3, background: color } });
}

async function png(name: string, color: string) {
  return { name: name + '.png', mimeType: 'image/png', buffer: await image(color).png().toBuffer() };
}

// Photoshop APP13 Image Resource Block 0x0404 with an IPTC IIM caption.
function withIptc(jpeg: Buffer, caption: string) {
  const text = Buffer.from(caption);
  const iim = Buffer.concat([Buffer.from([0x1c, 2, 120, 0, text.length]), text]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(iim.length);
  const payload = Buffer.concat([
    Buffer.from('Photoshop 3.0\0' + '8BIM'), Buffer.from([4, 4, 0, 0]), size, iim, Buffer.alloc(iim.length % 2),
  ]);
  const segment = Buffer.from([0xff, 0xed, 0, 0]);
  segment.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), segment, payload, jpeg.subarray(2)]);
}

test('release JSON, HTML, PDF and image derivatives contain only selected public content', async ({ page, browser }, testInfo) => {
  const { projectId } = await shotProject(page, 'INT. TEST ROOM - DAY\n\nQA7_PRIVATE_SCRIPT private action.');
  const boardName = 'Location palette';
  await newBoard(page, boardName);
  const connection = await peer(page, projectId);
  const outside = await browser.newContext();
  try {
    const { doc } = connection;
    const boardId = projectMoodBoards(doc).boards[0].id;
    const replica = { writer: 'qa-release-fixture', clock: 0 };
    doc.getMap('characters').set('QA7_PRIVATE_ENTITY', {
      id: 'qa7-private-entity', name: 'QA7_PRIVATE_ENTITY', actor: 'QA7_PRIVATE_ACTOR',
    });
    await boardPane(page).getByRole('button', { name: 'Link entity', exact: true }).click();
    const link = page.getByRole('dialog', { name: 'Link entity' });
    const option = link.getByRole('option', { name: 'character · QA7_PRIVATE_ENTITY' });
    await expect(option).toBeAttached();
    await link.getByRole('combobox').selectOption(await option.getAttribute('value') as string);
    await link.getByRole('button', { name: 'Link entity' }).click();
    await boardPane(page).locator('.mb-board-details summary').click();
    await boardPane(page).getByRole('textbox', { name: /description/i }).fill('QA7_PRIVATE_NOTE');

    const formats = ['jpeg', 'png', 'webp'] as const;
    const files = await Promise.all(formats.map(async (format, i) => {
      const exif = 'QA7_EXIF_' + format, xmp = 'QA7_XMP_' + format, iptc = 'QA7_IPTC_' + format;
      let buffer = await image(['orange', 'purple', 'green'][i], 640)
        .withExif({ IFD0: { Artist: exif }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '45/1 30/1 00/1' } })
        .withXmp(`<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:Iptc4xmpCore="http://iptc.org/std/Iptc4xmpCore/1.0/xmlns/" dc:description="${xmp}" Iptc4xmpCore:Location="${iptc}"/></rdf:RDF></x:xmpmeta>`)
        .toFormat(format).toBuffer();
      if (format === 'jpeg') buffer = withIptc(buffer, iptc);
      const metadata = await sharp(buffer).metadata();
      expect(metadata.exif?.toString('latin1')).toContain(exif);
      expect(metadata.exif?.includes(Buffer.from([45, 0, 0, 0, 1, 0, 0, 0]))).toBe(true);
      expect(metadata.xmp?.toString()).toContain(xmp);
      expect(metadata.xmp?.toString()).toContain(iptc);
      if (format === 'jpeg') expect(metadata.iptc?.toString('latin1')).toContain(iptc);
      return { name: 'Reference ' + format + '.' + format, mimeType: 'image/' + format, buffer, markers: [exif, xmp, iptc] };
    }));
    const excluded = await png('QA7_PRIVATE_CARD', 'black');
    await boardPane(page).getByLabel('Choose board images').setInputFiles([...files, excluded]);
    await expect.poll(() => projectMoodBoards(doc).byBoard.get(boardId)?.cards.filter(card => card.assetId).length).toBe(4);
    const cards = projectMoodBoards(doc).byBoard.get(boardId)!.cards;
    const selected = cards.filter(card => card.title !== 'QA7_PRIVATE_CARD');
    const hidden = cards.find(card => card.title === 'QA7_PRIVATE_CARD')!;
    const hostile = ['javascript:alert(1)', 'data:text/html,qa7-hostile', 'file:///qa7-hostile'];

    for (const [i, card] of selected.entries()) {
      await boardPane(page).getByRole('button', { name: 'Details for ' + card.title }).click();
      const inspector = boardPane(page).locator('.mb-inspector');
      await inspector.getByRole('textbox', { name: /caption/i }).fill('Approved caption ' + card.title);
      await inspector.getByLabel('Decorative image').check();
      const source = inspector.getByLabel('Source URL');
      await source.fill(hostile[i]);
      await source.press('Tab');
      await expect(boardPane(page).getByRole('alert')).toContainText('Enter a valid HTTP or HTTPS image source.');
    }
    const valid = 'https://qa7-source.example.test/attribution';
    updateMoodFields(doc, replica, 'mbCards', selected[0].id, { sourceUrl: valid, attribution: 'Location scout' });
    await boardPane(page).getByRole('button', { name: 'Details for ' + selected[0].title }).click();
    await expect(boardPane(page).locator('.mb-inspector').getByLabel('Attribution')).toHaveValue('Location scout');
    await boardPane(page).getByRole('button', { name: 'Export or share' }).click();
    await shareDialog(page).getByLabel('QA7_PRIVATE_CARD', { exact: true }).uncheck();
    await shareDialog(page).getByRole('button', { name: 'Preview selection' }).click();
    await expect(preview(page)).toContainText('Approved caption ' + selected[2].title);
    await page.screenshot({ path: testInfo.outputPath('release-review.png') });

    const pdfPath = await shareDialog(page).getByRole('link', { name: 'Download PDF' }).getAttribute('href');
    const pdf = await page.request.get(pdfPath!);
    expect(pdf.status()).toBe(200);
    const pdfBytes = await pdf.body();
    const pdfText = execFileSync('pdftotext', ['-', '-'], { input: pdfBytes }).toString();
    const sentinels = ['QA7_PRIVATE_SCRIPT', 'QA7_PRIVATE_ENTITY', 'QA7_PRIVATE_ACTOR', 'QA7_PRIVATE_NOTE',
      'QA7_PRIVATE_CARD', hidden.assetId!, ...files.flatMap(file => file.markers), ...hostile];
    for (const sentinel of sentinels) {
      expect(pdfText).not.toContain(sentinel);
      expect(pdfBytes.includes(Buffer.from(sentinel))).toBe(false);
    }
    let offset = -1;
    for (const card of selected) {
      const next = pdfText.indexOf('Approved caption ' + card.title);
      expect(next).toBeGreaterThan(offset);
      offset = next;
    }

    await rights(page).check();
    await publish(page).click();
    const shareUrl = shareDialog(page).getByLabel('Share URL');
    await expect(shareUrl).toBeVisible();
    const url = new URL(await shareUrl.inputValue());
    const api = '/api/public/moodboards/' + url.pathname.split('/').at(-1);
    const publicPage = await outside.newPage();
    const external: string[] = [];
    publicPage.on('request', req => { if (new URL(req.url()).origin !== url.origin) external.push(req.url()); });
    for (const path of [url.pathname, url.pathname + '/', url.pathname.replace('/mood-board/', '/mood-board//')]) {
      const html = await publicPage.goto(url.origin + path);
      expect(html?.headers()['cache-control']).toBe('no-store');
      expect(html?.headers()['referrer-policy']).toBe('no-referrer');
      expect(html?.headers()['x-robots-tag']).toContain('noindex');
      await expect(publicPage.getByRole('heading', { name: boardName })).toBeVisible();
      await expect(publicPage.locator('figure')).toHaveCount(3);
      await expect(publicPage.getByRole('link', { name: 'Image source' })).toHaveAttribute('href', valid);
      for (const sentinel of sentinels) expect(await publicPage.content()).not.toContain(sentinel);
    }
    await publicPage.screenshot({ path: testInfo.outputPath('public-board.png') });
    expect(external).toEqual([]);
    const release = await outside.request.get(api + '/view');
    expect(release.status()).toBe(200);
    const raw = await release.text();
    for (const sentinel of sentinels) expect(raw).not.toContain(sentinel);
    const { data } = JSON.parse(raw);
    expect(data.targets).toEqual([]);
    expect(data.cards.map((card: { id: string }) => card.id)).toEqual(selected.map(card => card.id));
    for (const [i, card] of selected.entries()) {
      const response = await outside.request.get(api + '/media/' + card.assetId);
      expect(response.status()).toBe(200);
      const bytes = await response.body();
      const metadata = await sharp(bytes).metadata();
      expect(metadata.format).toBe('webp');
      expect(metadata.width).toBe(480);
      for (const field of ['exif', 'xmp', 'iptc'] as const) expect(metadata[field]).toBeUndefined();
      for (const sentinel of sentinels) expect(bytes.includes(Buffer.from(sentinel))).toBe(false);
      expect(bytes.equals(files[i].buffer)).toBe(false);
      expect((await outside.request.get(api + '/media/' + card.assetId + '?variant=full')).status()).toBe(404);
    }
    expect((await outside.request.get(api + '/media/' + hidden.assetId)).status()).toBe(404);
  } finally { connection.close(); await outside.close(); }
});

test('dialog invalidates A to B to A and blocks pending and failed uploads until excluded', async ({ page }, testInfo) => {
  const { projectId } = await shotProject(page);
  await newBoard(page, 'Reviewed A');
  await addSection(page, 'Ready section');
  const connection = await peer(page, projectId);
  let finish!: () => void;
  const hold = new Promise<void>(resolve => { finish = resolve; });
  try {
    await boardPane(page).getByRole('button', { name: 'Export or share' }).click();
    await shareDialog(page).getByRole('button', { name: 'Preview selection' }).click();
    await expect(preview(page)).toContainText('Ready section');
    await rights(page).check();
    await expect(publish(page)).toHaveAttribute('aria-disabled', 'false');
    const board = projectMoodBoards(connection.doc).boards[0].id;
    const replica = { writer: 'coordinator', clock: 0 };
    connection.doc.transact(() => {
      updateMoodFields(connection.doc, replica, 'mbBoards', board, { name: 'Unreviewed B' });
      updateMoodFields(connection.doc, replica, 'mbBoards', board, { name: 'Reviewed A' });
    });
    await expect(shareDialog(page).getByRole('alert')).toContainText('changed since this preview');
    await expect(rights(page)).not.toBeChecked();
    await expect(publish(page)).toHaveAttribute('aria-disabled', 'true');
    await shareDialog(page).getByRole('button', { name: 'Close' }).click();

    await page.route('**/production-media', async route => {
      await hold;
      await route.fulfill({ status: 422, json: { error: 'QA upload failed' } });
    });
    await boardPane(page).getByLabel('Choose board images').setInputFiles(await png('Incomplete', 'yellow'));
    await expect(boardPane(page)).toContainText('Uploading image');
    await boardPane(page).getByRole('button', { name: 'Details for Incomplete' }).click();
    await boardPane(page).locator('.mb-inspector').getByLabel('Decorative image').check();
    await expect.poll(() => projectMoodBoards(connection.doc).boards[0].cards.some(card => card.title === 'Incomplete' && card.decorative)).toBe(true);
    await boardPane(page).getByRole('button', { name: 'Export or share' }).click();
    await shareDialog(page).getByRole('button', { name: 'Preview selection' }).click();
    await expect(preview(page)).toContainText('Incomplete');
    await rights(page).check();
    await expect(publish(page)).toHaveAttribute('aria-disabled', 'true');
    await expect(shareDialog(page)).toContainText('exclude Incomplete before sharing');
    finish();
    await expect(boardPane(page).getByText('Retry upload', { exact: true })).toBeAttached();
    await expect(publish(page)).toHaveAttribute('aria-disabled', 'true');
    await page.screenshot({ path: testInfo.outputPath('failed-upload.png') });
    await shareDialog(page).getByRole('checkbox', { name: /Incomplete/ }).uncheck({ timeout: 5000 });
    await shareDialog(page).getByRole('button', { name: 'Preview selection' }).click();
    await expect(preview(page)).not.toContainText('Incomplete');
    await rights(page).check();
    await publish(page).click();
    await expect(shareDialog(page).getByLabel('Share URL')).toBeVisible();
  } finally { finish(); connection.close(); }
});

test('two coordinators retain both inserts and converge after offline reconnect and reload', async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await newBoard(page, 'Two coordinators');
  await addSection(page, 'Before offline');
  const email = crypto.randomUUID() + '@example.test';
  const second = await newUserContext(browser, 'Second coordinator', email);
  try {
    expect((await page.request.post('/api/projects/' + projectId + '/members', { data: { email, role: 'editor' } })).ok()).toBe(true);
    await second.page.goto('/p/' + projectId + '/d/' + docId);
    await command(second.page, 'Open Mood Boards');
    await boardPane(second.page).getByRole('button', { name: 'Two coordinators', exact: true }).click();
    await expect(boardPane(second.page)).toContainText('Before offline');
    await expect(boardPane(second.page).getByRole('button', { name: 'Add section', exact: true })).toBeEnabled();
    await second.ctx.setOffline(true);
    await addSection(second.page, 'Offline section');
    await addSection(page, 'Online section');
    await expect(boardPane(page)).not.toContainText('Offline section');
    await expect(boardPane(second.page)).not.toContainText('Online section');
    await second.ctx.setOffline(false);

    const ids = async (p: Page) => boardPane(p).locator('[data-card-id]').evaluateAll(cards =>
      cards.map(card => ({ id: card.getAttribute('data-card-id'), title: card.querySelector('[aria-label^="Details for "]')?.getAttribute('aria-label') })));
    await expect.poll(async () => (await ids(page)).length).toBe(3);
    const merged = await ids(page);
    expect(new Set(merged.map(card => card.id)).size).toBe(3);
    expect(merged.map(card => card.title).sort()).toEqual(['Details for Before offline', 'Details for Offline section', 'Details for Online section']);
    await expect.poll(() => ids(second.page)).toEqual(merged);
    await second.page.reload();
    await expect.poll(() => ids(second.page)).toEqual(merged);
  } finally { await second.ctx.close(); }
});

test('viewer can preview and export without edit or share controls', async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await newBoard(page, 'View only');
  await addSection(page, 'Visible section');
  const email = crypto.randomUUID() + '@example.test';
  const viewer = await newUserContext(browser, 'Read-only coordinator', email);
  try {
    expect((await page.request.post('/api/projects/' + projectId + '/members', { data: { email, role: 'viewer' } })).ok()).toBe(true);
    await viewer.page.goto('/p/' + projectId + '/d/' + docId);
    await command(viewer.page, 'Open Mood Boards');
    const pane = boardPane(viewer.page);
    await pane.getByRole('button', { name: 'View only', exact: true }).click();
    await expect(pane.getByRole('heading', { name: 'Visible section' })).toBeVisible();
    for (const name of ['Add images', 'Add section', 'Link entity', 'Actions for Visible section']) {
      await expect(pane.getByRole('button', { name, exact: true })).toHaveCount(0);
    }
    await pane.getByRole('button', { name: 'Details for Visible section' }).click();
    await expect(pane.locator('.mb-inspector').getByLabel('Card title')).not.toBeEditable();
    await pane.getByRole('button', { name: 'Export or share' }).click();
    await expect(publish(viewer.page)).toHaveCount(0);
    await expect(shareDialog(viewer.page).getByRole('button', { name: 'Manage links' })).toHaveCount(0);
    await expect.soft(shareDialog(viewer.page).getByRole('button', { name: 'Preview selection' })).toBeEnabled({ timeout: 1000 });
    await expect.soft(shareDialog(viewer.page).getByRole('link', { name: 'Download PDF' })).toBeVisible({ timeout: 1000 });
  } finally { await viewer.ctx.close(); }
});

test('release preview shows the selected image and attribution before rights confirmation', async ({ page }, testInfo) => {
  await shotProject(page);
  await newBoard(page, 'Review the material');
  await boardPane(page).getByLabel('Choose board images').setInputFiles(await png('Street photo', 'orange'));
  await expect(boardPane(page).locator('.mb-preview img[src^="/api/"]')).toHaveCount(1);
  await boardPane(page).getByRole('button', { name: 'Details for Street photo' }).click();
  const inspector = boardPane(page).locator('.mb-inspector');
  await inspector.getByLabel('Alt text').fill('Orange facade');
  await inspector.getByLabel('Attribution').fill('Location scout');
  await inspector.getByLabel('Attribution').press('Tab');
  await boardPane(page).getByRole('button', { name: 'Export or share' }).click();
  await shareDialog(page).getByRole('button', { name: 'Preview selection' }).click();
  await expect(preview(page)).toContainText('Street photo');
  await page.screenshot({ path: testInfo.outputPath('selection-preview.png') });
  await expect.soft(preview(page).getByRole('img', { name: 'Orange facade' })).toBeVisible({ timeout: 1000 });
  await expect.soft(preview(page)).toContainText('Location scout', { timeout: 1000 });
});

test('release dialog invalidates approval when a peer caption returns to the reviewed text', async ({ page }) => {
  const { projectId } = await shotProject(page);
  await newBoard(page, 'Caption review');
  await addSection(page, 'Location');
  const connection = await peer(page, projectId);
  try {
    const cardId = projectMoodBoards(connection.doc).boards[0].cards[0].id;
    editMoodText(connection.doc, cardId, 'caption', 0, 0, 'Caption A');
    await expect(boardPane(page)).toContainText('Caption A');
    await boardPane(page).getByRole('button', { name: 'Export or share' }).click();
    await shareDialog(page).getByRole('button', { name: 'Preview selection' }).click();
    await expect(preview(page)).toContainText('Caption A');
    await rights(page).check();
    await expect(publish(page)).toHaveAttribute('aria-disabled', 'false');
    connection.doc.transact(() => {
      editMoodText(connection.doc, cardId, 'caption', 0, 'Caption A'.length, 'Caption B');
      editMoodText(connection.doc, cardId, 'caption', 0, 'Caption B'.length, 'Caption A');
    });
    await expect.poll(() => connection.provider.hasUnsyncedChanges).toBe(false);
    await expect(publish(page)).toHaveAttribute('aria-disabled', 'true');
  } finally { connection.close(); }
});

test('public share HTML sends nosniff on canonical and slash variants', async ({ request }) => {
  for (const url of ['/mood-board/fixture', '/mood-board/fixture/', '/mood-board//fixture']) {
    const response = await request.get(url);
    expect(response.status()).toBe(200);
    expect(response.headers()['cache-control']).toBe('no-store');
    expect(response.headers()['referrer-policy']).toBe('no-referrer');
    expect(response.headers()['x-robots-tag']).toContain('noindex');
    expect.soft(response.headers()['x-content-type-options']).toBe('nosniff');
  }
});
