import { expect, test, type Page } from '@playwright/test';
import { HocuspocusProvider } from '@hocuspocus/provider';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { asAdmin, newUserContext } from './helpers';

async function connect(page: Page, baseURL: string, name: string) {
  const token = (await page.context().cookies()).find((c) => c.name.includes('session'))!.value;
  const doc = new Y.Doc();
  let refused: string | undefined;
  const provider = new HocuspocusProvider({
    url: new URL('/collab', baseURL).href.replace(/^http/, 'ws'),
    name, token, document: doc, WebSocketPolyfill: WebSocket,
    onAuthenticationFailed: ({ reason }) => { refused = reason; },
  });
  return { doc, provider, refusal: () => refused, close: () => { provider.destroy(); doc.destroy(); } };
}

test('message observers resume after unload without duplicating notifications or granting write access', async ({ page, browser, baseURL }) => {
  await asAdmin(page);
  const { user: owner } = await (await page.request.get('/api/me')).json();
  const { project } = await (await page.request.post('/api/projects', { data: { name: 'Message observer lifecycle' } })).json();
  const { document } = await (await page.request.post(`/api/projects/${project.id}/import`, { multipart: {
    file: { name: 'messages.fountain', mimeType: 'text/plain', buffer: Buffer.from('INT. ROOM - DAY\n\nA quiet room.\n') },
  } })).json();
  const email = `message-lifecycle-${Date.now()}@example.com`;
  const member = await newUserContext(browser, 'Message lifecycle', email);
  const { user } = await (await member.page.request.get('/api/me')).json();
  const members = `/api/projects/${project.id}/members`;
  const names = [`comments:${document.id}`, `chat:${project.id}`];
  const active = new Set<Awaited<ReturnType<typeof connect>>>();
  const open = async (actor: Page, name: string) => {
    const connection = await connect(actor, baseURL!, name);
    active.add(connection);
    return connection;
  };
  const close = (c: Awaited<ReturnType<typeof connect>>) => { c.close(); active.delete(c); };
  const docCount = async () => (await (await page.request.get('/api/health')).json()).docs;
  const matchingNotifications = async () => (await (await page.request.get('/api/notifications')).json()).notifications
    .filter((n: { actorId: string; link: string }) => n.actorId === user.id && n.link.startsWith(`/p/${project.id}`))
    .map((n: { body: string }) => n.body).sort();

  try {
    expect((await page.request.post(members, { data: { email, role: 'commenter' } })).ok()).toBeTruthy();
    const before = await docCount();
    for (const [index, name] of names.entries()) {
      const kind = index === 0 ? 'comment' : 'chat';
      const write = (doc: Y.Doc, id: string) => {
        const message = { id, text: id, author: user.id, authorName: user.name, ts: Date.now(), mentions: [owner.id] };
        if (kind === 'comment') doc.getMap('threads').set(id, { id, createdAt: Date.now(), author: user.id, messages: [message] });
        else doc.getArray('messages').push([message]);
      };
      const first = await open(member.page, name);
      await expect.poll(() => first.provider.isSynced).toBe(true);
      write(first.doc, `${kind}-first`);
      await expect.poll(matchingNotifications).toContain(`${kind}-first`);
      close(first);
      await expect.poll(docCount).toBe(before);

      const second = await open(member.page, name);
      await expect.poll(() => second.provider.isSynced).toBe(true);
      write(second.doc, `${kind}-second`);
      await expect.poll(matchingNotifications).toContain(`${kind}-second`);
      close(second);
      await expect.poll(docCount).toBe(before);
    }
    const expected = ['chat-first', 'chat-second', 'comment-first', 'comment-second'];
    expect(await matchingNotifications()).toEqual(expected);

    expect((await page.request.patch(`${members}/${user.id}`, { data: { role: 'viewer' } })).ok()).toBeTruthy();
    const viewer = await open(member.page, names[0]);
    await expect.poll(() => viewer.provider.isSynced).toBe(true);
    expect(viewer.provider.authorizedScope).toBe('readonly');
    viewer.doc.getMap('threads').delete('comment-first');
    expect(viewer.provider.hasUnsyncedChanges).toBe(true);
    close(viewer);
    await expect.poll(docCount).toBe(before);
    const observer = await open(page, names[0]);
    await expect.poll(() => observer.provider.isSynced).toBe(true);
    expect(observer.doc.getMap('threads').has('comment-first')).toBe(true);

    expect((await page.request.delete(`${members}/${user.id}`)).ok()).toBeTruthy();
    const formerMember = await open(member.page, names[1]);
    await expect.poll(formerMember.refusal).toBeTruthy();
    expect(await matchingNotifications()).toEqual(expected);
  } finally {
    for (const connection of active) connection.close();
    await member.ctx.close();
  }
});
