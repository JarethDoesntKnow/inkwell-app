import { createServer } from 'node:http';
import { expect, test } from '@playwright/test';
import { asAdmin } from './helpers';

test('translation failures are atomic, except that a failed title keeps its source text', async ({ page, request }) => {
  await asAdmin(page);
  const project = await page.request.post('/api/projects', { data: { name: 'Translation boundary' } });
  expect(project.ok()).toBeTruthy();
  const { project: { id: pid } } = await project.json();
  const imported = await page.request.post(`/api/projects/${pid}/import`, { multipart: {
    file: { name: 'source.fountain', mimeType: 'text/plain', buffer: Buffer.from('Title: Source title\n\nINT. ROOM - DAY\n\nSomeone waits.\n') },
  } });
  expect(imported.ok()).toBeTruthy();
  const { document: { id } } = await imported.json();
  const url = `/api/docs/${id}/translate`;
  const data = { target: 'fr' };
  expect((await request.post(url, { data })).status()).toBe(401);

  let mode: 'malformed' | 'short' | 'title failure' = 'malformed';
  const provider = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { messages } = JSON.parse(Buffer.concat(chunks).toString());
    const strings: string[] = JSON.parse(messages[1].content);
    if (mode === 'title failure' && strings[0] === 'Source title') {
      res.writeHead(503).end();
      return;
    }
    const content = mode === 'malformed' ? 'invalid' : mode === 'short' ? '[]' : JSON.stringify(strings.map((s) => `${s} FR`));
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  await new Promise<void>((resolve) => provider.listen(0, '127.0.0.1', resolve));
  const address = provider.address();
  if (!address || typeof address === 'string') throw new Error('Translation provider has no TCP address');
  const settings = '/api/admin/settings';
  const previous = (await (await page.request.get(settings)).json()).integrations?.translate;
  try {
    expect((await page.request.patch(settings, { data: { translate: { kind: 'openai', url: `http://127.0.0.1:${address.port}` } } })).ok()).toBeTruthy();
    const documents = async () => (await (await page.request.get('/api/projects')).json()).projects.find((p: { id: string }) => p.id === pid).documents;
    const before = await documents();
    const invalid = await page.request.post(url, { data });
    expect(invalid.status()).toBe(502);
    expect((await invalid.json()).error).toMatch(/unexpected response/);
    mode = 'short';
    const short = await page.request.post(url, { data });
    expect(short.status()).toBe(502);
    expect((await short.json()).error).toMatch(/different number of lines/);
    expect(await documents()).toEqual(before);

    mode = 'title failure';
    const result = await page.request.post(url, { data });
    expect(result.ok()).toBeTruthy();
    const { document } = await result.json();
    const { script } = await (await page.request.get(`/api/docs/${document.id}/script`)).json();
    expect(script.meta.titlePage.title).toBe('Source title');
    expect(script.blocks[1].runs[0].text).toBe('Someone waits. FR');
  } finally {
    await page.request.patch(settings, { data: { translate: previous ?? { kind: 'none' } } });
    provider.close();
  }
});
