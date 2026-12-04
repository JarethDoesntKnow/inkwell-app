import { test, expect, type Page } from '@playwright/test';
import { asAdmin } from './helpers';

/** Hand-added elements and sheet notes leave with an exported file from the Export dialog and come back on import. */

async function fixture(page: Page) {
  await asAdmin(page);
  const { project } = await (await page.request.post('/api/projects', { data: { name: `Round trip ${Date.now()}` } })).json();
  const { document } = await (await page.request.post(`/api/projects/${project.id}/import`, { multipart: { file: { name: 'Trip.fountain', mimeType: 'text/plain', buffer: Buffer.from('INT. ROOM - DAY\n\nA lamp waits.\n\nEXT. YARD - NIGHT\n\nRain falls.\n') } } })).json();
  await page.goto(`/p/${project.id}/d/${document.id}`);
  await expect(page.locator('.pm-script:visible')).toBeVisible();
  return { pid: project.id as string, did: document.id as string };
}

const contents = async (d: import('@playwright/test').Download) => Buffer.concat(await (await d.createReadStream()).toArray());

for (const format of ['fdx', 'json'] as const) {
  test(`${format} from the Export dialog keeps the breakdown, and importing it restores the sheets`, async ({ page }) => {
    const { pid } = await fixture(page);
    await page.keyboard.press('Control+Alt+k');
    const sheet = page.getByRole('article', { name: 'Breakdown sheet for scene 1' });
    await sheet.getByLabel('Element to add to this scene').fill('Brass key');
    await sheet.getByRole('button', { name: 'Add', exact: true }).click();
    await sheet.getByLabel('Notes for this scene').fill('Key must be aged');
    await sheet.getByLabel('Notes for this scene').blur();
    await expect(sheet.getByRole('button', { name: /^Brass key/ })).toBeVisible();

    await page.getByRole('tab', { name: 'Trip', exact: true }).first().click();
    await page.getByRole('button', { name: 'Export / print', exact: true }).click();
    await page.getByRole('radio', { name: format === 'fdx' ? /Final Draft/ : /JSON/ }).click();
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('dialog').getByRole('button', { name: 'Export', exact: true }).click()]);
    const file = await contents(download);
    expect(file.toString()).toContain('Brass key');

    const { document } = await (await page.request.post(`/api/projects/${pid}/import`, { multipart: { file: { name: `Back.${format}`, mimeType: 'application/octet-stream', buffer: file } } })).json();
    const csv = await (await page.request.get(`/api/docs/${document.id}/breakdown/scenes.csv`)).text();
    expect(csv).toContain('Brass key');
    expect(csv).toContain('Key must be aged');
  });
}

test('a scene excerpt does not carry a breakdown sheet from an excluded scene', async ({ page }) => {
  await fixture(page);
  await page.keyboard.press('Control+Alt+k');
  const sheet = page.getByRole('article', { name: 'Breakdown sheet for scene 1' });
  await sheet.getByLabel('Element to add to this scene').fill('Attic inventory');
  await sheet.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(sheet.getByRole('button', { name: /^Attic inventory/ })).toBeVisible();

  await page.getByRole('tab', { name: 'Trip', exact: true }).first().click();
  await page.getByRole('button', { name: 'Export / print', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export', exact: true });
  await dialog.getByRole('radio', { name: /JSON/ }).click();
  await dialog.getByLabel('Export range').selectOption('scenes');
  await dialog.getByLabel('From scene').selectOption({ label: '2 · EXT. YARD - NIGHT' });
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dialog.getByRole('button', { name: 'Export', exact: true }).click(),
  ]);
  const data = (await contents(download)).toString();
  expect(data).toContain('EXT. YARD - NIGHT');
  expect(data).not.toMatch(/INT\. ROOM - DAY|Attic inventory/);
});
