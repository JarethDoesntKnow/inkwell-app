import { expect, test } from '@playwright/test';
import { asAdmin, newUserContext } from './helpers';

test('project search returns script lines, note lines and mind map titles only within the project', async ({ page, browser }) => {
  await asAdmin(page);
  const create = async (name: string) => (await (await page.request.post('/api/projects', { data: { name, kind: 'empty' } })).json()).project;
  const project = await create('Batch E search');
  const other = await create('Batch E other search');
  const add = async (id: string, name: string, content: string) => {
    const response = await page.request.post(`/api/projects/${id}/import`, {
      multipart: { file: { name, mimeType: 'application/octet-stream', buffer: Buffer.from(content) } },
    });
    expect(response.ok()).toBe(true);
    return (await response.json()).document;
  };
  const script = await add(project.id, 'Story.fountain', 'INT. SEARCHNEEDLE - DAY\n\nAction.');
  const note = await add(project.id, 'Notebook.md', '# First line\nSearchneedle in a note');
  await add(other.id, 'Other.md', 'Searchneedle in a separate project');
  const createMap = await page.request.post(`/api/projects/${project.id}/docs`, { data: { kind: 'mindmap', name: 'Searchneedle map' } });
  expect(createMap.ok()).toBe(true);
  const { document: map } = await createMap.json();

  const endpoint = `/api/projects/${project.id}/search?q=%20SEARCHNEEDLE%20`;
  const response = await page.request.get(endpoint);
  expect(response.ok()).toBe(true);
  expect((await response.json()).results).toEqual([
    { docId: script.id, docName: script.name, kind: 'script', lineId: expect.any(String), type: 'scene', index: 0, text: 'INT. SEARCHNEEDLE - DAY' },
    { docId: note.id, docName: note.name, kind: 'notes', index: 1, text: 'Searchneedle in a note' },
    { docId: map.id, docName: map.name, kind: 'mindmap', index: 0, text: 'Searchneedle map' },
  ]);
  const outsider = await newUserContext(browser, 'Search outsider', 'modules-e-search-outsider@example.com');
  try {
    expect((await outsider.page.request.get(endpoint)).status()).toBe(403);
  } finally {
    await outsider.ctx.close();
  }
});
