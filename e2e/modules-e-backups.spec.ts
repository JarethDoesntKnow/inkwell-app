import { expect, test } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
import * as Y from 'yjs';
import { ADMIN, asAdmin } from './helpers';

test('account archive keeps all document kinds and round-trips an absent contributor', async ({ page }) => {
  await asAdmin(page);
  const created = await page.request.post('/api/projects', { data: { name: 'Batch E archive' } });
  expect(created.ok()).toBe(true);
  const { project } = await created.json();
  const importFile = async (name: string, buffer: Buffer) => {
    const response = await page.request.post(`/api/projects/${project.id}/import`, {
      multipart: { file: { name, mimeType: 'application/octet-stream', buffer } },
    });
    expect(response.ok()).toBe(true);
    return (await response.json()).document;
  };
  const entry = { version: 2, value: { notes: ['Keep this data'] } };
  const script = await importFile('Opaque.json', Buffer.from(JSON.stringify({
    meta: { template: 'feature', lang: 'en', extensions: { version: 1, modules: { 'absent.plugin': entry } } },
    blocks: [{ kind: 'line', id: 'heading', type: 'scene', runs: [{ text: 'INT. ARCHIVE - DAY' }] }],
  })));
  const note = await importFile('Notebook.md', Buffer.from('# Archive note'));
  const newMap = await page.request.post(`/api/projects/${project.id}/docs`, {
    data: { name: 'Archive map', kind: 'mindmap' },
  });
  expect(newMap.ok()).toBe(true);
  const { document: map } = await newMap.json();

  const archive = await page.request.get('/api/me/export');
  expect(archive.ok()).toBe(true);
  const files = unzipSync(await archive.body());
  const manifest = JSON.parse(strFromU8(files['inkwell-backup.json']));
  expect(manifest).toMatchObject({ kind: 'account', account: { email: ADMIN.email } });
  expect(manifest.modules).not.toHaveProperty('absent.plugin');
  expect(manifest.index).toEqual(expect.arrayContaining([
    expect.objectContaining({ project: project.name, kind: 'script', document: script.name }),
    expect.objectContaining({ project: project.name, kind: 'notes', document: note.name }),
    expect.objectContaining({ project: project.name, kind: 'mindmap', document: map.name }),
  ]));
  const file = (id: string, extension: string) => {
    const name = Object.keys(files).find(key => key.endsWith(`-${id}.${extension}`));
    expect(name).toBeDefined();
    return files[name!];
  };
  const rawNote = new Y.Doc();
  Y.applyUpdate(rawNote, file(note.id, 'ydoc'));
  expect(rawNote.getText('md').toString()).toBe('# Archive note');
  expect(strFromU8(file(note.id, 'md'))).toBe('# Archive note');
  expect(JSON.parse(strFromU8(file(map.id, 'mindmap.json')))).toBeDefined();

  const restored = await importFile('Restored.json', Buffer.from(file(script.id, 'json')));
  const exported = await page.request.get(`/api/docs/${restored.id}/export/json`);
  expect(exported.ok()).toBe(true);
  const { document } = await exported.json();
  expect(document.meta.extensions.modules['absent.plugin']).toEqual(entry);
  expect(document.blocks[0].runs[0].text).toBe('INT. ARCHIVE - DAY');
});
