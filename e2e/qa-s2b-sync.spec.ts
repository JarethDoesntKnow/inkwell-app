import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import * as Y from 'yjs';
import WebSocket from 'ws';
import { HocuspocusProvider } from '@hocuspocus/provider';
import { anchorShot, parseKey, projectShots, readRegisters, shotSources, writeFields } from '@inkwell/shared/modules/shot-list';
import { createShot, shotProject } from './fixtures/shots';
import { newUserContext } from './helpers';

const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: true });
const summary = (page: Page) => page.locator('.shot-summary:visible');
const line = (page: Page, text: string) => page.locator('.pm-script:visible .el').filter({ hasText: text });

type Raw = { doc: Y.Doc; provider: HocuspocusProvider; failure?: string; close(): void };
/** A raw collaboration socket. `generation === null` sends a token without a generation. */
async function raw(page: Page, name: string, generation: string | null): Promise<Raw> {
  const session = (await page.context().cookies()).find(cookie => cookie.name.includes('session'))!.value;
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

async function script(page: Page, docId: string) {
  const response = await page.request.get(`/api/docs/${docId}/script`);
  await expect(response).toBeOK();
  return shotSources((await response.json()).script);
}

const lineId = (source: ReturnType<typeof shotSources>, text: string) =>
  [...source.printable].find(([, line]) => line.text.includes(text))![0];

async function member(owner: Page, browser: Browser, projectId: string, docId: string, role: 'editor' | 'viewer') {
  const email = `qa-s2b-${role}-${randomUUID()}@example.com`;
  const peer = await newUserContext(browser, 'Second crew', email);
  const response = await owner.request.post(`/api/projects/${projectId}/members`, { data: { email, role } });
  expect(response.ok(), await response.text()).toBe(true);
  const { user } = await (await peer.page.request.get('/api/me')).json();
  await peer.page.goto(`/p/${projectId}/d/${docId}`);
  await expect(line(peer.page, 'private action')).toBeVisible();
  return { ...peer, path: `/api/projects/${projectId}/members/${user.id}` };
}

async function restoreInPlace(page: Page, docId: string) {
  const backup = await page.request.get(`/api/docs/${docId}/export/json`);
  await expect(backup).toBeOK();
  const response = await page.request.post(`/api/docs/${docId}/import?mode=restore`, { multipart: {
    file: { name: 'Coverage.json', mimeType: 'application/json', buffer: await backup.body() },
  } });
  expect(response.ok(), await response.text()).toBe(true);
}

test('S22 S13 forged, stale and missing socket generations and a fresh downgrade cannot write shot fields', async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Master');
  await expect(summary(page)).toContainText('Saved');
  const name = 'project:' + projectId;
  const source = await script(page, docId);
  const csv = async () => (await page.request.get(`/api/docs/${docId}/shot-list/csv?recovery=true`)).text();
  const sockets: Raw[] = [];
  let peer: BrowserContext | undefined;
  try {
    const owner = await raw(page, name, '0');
    sockets.push(owner);
    await expect.poll(() => owner.provider.isSynced).toBe(true);
    const shotId = projectShots(owner.doc, docId, source).shots[0].id;

    const forged = await raw(page, name, randomUUID());
    sockets.push(forged);
    await expect.poll(() => forged.failure).toMatch(/^replacement:/);
    expect(forged.provider.isSynced).toBe(false);
    writeFields(forged.doc, docId, [['shotFields', shotId, 'title', 'Forged generation']]);

    await restoreInPlace(page, docId);
    // The owner socket authenticated with the old generation and is still open.
    writeFields(owner.doc, docId, [['shotFields', shotId, 'title', 'Stale generation']]);

    const bare = await raw(page, name, null);
    sockets.push(bare);
    await expect.poll(() => bare.failure).toMatch(/^replacement:/);
    const generation = bare.failure!.slice('replacement:'.length);
    expect(generation).not.toBe('0');
    writeFields(bare.doc, docId, [['shotFields', shotId, 'title', 'Missing generation']]);

    const crew = await member(page, browser, projectId, docId, 'editor');
    peer = crew.ctx;
    const editor = await raw(crew.page, name, generation);
    sockets.push(editor);
    await expect.poll(() => editor.provider.isSynced).toBe(true);
    // Control: the current generation can write.
    writeFields(editor.doc, docId, [['shotFields', shotId, 'lensMm', 35]]);
    await expect.poll(csv).toMatch(/,35,/);
    expect((await page.request.patch(crew.path, { data: { role: 'viewer' } })).ok()).toBe(true);
    writeFields(editor.doc, docId, [['shotFields', shotId, 'title', 'Demoted write']]);

    await page.waitForTimeout(2_000);
    const saved = await csv();
    expect(saved).toContain('Master');
    expect(saved).not.toMatch(/Forged generation|Stale generation|Missing generation|Demoted write/);
    await page.reload();
    await expect(page.getByText('Saved & synced')).toBeVisible();
    await expect(page.getByText(/Forged generation|Stale generation|Missing generation|Demoted write/)).toHaveCount(0);
  } finally {
    for (const socket of sockets) socket.close();
    await peer?.close();
  }
});

