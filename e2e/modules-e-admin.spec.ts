import { expect, test } from '@playwright/test';
import { asAdmin, newUserContext } from './helpers';

test('admin routes reject regular users and preserve the active administrator', async ({ page, browser }) => {
  await asAdmin(page);
  const admin = (await (await page.request.get('/api/me')).json()).user;
  const ordinary = await newUserContext(browser, 'Ordinary member', 'modules-e-admin-ordinary@example.com');
  try {
    expect((await ordinary.page.request.get('/api/admin/users')).status()).toBe(403);
    expect((await ordinary.page.request.patch('/api/admin/settings', { data: {} })).status()).toBe(403);
    expect((await page.request.patch(`/api/admin/users/${admin.id}`, { data: { isAdmin: false } })).status()).toBe(400);
    expect((await page.request.patch(`/api/admin/users/${admin.id}`, { data: { disabled: true } })).status()).toBe(400);
    expect((await page.request.delete(`/api/admin/users/${admin.id}`)).status()).toBe(400);
    expect((await page.request.get('/api/admin/users')).ok()).toBe(true);
  } finally {
    await ordinary.ctx.close();
  }
});

test('deleting a group removes its grants and clears project links', async ({ page, browser }) => {
  await asAdmin(page);
  const email = 'modules-e-cascade-member@example.com';
  const member = await newUserContext(browser, 'Cascade member', email);
  try {
    const { group } = await (await page.request.post('/api/groups', { data: { name: 'Batch E cascade team' } })).json();
    const { project } = await (await page.request.post('/api/projects', { data: { name: 'Batch E cascade project' } })).json();
    const groupPath = `/api/groups/${group.id}`;
    const projectPath = `/api/projects/${project.id}`;
    expect((await page.request.post(`${groupPath}/members`, { data: { email } })).ok()).toBe(true);
    expect((await page.request.patch(projectPath, { data: { groupId: group.id } })).ok()).toBe(true);
    expect((await member.page.request.delete(groupPath)).status()).toBe(403);
    expect((await member.page.request.get(projectPath)).ok()).toBe(true);
    expect((await page.request.delete(groupPath)).ok()).toBe(true);
    expect((await member.page.request.get(projectPath)).status()).toBe(403);
    const { groups } = await (await member.page.request.get('/api/groups')).json();
    expect(groups.map((group: { id: string }) => group.id)).not.toContain(group.id);
    expect((await (await page.request.get(projectPath)).json()).project.groupId).toBeNull();
  } finally {
    await member.ctx.close();
  }
});
