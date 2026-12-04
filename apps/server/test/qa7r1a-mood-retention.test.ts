import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { addMoodCard, createMoodBoard, editMoodText, moveMoodCard, projectMoodBoards, updateMoodFields } from '@inkwell/shared/modules/moodboards';
import { anchorShot, projectShots, shotSources, writeFields } from '@inkwell/shared/modules/shot-list';
import { parseFountain } from '@inkwell/shared/modules/transfer';

const root = join(homedir(), '.cache', 'inkwell-qa', 'tmp');
mkdirSync(root, { recursive: true });
const dataDir = mkdtempSync(join(root, 'qa7r1a-media-'));
vi.stubEnv('DATA_DIR', dataDir);
vi.stubEnv('DB_FILE', ':memory:');
vi.stubEnv('BACKUP_ENABLED', '0');

const { app } = await import('../src/index.js');
const { db } = await import('../src/db.js');
const { createSession } = await import('../src/auth.js');
const { readDoc, saveState } = await import('../src/collab.js');
const { gcUnreferencedMedia, readProjectMediaBytes } = await import('../src/modules/production-media/index.js');
const user = 'qa7r1a-owner';
let cookie: string;

beforeAll(() => {
  db.prepare('INSERT INTO users(id,email,name,password_hash,is_admin,created_at) VALUES (?,?,?,?,0,1)')
    .run(user, user + '@example.test', 'Owner', 'unused');
  cookie = 'inkwell_session=' + createSession(user);
});
afterAll(() => {
  db.close();
  vi.unstubAllEnvs();
  rmSync(dataDir, { recursive: true, force: true });
});

function createFixture(suffix: string) {
  const project = 'qa7r1a-' + suffix;
  db.prepare('INSERT INTO projects(id,name,owner_id,created_at,updated_at) VALUES (?,?,?,1,1)')
    .run(project, 'References', user);
  return project;
}
function request(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set('Cookie', cookie);
  return app.request(path, { ...init, headers });
}
async function upload(project: string) {
  const png = await sharp({ create: { width: 16, height: 12, channels: 3, background: 'orange' } }).png().toBuffer();
  const body = new FormData();
  body.set('scope', 'project');
  body.set('file', new File([new Uint8Array(png)], 'Reference.png', { type: 'image/png' }));
  const response = await request('/api/projects/' + project + '/production-media', { method: 'POST', body });
  expect(response.status).toBe(201);
  return (await response.json() as { assetId: string }).assetId;
}

test('GC retains a real Shot List attachment after Mood Boards removes its attachment operation', async () => {
  const project = createFixture('shot-retention'), doc = new Y.Doc();
  try {
    const assetId = await upload(project);
    const scriptId = 'qa7r1a-script';
    const source = shotSources(parseFountain('INT. STUDIO - DAY\n\nA light flickers.'));
    const shot = anchorShot(doc, scriptId, source, [[...source.printable.keys()][1]], () => false, { title: 'Master' });
    const attachment = crypto.randomUUID();
    writeFields(doc, scriptId, [
      ['shotImageFields', attachment, 'exists', true], ['shotImageFields', attachment, 'shotId', shot],
      ['shotImageFields', attachment, 'assetId', assetId], ['shotImageFields', attachment, 'position', 'a0'],
    ]);
    const writer = { writer: user, clock: 0 };
    const board = createMoodBoard(doc, writer, 'References');
    const card = addMoodCard(doc, writer, board, 'image', 'Window');
    const undo = new Y.UndoManager(doc.getMap('mbCards'), { captureTimeout: 0 });
    updateMoodFields(doc, writer, 'mbCards', card, { assetId });
    undo.undo();
    expect(projectShots(doc, scriptId, source).shots[0].images[0].assetId).toBe(assetId);
    const get = () => request('/api/projects/' + project + '/production-media/' + assetId);
    expect((await get()).status).toBe(200);
    const removed = gcUnreferencedMedia(db, project, doc, { now: Date.now() + 8 * 86_400_000 });
    expect.soft(removed).toEqual([]);
    expect((await get()).status).toBe(200);
  } finally { doc.destroy(); }
});

test('duplicating a board with missing on-disk image bytes preserves the caption and an image placeholder', async () => {
  const project = createFixture('missing-duplicate'), doc = new Y.Doc();
  try {
    const assetId = await upload(project);
    const writer = { writer: user, clock: 0 };
    const board = createMoodBoard(doc, writer, 'References');
    const card = addMoodCard(doc, writer, board, 'image', 'Window');
    updateMoodFields(doc, writer, 'mbCards', card, { assetId });
    editMoodText(doc, card, 'caption', 0, 0, 'Caption survives');
    saveState('project:' + project, doc);
    rmSync(join(dataDir, 'production-media', assetId + '.webp'));
    expect(readProjectMediaBytes(db, project, assetId)).toBeNull();
    const archive = await request('/api/projects/' + project + '/moodboards/archive');
    expect(archive.status).toBe(200);
    const copy = await request('/api/projects/' + project + '/duplicate', { method: 'POST' });
    expect(copy.status).toBe(200);
    const result = await copy.json() as { project: { id: string } };
    const duplicate = readDoc('project:' + result.project.id);
    try {
      const item = projectMoodBoards(duplicate).boards[0].cards[0];
      expect(item.id).not.toBe(card);
      expect(item.caption).toBe('Caption survives');
      expect(item.assetId).toBeTruthy();
      expect(readProjectMediaBytes(db, result.project.id, item.assetId!)).toBeNull();
    } finally { duplicate.destroy(); }
  } finally { doc.destroy(); }
});

