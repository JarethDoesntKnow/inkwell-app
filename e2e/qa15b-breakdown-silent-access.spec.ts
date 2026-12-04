import { test, expect, type Page, type Browser } from '@playwright/test';
import { asAdmin, newUserContext } from './helpers';
import * as Y from 'yjs';
import { HocuspocusProvider } from '@hocuspocus/provider';
import WebSocket from 'ws';

/**
 * QA14b: live access over already-open sockets. A client that only listens (no awareness, no edits)
 * never sends a message, so a check that runs only before the next incoming message never fires for it.
 */
const token = async (ctx: { cookies(): Promise<{ name: string; value: string }[]> }) => (await ctx.cookies()).find((c) => c.name.includes('session'))!.value;

async function setup(page: Page, browser: Browser, how: 'member' | 'group' | 'admin') {
  await asAdmin(page);
  const { project } = await (await page.request.post('/api/projects', { data: { name: `Live ${how} ${Date.now()}` } })).json();
  const { document: scriptDoc } = await (await page.request.post(`/api/projects/${project.id}/import`, { multipart: { file: { name: 'L.fountain', mimeType: 'text/plain', buffer: Buffer.from('INT. ROOM - DAY\n\nOriginal words.\n') } } })).json();
  const email = `qa14b-live-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.com`;
  const member = await newUserContext(browser, 'Listener', email);
  const { user } = await (await member.page.request.get('/api/me')).json();
  let groupId = '';
  if (how === 'group') {
    const { group } = await (await page.request.post('/api/groups', { data: { name: `G${Date.now()}` } })).json();
    groupId = group.id;
    expect((await page.request.post(`/api/groups/${groupId}/members`, { data: { email } })).ok()).toBe(true);
    expect((await page.request.patch(`/api/projects/${project.id}`, { data: { groupId, groupRole: 'editor' } })).ok()).toBe(true);
  } else if (how === 'member') expect((await page.request.post(`/api/projects/${project.id}/members`, { data: { email, role: 'editor' } })).ok()).toBe(true);
  else expect((await page.request.patch(`/api/admin/users/${user.id}`, { data: { isAdmin: true } })).ok()).toBe(true);
  return { projectId: project.id as string, docId: scriptDoc.id as string, member, user, groupId };
}

function connect(tok: string, name: string, listenOnly: boolean) {
  const doc = new Y.Doc();
  const provider = new HocuspocusProvider({ url: `ws://localhost:${process.env.E2E_PORT}/collab`, name, document: doc, token: tok, WebSocketPolyfill: WebSocket, ...(listenOnly ? { awareness: null } : {}) } as ConstructorParameters<typeof HocuspocusProvider>[0]);
  return { doc, provider };
}

const routes = {
  'group deleted': { how: 'group', act: (p: Page, s: Awaited<ReturnType<typeof setup>>) => p.request.delete(`/api/groups/${s.groupId}`) },
  'user deleted': { how: 'member', act: (p: Page, s: Awaited<ReturnType<typeof setup>>) => p.request.delete(`/api/admin/users/${s.user.id}`) },
  'project deleted': { how: 'member', act: (p: Page, s: Awaited<ReturnType<typeof setup>>) => p.request.delete(`/api/projects/${s.projectId}`) },
  'logout': { how: 'member', act: (_p: Page, s: Awaited<ReturnType<typeof setup>>) => s.member.page.request.post('/api/auth/logout') },
  'admin rights removed': { how: 'admin', act: (p: Page, s: Awaited<ReturnType<typeof setup>>) => p.request.patch(`/api/admin/users/${s.user.id}`, { data: { isAdmin: false } }) },
  'user disabled': { how: 'member', act: (p: Page, s: Awaited<ReturnType<typeof setup>>) => p.request.patch(`/api/admin/users/${s.user.id}`, { data: { disabled: true } }) },
  'group relinked': { how: 'group', act: (p: Page, s: Awaited<ReturnType<typeof setup>>) => p.request.patch(`/api/projects/${s.projectId}`, { data: { groupId: null } }) },
  'password added': { how: 'member', act: (p: Page, s: Awaited<ReturnType<typeof setup>>) => p.request.patch(`/api/projects/${s.projectId}`, { data: { password: 'qa15b-password' } }) },
  'member removed': { how: 'member', act: (p: Page, s: Awaited<ReturnType<typeof setup>>) => p.request.delete(`/api/projects/${s.projectId}/members/${s.user.id}`) },
  'group member removed': { how: 'group', act: (p: Page, s: Awaited<ReturnType<typeof setup>>) => p.request.delete(`/api/groups/${s.groupId}/members/${s.user.id}`) },
} as const;

for (const [route, { how, act }] of Object.entries(routes)) {
  test(`B48 a listening socket stops receiving project and script edits after ${route}`, async ({ page, browser }) => {
    const s = await setup(page, browser, how);
    const open: ReturnType<typeof connect>[] = [];
    try {
      const mine = await token(page.context());
      const theirs = await token(s.member.ctx);
      const listenProject = connect(theirs, `project:${s.projectId}`, true);
      const listenScript = connect(theirs, `doc:${s.docId}`, true);
      const ownerProject = connect(mine, `project:${s.projectId}`, false);
      const ownerScript = connect(mine, `doc:${s.docId}`, false);
      open.push(listenProject, listenScript, ownerProject, ownerScript);
      for (const c of open) await expect.poll(() => c.provider.isSynced).toBe(true);
      ownerProject.doc.getText('bdnote:x|y').insert(0, 'before ');
      await expect.poll(() => listenProject.doc.getText('bdnote:x|y').toString()).toBe('before ');
      expect((await act(page, s)).ok()).toBe(true);
      await page.waitForTimeout(500);
      for (const listener of [listenProject, listenScript]) await expect.poll(() => listener.provider.status).not.toBe('connected');
      // The owner keeps working (on a deleted project the owner's own socket may be refused too, which is fine).
      ownerProject.doc.getText('bdnote:x|y').insert(7, 'SECRET');
      ownerScript.doc.transact(() => {
        const line = new Y.XmlElement('line');
        line.setAttribute('id', 'secret-line');
        line.setAttribute('type', 'action');
        line.insert(0, [new Y.XmlText('SECRET PLAN')]);
        ownerScript.doc.getXmlFragment('prosemirror').push([line]);
      });
      await page.waitForTimeout(2500);
      expect(listenProject.doc.getText('bdnote:x|y').toString(), 'project socket kept receiving after access was removed').not.toContain('SECRET');
      expect(listenScript.doc.getXmlFragment('prosemirror').toString(), 'script socket kept receiving after access was removed').not.toContain('SECRET');
    } finally {
      open.forEach((c) => { c.provider.destroy(); c.doc.destroy(); });
      await s.member.ctx.close();
    }
  });
}

