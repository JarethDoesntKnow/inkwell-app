import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { asAdmin } from './helpers';

interface Chunk {
  file: string;
  imports?: string[];
  isEntry?: boolean;
}

test('public shares load their registered renderer without booting the private app', async ({ page, browser }) => {
  const manifest = JSON.parse(readFileSync(join(process.env.WEB_DIST || 'apps/web/dist', '.vite/manifest.json'), 'utf8')) as Record<string, Chunk>;
  const entry = Object.keys(manifest).find(key => manifest[key].isEntry)!;
  const eager = new Set<string>();
  function visit(key: string) {
    if (eager.has(key)) return;
    eager.add(key);
    manifest[key].imports?.forEach(visit);
  }
  visit(entry);
  const privateKeys = ['src/MainApp.tsx', 'src/modules/breakdown/ViewEntry.tsx', 'src/modules/entities/ViewEntry.tsx'];
  const privateFiles = privateKeys.map(key => {
    expect(eager.has(key)).toBe(false);
    return manifest[key].file;
  });
  const sheets = 'src/modules/breakdown/SharedSheets.tsx';
  expect(eager.has(sheets)).toBe(false);

  await asAdmin(page);
  const { project } = await (await page.request.post('/api/projects', { data: { name: 'Public boot' } })).json();
  const imp = await (await page.request.post(`/api/projects/${project.id}/import`, {
    multipart: { file: { name: 'Sheet.fountain', mimeType: 'text/plain', buffer: Buffer.from('INT. OFFICE - DAY\n\nAction.') } },
  })).json();
  const { link } = await (await page.request.post(`/api/projects/${project.id}/share-links`, {
    data: { kind: 'breakdown', docId: imp.document.id },
  })).json();
  const context = await browser.newContext();
  try {
    const guest = await context.newPage();
    const paths: string[] = [];
    const sockets: string[] = [];
    guest.on('request', request => paths.push(new URL(request.url()).pathname));
    guest.on('websocket', socket => sockets.push(socket.url()));
    await guest.goto(`${link.url}?source=crew`);
    await expect(guest.getByRole('article', { name: 'Scene 1' })).toContainText('INT. OFFICE - DAY');
    expect(paths).toContain(`/${manifest[sheets].file}`);
    expect(paths.filter(path => path.startsWith('/api/'))).toEqual([`/api/public/share/${link.token}`]);
    expect(sockets).toEqual([]);
    for (const file of privateFiles) expect(paths).not.toContain(`/${file}`);
  } finally {
    await context.close();
  }
});
