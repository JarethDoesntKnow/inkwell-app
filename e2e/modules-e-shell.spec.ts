import { expect, test } from '@playwright/test';
import { asAdmin } from './helpers';

test('legacy tabs and preferences survive reload and missing tabs can be closed', async ({ page }) => {
  await asAdmin(page);
  const { project } = await (await page.request.post('/api/projects', { data: { name: 'Batch E saved layout' } })).json();
  await page.evaluate(({ projectId, docId }) => {
    localStorage.setItem('inkwell:prefs', JSON.stringify({ theme: 'light', breakdownMode: true }));
    localStorage.setItem(`inkwell:layout:${projectId}`, JSON.stringify({
      type: 'leaf', id: 'old-pane', active: 'missing-tab', tabs: [
        { id: 'old-script', kind: 'script', docId },
        { id: 'old-cards', kind: 'cards', docId },
        { id: 'missing-tab', kind: 'missing.page', version: 7, payload: { value: 'preserve' } },
      ],
    }));
  }, { projectId: project.id, docId: project.documents[0].id });
  await page.goto(`/p/${project.id}`);
  const recovery = page.getByRole('alert').filter({ hasText: 'This module is unavailable.' });
  await expect(recovery).toBeVisible();
  await recovery.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('tab', { name: /^Cards:/ }).click();
  await expect(page.getByRole('tab', { name: /^Cards:/ })).toHaveAttribute('aria-selected', 'true');
  await page.reload();
  await expect(page.getByRole('tab', { name: /^Cards:/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab', { name: 'missing.page' })).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});
