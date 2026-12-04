import { expect, type Page } from '@playwright/test';
import { asAdmin } from '../helpers';

export async function shotProject(page: Page, screenplay =
  'INT. TEST ROOM - DAY\n\nThe camera follows a private action.\n\nEXT. STREET - NIGHT\n\nA car leaves.') {
  await asAdmin(page);
  const { project } = await (await page.request.post('/api/projects', { data: { name: 'Coverage' } })).json();
  const response = await page.request.post('/api/projects/' + project.id + '/import', { multipart: {
    file: { name: 'Coverage.fountain', mimeType: 'text/plain', buffer: Buffer.from(screenplay) },
  } });
  expect(response.ok()).toBeTruthy();
  const { document } = await response.json();
  await page.goto('/p/' + project.id + '/d/' + document.id);
  await expect(page.locator('.pm-script:visible')).toContainText('private action');
  await expect(page.getByText('Saved & synced')).toBeVisible();
  // builder: Sync can finish while the initial workspace chunks still lock screenplay input.
  await expect(page.locator('.pm-script[contenteditable="true"]:not([inert]):visible')).toBeVisible();
  return { projectId: project.id as string, docId: document.id as string };
}

export async function createShot(page: Page, title: string, line = 'private action') {
  await page.locator('.pm-script:visible .el').filter({ hasText: line }).click();
  await page.getByRole('button', { name: 'Create shot from selection', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Create shot from selection' });
  await dialog.getByLabel('Title').fill(title);
  await dialog.getByRole('button', { name: 'Save shot' }).click();
  await expect(page.getByRole('heading', { name: 'Shot list', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Shot inspector' }).getByLabel('Title')).toHaveValue(title);
}
