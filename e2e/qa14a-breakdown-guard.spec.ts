import { test, expect, type Page } from '@playwright/test';
import { asAdmin } from './helpers';

// B49 (data side): the server schema guard runs on load and on every update; a real
// editor edit must leave every other block, mark, tag, revision, column, lock and the
// title page exactly as they were.
const types = ['scene', 'action', 'character', 'parenthetical', 'dialogue', 'transition', 'shot', 'centered', 'note', 'lyrics', 'section', 'synopsis'];
const script = {
  meta: {
    template: 'feature',
    titlePage: { title: 'Guard Café 🚀', authors: 'Writer', contact: 'w@example.test' },
    tags: [{ id: 'tp', name: 'Lantern', color: '#123456', category: 'props', element: true }, { id: 'tc', name: 'MARA', color: '#654321', category: 'cast', element: true }],
    revisions: { drafts: [{ id: 'blue', name: 'Blue', color: '#a0c4ff', date: '2026-11-15' }], current: 'blue' },
    production: { version: 1, scenes: [{ scene: 0, notes: 'GUARD NOTE', items: [{ name: 'Rain', category: 'sfx' }] }] },
  },
  blocks: [
    ...types.map((type, i) => ({
      kind: 'line', id: `g${i}`, type, ...(type === 'scene' ? { sceneNumber: '7A' } : {}), ...(type === 'section' ? { level: 2 } : {}),
      ...(i === 1 ? { lockedBy: 'someone-else', color: '#ff0000' } : {}), ...(i === 2 ? { ml: 0.5, mr: 1.25 } : {}), ...(i === 4 ? { revLine: 'blue' } : {}),
      runs: [
        { text: `${type} plain `, bold: true },
        { text: 'Lantern', italic: true, underline: true, tags: ['tp', 'tc'] },
        { text: ' added', rev: 'blue' },
        { text: ' struck', del: true, rev: 'blue' },
      ],
    })),
    { kind: 'columns', id: 'cols', variant: 'dual', columns: [[{ kind: 'line', id: 'cl', type: 'dialogue', runs: [{ text: 'Left side', bold: true, tags: ['tp'] }] }], [{ kind: 'line', id: 'cr', type: 'dialogue', runs: [{ text: 'Right side', underline: true }] }]] },
    { kind: 'line', id: 'gend', type: 'action', runs: [{ text: 'END LINE' }] },
  ],
};

async function exported(page: Page, id: string) {
  return (await (await page.request.get(`/api/docs/${id}/export/json`)).json()).document;
}

