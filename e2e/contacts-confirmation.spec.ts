import { expect, test } from '@playwright/test';
import { shotProject } from './fixtures/shots';

test('permission confirmation stays focusable and inert until a release count retry succeeds', async ({ page }) => {
  const { projectId } = await shotProject(page);
  await page.getByRole('button', { name: 'Command palette (Ctrl/Cmd+P)', exact: true }).click();
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByRole('combobox').fill('Open Contacts');
  await palette.getByRole('option').filter({ hasText: 'Open Contacts' }).first().click();

  const directory = page.locator('.contacts-shell:visible');
  await directory.getByRole('button', { name: 'New person', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'New person' });
  await form.getByLabel('Display name').fill('Permission retry');
  await form.getByRole('button', { name: 'Create person' }).click();
  await directory.getByRole('heading', { name: 'Permission retry' }).waitFor();

  let calls = 0;
  await page.route('**/api/projects/' + projectId + '/callsheets/releases', async route => {
    if (++calls === 1) await route.fulfill({ status: 503, json: { error: 'Unavailable' } });
    else await route.continue();
  });

  const permission = directory.getByLabel('Allow phone on approved public contact cards');
  await permission.click();
  const dialog = page.getByRole('dialog', { name: 'Change public contact permission' });
  const confirm = dialog.getByRole('button', { name: 'Confirm permission' });
  await expect(dialog.getByRole('status')).toHaveText('Release count is unavailable.');
  await expect(confirm).toHaveAttribute('aria-disabled', 'true');
  await confirm.focus();
  await expect(confirm).toBeFocused();
  await confirm.press('Enter');
  await confirm.evaluate(button => button.click());
  await expect(dialog).toBeVisible();
  await expect(permission).not.toBeChecked();

  await dialog.getByRole('button', { name: 'Retry release count' }).click();
  await expect(dialog.getByRole('status')).toHaveText('This project has 0 published releases.');
  await confirm.click();
  await expect(dialog).toHaveCount(0);
  await expect(permission).toBeChecked();
});