test('S13 an editor socket cannot relink onto another writer’s locked line by writing one register twice', async ({ page, browser }, info) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Master');
  await expect(summary(page)).toContainText('Saved');
  const { user } = await (await page.request.get('/api/me')).json();
  const sockets: Raw[] = [];
  let peer: BrowserContext | undefined;
  try {
    // The owner locks the second scene's action line.
    const scriptSocket = await raw(page, 'doc:' + docId, '0');
    sockets.push(scriptSocket);
    await expect.poll(() => scriptSocket.provider.isSynced).toBe(true);
    const fragment = scriptSocket.doc.getXmlFragment('prosemirror');
    const element = fragment.toArray().find(node => node instanceof Y.XmlElement && node.toString().includes('A car leaves.')) as Y.XmlElement;
    element.setAttribute('lockedBy', user.id);
    await button(page, 'Go to script').click();
    await expect(line(page, 'A car leaves.')).toHaveClass(/locked-me/);
    const source = await script(page, docId);
    const locked = lineId(source, 'A car leaves.'), heading = lineId(source, 'EXT. STREET');
    expect(source.lines.get(locked)!.lockedBy).toBe(user.id);

    const crew = await member(page, browser, projectId, docId, 'editor');
    peer = crew.ctx;
    await expect(line(crew.page, 'A car leaves.')).toHaveClass(/locked-other/);
    const editor = await raw(crew.page, 'project:' + projectId, '0');
    sockets.push(editor);
    await expect.poll(() => editor.provider.isSynced).toBe(true);
    const shotId = projectShots(editor.doc, docId, source).shots[0].id;
    const refs = editor.doc.getMap('shotRefFields');
    const saved = new Set(refs.keys());
    editor.doc.transact(() => {
      anchorShot(editor.doc, docId, source, [heading], () => false, { shotId });
      for (const [entry, value] of [...refs]) {
        const envelope = value as { v: unknown };
        if (!saved.has(entry) && parseKey(entry, 4)?.[2] === 'lineId' && envelope.v === heading) refs.set(entry, { ...envelope, v: locked });
      }
    });

    const observer = await raw(page, 'project:' + projectId, '0');
    sockets.push(observer);
    await expect.poll(() => observer.provider.isSynced).toBe(true);
    await page.waitForTimeout(1_500);
    await button(page, 'Shot list').click();
    await button(page, /^\d-1 Master$/).click();
    await page.screenshot({ path: info.outputPath('locked-line-relink.png') });
    const covered = [...readRegisters(observer.doc, docId).data.get('shotRefFields')!.values()].map(fields => fields.get('lineId'));
    expect(covered, 'the server accepted a reference to the locked line').not.toContain(locked);
  } finally {
    for (const socket of sockets) socket.close();
    await peer?.close();
  }
});

test('S22 offline shot notes in another script survive an in-place restore of this script', async ({ page, browser }, info) => {
  const { projectId, docId } = await shotProject(page);
  const second = await page.request.post(`/api/projects/${projectId}/import`, { multipart: {
    file: { name: 'Second.fountain', mimeType: 'text/plain', buffer: Buffer.from('INT. OTHER ROOM - DAY\n\nAn unrelated action.') },
  } });
  await expect(second).toBeOK();
  const otherId = (await second.json()).document.id as string;
  await page.goto(`/p/${projectId}/d/${otherId}`);
  await createShot(page, 'Other', 'unrelated action');
  await expect(summary(page)).toContainText('Saved');
  const otherCsv = async () => (await page.request.get(`/api/docs/${otherId}/shot-list/csv?recovery=true`)).text();

  const context = await browser.newContext({ storageState: await page.context().storageState() });
  try {
    const peer = await context.newPage();
    await peer.goto(`/p/${projectId}/d/${otherId}`);
    await button(peer, 'Shot list').click();
    await button(peer, '1-1 Other').click();
    await expect(summary(peer)).toContainText('Saved');
    const socket = (offline: boolean) => peer.evaluate(({ id, offline }) => {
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
    await socket(true);
    await context.setOffline(true);
    await expect(summary(peer)).toContainText('Offline');
    await peer.getByLabel('Notes', { exact: true }).fill('Offline note for the other script');
    await peer.getByLabel('Angle').selectOption('low');

    await restoreInPlace(page, docId);
    await context.setOffline(false);
    await socket(false);
    await expect(summary(peer)).toContainText('Saved', { timeout: 20_000 });
    await peer.waitForTimeout(1_000);
    await peer.screenshot({ path: info.outputPath('other-script-after-restore.png') });
    const saved = await otherCsv();
    expect(saved, 'offline edits to a script that was not restored were discarded').toContain('Offline note for the other script');
    expect(saved).toMatch(/,low,/);
  } finally {
    await context.close();
  }
});
