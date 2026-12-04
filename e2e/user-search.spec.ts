import { expect, test } from '@playwright/test';
import { asAdmin, newProject, newUserContext } from './helpers';

test('the Share dialog suggests co-members for a non-admin', async ({ page, browser }) => {
  await asAdmin(page);
  const owner = await newUserContext(browser, 'Project owner', 'search-owner@example.com');
  const collaboratorEmail = 'search-collaborator@example.com';
  const collaborator = await newUserContext(browser, 'Search Collaborator', collaboratorEmail);
  try {
    const shared = await owner.page.request.post('/api/projects', { data: { name: 'Shared workspace' } });
    expect(shared.ok()).toBe(true);
    const { project } = await shared.json();
    const invite = await owner.page.request.post(`/api/projects/${project.id}/members`, {
      data: { email: collaboratorEmail, role: 'editor' },
    });
    expect(invite.ok()).toBe(true);

    await newProject(owner.page, 'Next project');
    await owner.page.getByRole('button', { name: 'Share', exact: true }).click();
    const dialog = owner.page.getByRole('dialog', { name: /Share.*Next project/ });
    await dialog.getByRole('textbox', { name: 'Invite by name or email' }).fill('Search Collab');
    await expect(dialog.getByRole('button', { name: `Search Collaborator ${collaboratorEmail}` })).toBeVisible();
  } finally {
    await collaborator.ctx.close();
    await owner.ctx.close();
  }
});
