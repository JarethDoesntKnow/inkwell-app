import { expect, test } from '@playwright/test';
import { asAdmin, newUserContext } from './helpers';

test('outline refuses to drop another editor’s locked scene into a section', async ({ page, browser }) => {
  await asAdmin(page);
  const { project } = await (await page.request.post('/api/projects', { data: { name: 'Locked outline move' } })).json();
  const { document } = await (await page.request.post(`/api/projects/${project.id}/import`, {
    multipart: { file: { name: 'Outline.fountain', mimeType: 'text/plain', buffer: Buffer.from(
      '# First act\n\nINT. KITCHEN - DAY\n\nThe door is locked.\n\n# Second act\n\nINT. GARAGE - DAY\n\nAn empty room.',
    ) } },
  })).json();
  const url = `/p/${project.id}/d/${document.id}`;
  await page.goto(url);
  await page.locator('.pm-script .el-action').filter({ hasText: 'The door is locked.' }).click();
  await page.keyboard.press('Control+p');
  await page.getByRole('dialog').getByRole('combobox').or(page.getByRole('dialog').getByRole('textbox')).first().fill('Lock / unlock line');
  await page.keyboard.press('Enter');
  await expect(page.locator('.pm-script .locked-me')).toHaveCount(1);

  const email = 'locked-outline@example.com';
  const editor = await newUserContext(browser, 'Outline editor', email);
  try {
    expect((await page.request.post(`/api/projects/${project.id}/members`, { data: { email, role: 'editor' } })).ok()).toBe(true);
    await editor.page.goto(url);
    await editor.page.getByRole('tablist', { name: 'Right sidebar views' }).getByRole('tab', { name: 'Outline', exact: true }).click();
    const outline = editor.page.getByRole('tree', { name: 'Outline' });
    const kitchen = outline.getByRole('treeitem').filter({ hasText: 'KITCHEN' });
    const second = outline.locator('.outline-item.section').filter({ hasText: 'Second act' });
    await kitchen.dispatchEvent('dragstart');
    await second.dispatchEvent('drop');
    await expect(editor.page.getByText('This scene has lines locked by a collaborator, so it can’t be changed here.')).toBeVisible();
    await expect(outline.getByRole('treeitem')).toHaveText([/KITCHEN/, /GARAGE/]);
    await expect(second.locator('..').getByRole('treeitem')).toHaveText(/GARAGE/);
  } finally {
    await editor.ctx.close();
  }
});
