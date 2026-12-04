import { expect, test } from '@playwright/test';
import { asAdmin } from './helpers';

test('a format quick fix opens a closed script and applies to the source line', async ({ page }) => {
  await asAdmin(page);
  const { project } = await (await page.request.post('/api/projects', {
    data: { name: 'Closed script checks' },
  })).json();
  const imported = await page.request.post(`/api/projects/${project.id}/import`, {
    multipart: { file: {
      name: 'Checks.fountain', mimeType: 'text/plain',
      buffer: Buffer.from('INT. ROOM - DAY\n\nA  lamp flickers.\n\nThe door opens.\n'),
    } },
  });
  expect(imported.ok()).toBeTruthy();
  const { document } = await imported.json();
  await page.goto(`/p/${project.id}/d/${document.id}`);
  await expect(page.locator('.pm-script')).toBeVisible();
  await page.getByRole('button', { name: 'Index cards', exact: true }).click();
  await expect(page.locator('.index-card[draggable=true]')).toBeVisible();
  await page.getByRole('tab', { name: 'Checks', exact: true }).locator('.tab-close').click();
  await expect(page.locator('.pm-script:visible')).toHaveCount(0);
  await page.keyboard.press('Control+p');
  await page.getByPlaceholder(/command/i).fill('Run format');
  await page.getByRole('option', { name: 'Tools: Run format, tense & shortening checks' }).click();
  await page.locator('.issue').filter({ hasText: 'Contains double spaces.' }).getByRole('button', { name: 'Fix' }).click();
  await expect(page.locator('.pm-script:visible .el').filter({ hasText: 'A lamp flickers.' })).toBeVisible();
  await expect(page.locator('.pm-script:visible .el').filter({ hasText: 'The door opens.' })).toBeVisible();
});