test('QA14a guard keeps every block, mark, tag, revision, column, lock and title page through import, live edits and reload', async ({ page }, info) => {
  await asAdmin(page);
  const { project } = await (await page.request.post('/api/projects', { data: { name: 'QA14a guard content' } })).json();
  const upload = await page.request.post(`/api/projects/${project.id}/import`, { multipart: { file: { name: 'Guard.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(script)) } } });
  expect(upload.ok()).toBe(true);
  const { document } = await upload.json();
  const before = await exported(page, document.id);
  // nothing the source carried was dropped on import + guard
  const flat = JSON.stringify(before.blocks);
  for (const needle of ['"lockedBy":"someone-else"', '"ml":0.5', '"mr":1.25', '"revLine":"blue"', '"del":true', '"sceneNumber":"7A"', '"level":2', '"variant":"dual"', 'Right side', '"color":"#ff0000"']) expect(flat).toContain(needle);
  expect(before.blocks.filter((b: any) => b.kind === 'line').map((b: any) => b.type)).toEqual([...types, 'action']);
  expect(before.meta.titlePage.title).toBe('Guard Café 🚀');
  await page.goto(`/p/${project.id}/d/${document.id}`);
  const editor = page.locator('.pm-script:visible');
  await expect(editor).toBeVisible();
  await expect(editor.getByText('END LINE')).toBeVisible();
  await editor.getByText('END LINE').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' EDITED');
  const endText = async () => (await exported(page, document.id)).blocks.find((b: any) => b.id === 'gend').runs.map((r: any) => r.text).join('');
  await expect.poll(endText).toBe('END LINE EDITED');
  await page.reload();
  await expect(page.locator('.pm-script:visible').getByText('END LINE EDITED')).toBeVisible();
  await page.screenshot({ path: info.outputPath('guard-after-edit.png'), fullPage: true });
  expect(await endText()).toBe('END LINE EDITED');
  const after = await exported(page, document.id);
  const strip = (blocks: any[]) => blocks.map((b) => (b.id === 'gend' ? { ...b, runs: [] } : b));
  // the edited line may pick up the active revision mark; every other block is unchanged
  expect(strip(after.blocks)).toEqual(strip(before.blocks));
  expect(after.meta.titlePage).toEqual(before.meta.titlePage);
  expect(after.meta.tags).toEqual(before.meta.tags);
  expect(after.meta.revisions).toEqual(before.meta.revisions);
  expect(after.meta.production.scenes[0].notes).toBe('GUARD NOTE');
  expect(JSON.stringify(after.meta.production)).toContain('Rain');
});

test('QA14a live overlapping tags and bold written by the editor survive the server guard and a reload', async ({ page }, info) => {
  await asAdmin(page);
  const { project } = await (await page.request.post('/api/projects', { data: { name: `QA14a live guard ${Date.now()}` } })).json();
  const imp = await (await page.request.post(`/api/projects/${project.id}/import`, { multipart: { file: { name: 'Live.fountain', mimeType: 'text/plain', buffer: Buffer.from('INT. KITCHEN - NIGHT\n\nMaya grabs a red umbrella and her leather jacket.\n') } } })).json();
  const docId = imp.document.id;
  await page.goto(`/p/${project.id}/d/${docId}`);
  await expect(page.locator('.pm-script:visible .el-scene')).toHaveCount(1);
  const on = page.getByRole('button', { name: /Breakdown mode/ });
  await page.waitForTimeout(400);
  if (!(await on.isVisible())) {
    await page.keyboard.press('Control+p');
    await page.getByRole('dialog').getByRole('combobox').or(page.getByRole('dialog').getByRole('textbox')).first().fill('Toggle breakdown mode');
    await page.keyboard.press('Enter');
  }
  await expect(on).toHaveCount(1);
  const select = (phrase: string) => page.locator('.pm-script:visible').evaluate((root, phrase) => {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const i = n.textContent!.indexOf(phrase);
      if (i < 0) continue;
      (root as HTMLElement).focus();
      const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + phrase.length);
      getSelection()!.removeAllRanges(); getSelection()!.addRange(r); return;
    }
    throw new Error('not found ' + phrase);
  }, phrase);
  const bubble = page.getByRole('dialog', { name: 'Breakdown tagger' });
  await select('red umbrella'); await expect(bubble).toBeVisible(); await bubble.getByRole('button', { name: 'Tag as Props', exact: true }).click();
  await select('umbrella'); await expect(bubble).toBeVisible(); await bubble.getByRole('button', { name: 'Tag as Wardrobe', exact: true }).click();
  await select('Maya'); await page.keyboard.press('Control+b');
  const exportedRuns = async () => (await (await page.request.get(`/api/docs/${docId}/export/json`)).json()).document.blocks[1].runs;
  await expect.poll(async () => (await exportedRuns()).filter((r: any) => (r.tags || []).length === 2).map((r: any) => r.text).join('')).toBe('umbrella');
  await expect.poll(async () => (await exportedRuns()).find((r: any) => r.bold)?.text).toBe('Maya');
  await page.reload();
  await expect(page.locator('.pm-script:visible .el-scene')).toHaveCount(1);
  await page.keyboard.press('Control+Alt+k');
  await expect(page.locator('.breakdown-scene').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Elements (2)' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('live-tags-after-reload.png') });
  const runs = await exportedRuns();
  expect(runs.map((r: any) => r.text).join('')).toBe('Maya grabs a red umbrella and her leather jacket.');
  expect(runs.filter((r: any) => (r.tags || []).length).map((r: any) => r.text).join('')).toBe('red umbrella');
  expect(runs.find((r: any) => r.bold)?.text).toBe('Maya');
});
