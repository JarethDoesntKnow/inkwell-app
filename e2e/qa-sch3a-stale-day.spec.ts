import { expect, test, type Page } from '@playwright/test';
import { shotProject } from './fixtures/shots';
import { newUserContext } from './helpers';

test.use({ serviceWorkers: 'block' });
const view = (page: Page) => page.locator('.schedule-view:visible');

async function openSchedule(page: Page) {
  await page.keyboard.press('Control+p');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByRole('combobox').fill('Open Shooting Schedule');
  await expect(palette.getByRole('option').filter({ hasText: 'Open Shooting Schedule' }).first()).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(view(page)).toBeVisible();
}

test('SC13 SC17: a stale date form keeps another editor’s call and both see the merged fold warning', async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await openSchedule(page);
  await view(page).getByRole('button', { name: 'New schedule', exact: true }).click();
  const schedule = page.getByRole('dialog', { name: 'New schedule', exact: true });
  await schedule.getByLabel('Schedule name').fill('November night shoot');
  await schedule.getByRole('checkbox', { name: 'Coverage', exact: true }).last().check();
  await schedule.getByRole('button', { name: 'Create schedule' }).click();
  await view(page).getByRole('button', { name: 'Add shoot day', exact: true }).click();
  const add = page.getByRole('dialog', { name: 'Add shoot day', exact: true });
  await add.getByLabel('Day label').fill('Night stage');
  await add.getByLabel('Shoot date').fill('2026-11-02');
  await add.getByLabel('IANA timezone').fill('America/Toronto');
  await add.getByRole('button', { name: 'Save', exact: true }).click();

  const email = `qa-sch3a-${crypto.randomUUID()}@example.com`;
  const { ctx, page: peer } = await newUserContext(browser, 'Call editor', email);
  try {
    await expect(await page.request.post(`/api/projects/${projectId}/members`, { data: { email, role: 'editor' } })).toBeOK();
    await peer.goto(`/p/${projectId}/d/${docId}`);
    // builder: Navigation can finish before the workspace registers its keyboard shortcuts.
    await expect(peer.locator('.pm-script[contenteditable="true"]:not([inert]):visible')).toBeVisible();
    await openSchedule(peer);
    const edit = async (client: Page) => {
      await view(client).getByRole('button', { name: 'Edit day', exact: true }).click();
      return client.getByRole('dialog', { name: 'Edit shoot day', exact: true });
    };
    const dateForm = await edit(page);
    const callForm = await edit(peer);
    await callForm.getByLabel('General call').fill('01:30');
    await callForm.getByRole('button', { name: 'Save', exact: true }).click();

    const id = await view(peer).getByLabel('Schedule', { exact: true }).inputValue();
    const prefix = `/api/projects/${projectId}/schedule/${id}/`;
    const preview = async () => (await (await peer.request.get(prefix + 'preview')).json()).days?.[0];
    await expect.poll(async () => (await preview())?.call).toBe('General call · 01:30');
    await expect(view(page)).toContainText('General call · 01:30');
    await expect(dateForm.getByLabel('General call')).toHaveValue('');
    await dateForm.getByLabel('Shoot date').fill('2026-11-01');
    await dateForm.getByRole('button', { name: 'Save', exact: true }).click();

    const warning = 'Choose the earlier or later occurrence of this local time.';
    for (const client of [page, peer]) await expect(view(client)).toContainText(warning);
    await expect.poll(preview).toMatchObject({ date: '2026-11-01', warnings: [warning], call: '' });
    const csv = await page.request.get(prefix + 'summary.csv');
    await expect(csv).toBeOK();
    expect(await csv.text()).toContain(warning);
    const resolved = await edit(peer);
    await expect(resolved.getByLabel('General call')).toHaveValue('01:30');
    await resolved.getByLabel('Repeated local time').selectOption('later');
    await resolved.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(view(page)).toContainText('General call · 01:30 · later occurrence');
  } finally {
    await ctx.close();
  }
});
