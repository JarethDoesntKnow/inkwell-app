import { expect, test } from '@playwright/test';
import { asAdmin, newProject } from './helpers';

test('custom line type settings survive reopening the editor after reload', async ({ page }) => {
  await asAdmin(page);
  await newProject(page, 'Custom line types');
  const openFormat = async () => {
    await page.keyboard.press('Control+p');
    await page.getByPlaceholder(/type a command/i).fill('Document format');
    await page.getByText(/Document format: template/).click();
    return page.getByRole('dialog', { name: 'Document format' });
  };
  const dialog = await openFormat();
  await dialog.getByLabel('New custom line type').fill('Sound cue');
  await dialog.getByRole('button', { name: 'Add custom line type' }).click();
  await dialog.getByLabel('Sound cue width', { exact: true }).fill('4.5');
  await dialog.getByLabel('Sound cue uppercase').check();
  await page.keyboard.press('Escape');
  await expect(page.getByText('Saved & synced')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Saved & synced')).toBeVisible();
  const reopened = await openFormat();
  await expect(reopened.getByLabel('Element name')).toHaveValue('Sound cue');
  await expect(reopened.getByLabel('Sound cue width', { exact: true })).toHaveValue('4.5');
  await expect(reopened.getByLabel('Sound cue uppercase')).toBeChecked();
});

test('project and document creation use their selected templates', async ({ page }) => {
  await asAdmin(page);
  const response = await page.request.post('/api/projects', { data: { name: 'Template fixtures', template: 'av' } });
  expect(response.ok()).toBeTruthy();
  const { project } = await response.json();
  const [first] = project.documents;
  const created = await page.request.post(`/api/projects/${project.id}/docs`, {
    data: { name: 'Stage template', kind: 'script', template: 'stageplay' },
  });
  expect(created.ok()).toBeTruthy();
  const { document } = await created.json();
  const script = async (id: string) => (await (await page.request.get(`/api/docs/${id}/script`)).json()).script;
  expect(await script(first.id)).toMatchObject({
    meta: { template: 'av', titlePage: { title: 'Template fixtures' } },
    blocks: [{ type: 'scene' }, { variant: 'av', columns: [[{ type: 'video' }], [{ type: 'audio' }]] }],
  });
  expect(await script(document.id)).toMatchObject({
    meta: { template: 'stageplay', titlePage: { title: 'Stage template' } },
    blocks: [{ type: 'section', runs: [{ text: 'ACT I' }] }, { type: 'scene', runs: [{ text: 'SCENE 1' }] }, { type: 'action' }],
  });
});
