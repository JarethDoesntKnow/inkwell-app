import { expect, test } from '@playwright/test';
import { asAdmin, newUserContext } from './helpers';

test('replacement import requires an editor and preserves document identity', async ({ page, browser }) => {
  await asAdmin(page);
  const { project } = await (await page.request.post('/api/projects', { data: { name: 'Replacement access' } })).json();
  const docId = project.documents[0].id;
  const email = 'replacement-editor@example.com';
  const { ctx, page: member } = await newUserContext(browser, 'Replacement reader', email);
  try {
    const access = `/api/projects/${project.id}/members`;
    const added = await page.request.post(access, { data: { email, role: 'viewer' } });
    expect(added.ok()).toBeTruthy();
    const role = async (value: string) => {
      const { members } = await (await page.request.get(access)).json();
      const user = members.find((entry: { email: string }) => entry.email === email);
      expect(user).toBeTruthy();
      expect((await page.request.patch(`${access}/${user.id}`, { data: { role: value } })).ok()).toBeTruthy();
    };
    const replace = () => member.request.post(`/api/docs/${docId}/import`, {
      multipart: { file: { name: 'replacement.fountain', mimeType: 'text/plain', buffer: Buffer.from('INT. REPLACED - DAY\n\nA red lamp.') } },
    });
    const read = () => page.request.get(`/api/docs/${docId}/script`);
    const before = await (await read()).json();
    expect((await replace()).status()).toBe(403);
    expect(await (await read()).json()).toEqual(before);
    await role('editor');
    expect((await replace()).ok()).toBeTruthy();
    const after = await (await read()).json();
    expect(after.document.id).toBe(docId);
    expect(after.script.blocks).toMatchObject([{ type: 'scene', runs: [{ text: 'INT. REPLACED - DAY' }] }, { type: 'action', runs: [{ text: 'A red lamp.' }] }]);
  } finally {
    await ctx.close();
  }
});
