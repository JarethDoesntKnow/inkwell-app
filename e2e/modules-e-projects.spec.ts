import { expect, test } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
import { asAdmin } from './helpers';

test('duplication remaps document parents and production records, and folder deletion is recursive', async ({ page }) => {
  await asAdmin(page);
  const { project } = await (await page.request.post('/api/projects', { data: { name: 'Batch E folder', kind: 'empty' } })).json();
  const docs = `/api/projects/${project.id}/docs`;
  const createFolder = async (name: string, parentId?: string) => {
    const response = await page.request.post(docs, { data: { name, kind: 'folder', parentId } });
    expect(response.ok()).toBe(true);
    return (await response.json()).document;
  };
  const folder = await createFolder('Outer');
  const inner = await createFolder('Inner', folder.id);
  const imported = await page.request.post(`/api/projects/${project.id}/import`, {
    multipart: { file: { name: 'Nested.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
      meta: { template: 'feature', lang: 'en', production: { version: 1, scenes: [{ scene: 0, notes: 'Copy this sheet note' }] } },
      blocks: [{ kind: 'line', type: 'scene', id: 'nested-heading', runs: [{ text: 'INT. NESTED - DAY' }] }],
    })) } },
  });
  expect(imported.ok()).toBe(true);
  const { document: source } = await imported.json();
  expect((await page.request.patch(`/api/docs/${source.id}`, { data: { parentId: inner.id } })).ok()).toBe(true);
  await page.goto(`/p/${project.id}/d/${source.id}`);
  await expect(page.locator('.pm-script')).toBeVisible();
  await page.locator('.pm-script .el-scene').click();
  await page.keyboard.press('Control+Alt+m');
  const comment = page.getByPlaceholder('Write a comment… (@ to mention)');
  await comment.fill('Keep the source discussion');
  await comment.press('Enter');

  const comments = async (id: string) => {
    const files = unzipSync(await (await page.request.get('/api/me/export')).body());
    const key = Object.keys(files).find(name => name.endsWith(`-${id}.comments.json`));
    return key ? strFromU8(files[key]) : '';
  };
  await expect.poll(() => comments(source.id)).toContain('Keep the source discussion');
  const duplication = await page.request.post(`/api/projects/${project.id}/duplicate`);
  expect(duplication.ok()).toBe(true);
  const { project: copy } = await duplication.json();
  const find = (name: string) => copy.documents.find((doc: { name: string }) => doc.name === name);
  const copiedFolder = find(folder.name);
  const copiedInner = find(inner.name);
  const copiedScript = find(source.name);
  expect(copiedFolder.id).not.toBe(folder.id);
  expect(copiedInner).toMatchObject({ parentId: copiedFolder.id });
  expect(copiedScript).toMatchObject({ parentId: copiedInner.id });
  expect(copiedScript.id).not.toBe(source.id);
  const exported = await page.request.get(`/api/docs/${copiedScript.id}/export/json`);
  expect(await exported.text()).toContain('nested-heading');
  const scenes = await page.request.get(`/api/docs/${copiedScript.id}/breakdown/scenes.csv`);
  expect(await scenes.text()).toContain('Copy this sheet note');
  expect(await comments(copiedScript.id)).toBe('');

  const deletion = await page.request.delete(`/api/docs/${folder.id}`);
  expect(deletion.ok()).toBe(true);
  expect((await deletion.json()).deleted).toEqual([folder.id, inner.id, source.id]);
  expect((await page.request.get(`/api/docs/${source.id}/script`)).status()).toBe(404);
  expect((await page.request.get(`/api/docs/${copiedScript.id}/script`)).ok()).toBe(true);
});
