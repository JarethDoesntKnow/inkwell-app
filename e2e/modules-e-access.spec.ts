import { expect, test } from '@playwright/test';
import { asAdmin, newUserContext } from './helpers';

test('removing group membership revokes an already-open editor connection', async ({ page, browser }) => {
  await asAdmin(page);
  const email = 'modules-e-group-editor@example.com';
  const editor = await newUserContext(browser, 'Group editor', email);
  try {
    const uid = (await (await editor.page.request.get('/api/me')).json()).user.id;
    const { group } = await (await page.request.post('/api/groups', { data: { name: 'Batch E team' } })).json();
    const { project } = await (await page.request.post('/api/projects', { data: { name: 'Batch E group project' } })).json();
    const path = `/api/projects/${project.id}`;
    const docId = project.documents[0].id;
    expect((await page.request.post(`/api/groups/${group.id}/members`, { data: { email } })).ok()).toBe(true);
    expect((await page.request.patch(path, { data: { groupId: group.id, groupRole: 'editor' } })).ok()).toBe(true);
    await editor.page.goto(`/p/${project.id}/d/${docId}`);
    const script = editor.page.locator('.pm-script:visible');
    await expect(script).toHaveAttribute('contenteditable', 'true');
    await script.locator('.el').first().click();
    await editor.page.keyboard.type('Group edit before removal');
    await expect.poll(async () => (await page.request.get(`/api/docs/${docId}/script`)).text()).toContain('Group edit before removal');
    expect((await page.request.delete(`/api/groups/${group.id}/members/${uid}`)).ok()).toBe(true);
    await expect(editor.page).toHaveURL(/\/$/);
    expect((await editor.page.request.get(path)).status()).toBe(403);
    expect((await editor.page.request.get(`/api/docs/${docId}/script`)).status()).toBe(403);
  } finally {
    await editor.ctx.close();
  }
});