test('reordered section and image captions agree in the grid projection, CSV, PDF and release', async () => {
  const project = createFixture('out-order'), doc = new Y.Doc();
  try {
    const assetId = await upload(project);
    const writer = { writer: user, clock: 0 };
    const board = createMoodBoard(doc, writer, 'References');
    const image = addMoodCard(doc, writer, board, 'image', 'Window');
    const missing = addMoodCard(doc, writer, board, 'image', 'Missing image');
    const section = addMoodCard(doc, writer, board, 'section', 'Interiors');
    moveMoodCard(doc, writer, section, board, missing);
    moveMoodCard(doc, writer, image, section);
    updateMoodFields(doc, writer, 'mbCards', image, { assetId, decorative: true });
    updateMoodFields(doc, writer, 'mbCards', missing, { assetId: crypto.randomUUID() });
    const captions = ['Room references', 'Fenêtre de nuit', 'Missing poster'];
    for (const [index, id] of [section, image, missing].entries()) {
      editMoodText(doc, id, 'caption', 0, 0, captions[index]);
    }
    const grid = projectMoodBoards(doc).boards[0].cards;
    expect(grid.map(card => card.caption)).toEqual(captions);
    saveState('project:' + project, doc);

    const route = '/api/projects/' + project + '/moodboards/' + board;
    function expectOrder(output: string) {
      const indices = captions.map(caption => output.indexOf(caption));
      expect(indices[0]).toBeGreaterThanOrEqual(0);
      expect(indices[1]).toBeGreaterThan(indices[0]);
      expect(indices[2]).toBeGreaterThan(indices[1]);
    }
    const csv = await request(route + '/export/csv');
    expect(csv.status).toBe(200);
    const csvText = await csv.text();
    expectOrder(csvText);
    expect(csvText.split('\r\n').find(line => line.includes('Missing poster'))).toMatch(/,missing$/);
    const pdf = await request(route + '/export/pdf');
    expect(pdf.status).toBe(200);
    const pdfText = execFileSync('pdftotext', ['-', '-'], { input: Buffer.from(await pdf.arrayBuffer()), encoding: 'utf8' });
    expectOrder(pdfText);
    expect(pdfText).toContain('Image unavailable');

    const cards = [image, section];
    const preview = await request(route + '/export/preview?' + new URLSearchParams({ cards: JSON.stringify(cards) }));
    const { basis } = await preview.json() as { basis: string };
    const release = await request(route + '/releases', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cards, basis, targets: false, rights: true }),
    });
    expect(release.status).toBe(201);
    const { url } = await release.json() as { url: string };
    const token = url.split('/').at(-1);
    const published = await app.request('/api/public/moodboards/' + token + '/view');
    expect(published.status).toBe(200);
    const { data } = await published.json() as { data: { cards: { id: string; caption: string }[] } };
    expect(data.cards.map(({ id, caption }) => [id, caption]))
      .toEqual(grid.slice(0, 2).map(({ id, caption }) => [id, caption]));
  } finally { doc.destroy(); }
});

test('GC preserves an image attachment operation that can still be redone in a pane', async () => {
  const project = createFixture('redo-retention'), doc = new Y.Doc();
  try {
    const assetId = await upload(project);
    const writer = { writer: user, clock: 0 };
    const board = createMoodBoard(doc, writer, 'References');
    const card = addMoodCard(doc, writer, board, 'image', 'Window');
    const undo = new Y.UndoManager(doc.getMap('mbCards'), { captureTimeout: 0 });
    updateMoodFields(doc, writer, 'mbCards', card, { assetId });
    undo.undo();
    expect(projectMoodBoards(doc).byCard.get(card)?.assetId).toBeNull();
    expect(undo.canRedo()).toBe(true);

    // GC gets the server's project state. Redo history still lives on the client.
    saveState('project:' + project, doc);
    const server = readDoc('project:' + project);
    try {
      expect.soft(gcUnreferencedMedia(db, project, server, { now: Date.now() + 8 * 86_400_000 })).toEqual([]);
      undo.redo();
      expect(projectMoodBoards(doc).byCard.get(card)?.assetId).toBe(assetId);
      expect(readProjectMediaBytes(db, project, assetId)).not.toBeNull();
    } finally { server.destroy(); undo.destroy(); }
  } finally { doc.destroy(); }
});

test('archive rejects a malformed stored card root instead of silently dropping it', async () => {
  const project = createFixture('malformed-root'), doc = new Y.Doc();
  try {
    createMoodBoard(doc, { writer: user, clock: 0 }, 'References');
    doc.getArray('mbCards').insert(0, ['Existing data under the wrong root shape']);
    saveState('project:' + project, doc);
    const response = await request('/api/projects/' + project + '/moodboards/archive');
    expect(response.status).toBe(422);
  } finally { doc.destroy(); }
});
