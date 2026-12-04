import { test, expect } from '@playwright/test';
import { asAdmin, newUserContext } from './helpers';
import * as Y from 'yjs';
import { HocuspocusProvider } from '@hocuspocus/provider';
import WebSocket from 'ws';

for (const action of ['group delete', 'group relink', 'group role', 'group member removal', 'member removal', 'member role', 'user disabled', 'user deleted', 'admin removed', 'project deleted', 'password added', 'password changed', 'logout'] as const) {
  test(`access version rejects open socket writes after ${action}`, async ({ page, browser }) => {
    await asAdmin(page);
    const { project } = await (await page.request.post('/api/projects', { data: { name: `Access ${action}` } })).json();
    const { document: scriptDoc } = await (await page.request.post(`/api/projects/${project.id}/import`, { multipart: { file: { name: 'Access.fountain', mimeType: 'text/plain', buffer: Buffer.from('INT. ROOM - DAY\n\nOriginal words.\n') } } })).json();
    await page.goto(`/p/${project.id}/d/${scriptDoc.id}`);
    await expect(page.locator('.pm-script:visible')).toBeVisible();
    const email = `version-${Date.now()}-${Math.random()}@example.com`;
    const member = await newUserContext(browser, 'Crew', email);
    const { user } = await (await member.page.request.get('/api/me')).json();
    const groupAction = action.startsWith('group');
    let groupId = '';
    if (groupAction) {
      const { group } = await (await page.request.post('/api/groups', { data: { name: 'Crew' } })).json(); groupId = group.id;
      expect((await page.request.post(`/api/groups/${groupId}/members`, { data: { email } })).ok()).toBe(true);
      expect((await page.request.patch(`/api/projects/${project.id}`, { data: { groupId, groupRole: 'editor' } })).ok()).toBe(true);
    } else expect((await page.request.post(`/api/projects/${project.id}/members`, { data: { email, role: 'editor' } })).ok()).toBe(true);
    if (action === 'password changed') {
      expect((await page.request.patch(`/api/projects/${project.id}`, { data: { password: 'old-password-123' } })).ok()).toBe(true);
      expect((await member.page.request.post(`/api/projects/${project.id}/unlock`, { data: { password: 'old-password-123' } })).ok()).toBe(true);
    }
    if (action === 'admin removed') expect((await page.request.patch(`/api/admin/users/${user.id}`, { data: { isAdmin: true } })).ok()).toBe(true);
    const docs: Y.Doc[] = [], providers: HocuspocusProvider[] = [];
    async function connect(token: string, name = `project:${project.id}`) {
      const doc = new Y.Doc(); docs.push(doc);
      const provider = new HocuspocusProvider({ url: `ws://localhost:${process.env.E2E_PORT}/collab`, name, document: doc, token, WebSocketPolyfill: WebSocket }); providers.push(provider);
      await expect.poll(() => provider.isSynced).toBe(true); return doc;
    }
    try {
      const writer = await connect((await member.ctx.cookies()).find(c => c.name.includes('session'))!.value);
      const reader = await connect((await page.context().cookies()).find(c => c.name.includes('session'))!.value);
      const scriptWriter = await connect((await member.ctx.cookies()).find(c => c.name.includes('session'))!.value, `doc:${scriptDoc.id}`);
      const scriptReader = await connect((await page.context().cookies()).find(c => c.name.includes('session'))!.value, `doc:${scriptDoc.id}`);
      const before = scriptReader.getXmlFragment('prosemirror').toString();
      writer.getText('bdnote:test|scene').insert(0, 'allowed');
      await expect.poll(() => reader.getText('bdnote:test|scene').toString()).toBe('allowed');
      let response;
      if (action === 'group delete') response = await page.request.delete(`/api/groups/${groupId}`);
      if (action === 'group relink') response = await page.request.patch(`/api/projects/${project.id}`, { data: { groupId: null } });
      if (action === 'group role') response = await page.request.patch(`/api/projects/${project.id}`, { data: { groupId, groupRole: 'viewer' } });
      if (action === 'group member removal') response = await page.request.delete(`/api/groups/${groupId}/members/${user.id}`);
      if (action === 'member removal' || action === 'admin removed') response = await page.request.delete(`/api/projects/${project.id}/members/${user.id}`);
      if (action === 'admin removed') response = await page.request.patch(`/api/admin/users/${user.id}`, { data: { isAdmin: false } });
      if (action === 'member role') response = await page.request.patch(`/api/projects/${project.id}/members/${user.id}`, { data: { role: 'viewer' } });
      if (action === 'user disabled') response = await page.request.patch(`/api/admin/users/${user.id}`, { data: { disabled: true } });
      if (action === 'user deleted') response = await page.request.delete(`/api/admin/users/${user.id}`);
      if (action === 'project deleted') response = await page.request.delete(`/api/projects/${project.id}`);
      if (action.startsWith('password')) response = await page.request.patch(`/api/projects/${project.id}`, { data: { password: 'new-password-123' } });
      if (action === 'logout') response = await member.page.request.post('/api/auth/logout');
      expect(response?.ok()).toBe(true);
      writer.getText('bdnote:test|scene').insert(0, 'REVOKED');
      scriptWriter.transact(() => { scriptWriter.getXmlFragment('prosemirror').delete(0, scriptWriter.getXmlFragment('prosemirror').length); scriptWriter.getMap('meta').set('tag:forged', {id:'forged',name:'FORBIDDEN',category:'props'}); });
      await page.waitForTimeout(800);
      expect(reader.getText('bdnote:test|scene').toString()).toBe('allowed');
      expect(scriptReader.getXmlFragment('prosemirror').toString()).toBe(before);
      expect(scriptReader.getMap('meta').has('tag:forged')).toBe(false);
    } finally { providers.forEach(p => p.destroy()); docs.forEach(d => d.destroy()); await member.ctx.close(); }
  });
}
