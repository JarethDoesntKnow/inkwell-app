import { expect, test, type Page } from '@playwright/test';
import { asAdmin } from './helpers';

async function projectWithScript(page: Page, name: string) {
  const response = await page.request.post('/api/projects', { data: { name } });
  expect(response.ok()).toBeTruthy();
  const { project } = await response.json();
  const script = {
    meta: { template: 'feature', tags: [{ id: 'tag', name: 'Umbrella', category: 'props', color: '#a371f7', element: true }] },
    blocks: [
      { kind: 'line', type: 'scene', id: 'test-scene', runs: [{ text: `INT. ${name.toUpperCase()} - DAY` }] },
      { kind: 'line', type: 'action', id: 'test-action', runs: [{ text: 'Umbrella', tags: ['tag'] }, { text: ' beside a door.' }] },
    ],
  };
  const imported = await page.request.post(`/api/projects/${project.id}/import`, { multipart: {
    file: { name: 'Feature.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(script)) },
  } });
  expect(imported.ok()).toBeTruthy();
  const { document } = await imported.json();
  return { projectId: project.id as string, docId: document.id as string, path: `/p/${project.id}/d/${document.id}` };
}

async function navigate(page: Page, path: string) {
  await page.evaluate(path => {
    history.pushState(null, '', path);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
}

async function baselineKey(page: Page, projectId: string, docId: string) {
  return page.evaluate(({ projectId, docId }) => {
    const connections = (window as Window & { __inkConns?: Map<string, { ydoc: { getMap(name: string): Map<string, unknown> } }> }).__inkConns;
    const entries = connections?.get(`project:${projectId}`)?.ydoc.getMap('breakdown');
    return entries && [...entries.keys()].find(key => key.startsWith(`${docId}|`) && key.endsWith('|s'));
  }, { projectId, docId });
}

test('editor overlay detaches on tab changes and mounts on the active split editor', async ({ page }) => {
  await asAdmin(page);
  const project = await projectWithScript(page, 'Overlay');
  await page.goto(project.path);
  const editors = page.locator('.pm-script:visible');
  await expect(editors).toHaveCount(1);
  await page.getByRole('button', { name: 'Split right', exact: true }).click();
  await expect(editors).toHaveCount(2);
  const bubble = page.getByRole('dialog', { name: 'Breakdown tagger' });
  for (const pane of [1, 0]) {
    const editor = editors.nth(pane);
    await editor.focus();
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Control+Shift+ArrowLeft');
    await page.keyboard.press('Control+Shift+g');
    await expect(bubble).toHaveCount(1);
    await expect(bubble.getByLabel('Element name')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(bubble).toHaveCount(0);
  }
  await page.keyboard.press('Control+Alt+k');
  await expect(page.getByRole('article')).toBeVisible();
  await expect(bubble).toHaveCount(0);
});

test('the project effect releases the previous project and baselines the next one', async ({ page }) => {
  await asAdmin(page);
  const first = await projectWithScript(page, 'First baseline');
  const second = await projectWithScript(page, 'Second baseline');
  await page.goto(first.path);
  await expect.poll(() => baselineKey(page, first.projectId, first.docId)).toBeTruthy();
  const key = (await baselineKey(page, first.projectId, first.docId))!;
  await navigate(page, second.path);
  await expect(page.locator('.pm-script:visible')).toContainText('SECOND BASELINE');
  // The collaboration cache retains this Y.Doc briefly even after its consumers release it.
  await page.evaluate(({ projectId, key }) => {
    const connections = (window as Window & { __inkConns: Map<string, { ydoc: { getMap(name: string): Map<string, unknown> } }> }).__inkConns;
    connections.get(`project:${projectId}`)!.ydoc.getMap('breakdown').delete(key);
  }, { projectId: first.projectId, key });
  await expect.poll(() => baselineKey(page, second.projectId, second.docId)).toBeTruthy();
  expect(await baselineKey(page, first.projectId, first.docId)).toBeFalsy();
  await navigate(page, first.path);
  await expect.poll(() => baselineKey(page, first.projectId, first.docId)).toBe(key);
});
