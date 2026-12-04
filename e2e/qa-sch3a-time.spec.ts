import { execFileSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import { shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block', timezoneId: 'Pacific/Honolulu' });

async function command(page: Page, name: string) {
  await page.keyboard.press('Control+p');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByRole('combobox').fill(name);
  await expect(palette.getByRole('option').filter({ hasText: name }).first()).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(palette).toHaveCount(0);
}

test('SC19: Toronto and Lord Howe call facts agree in board, PDF, both CSVs, share and graph', async ({ page, browser }, info) => {
  const { projectId } = await shotProject(page);
  await command(page, 'Open Shooting Schedule');
  const view = page.locator('.schedule-view:visible');
  await view.getByRole('button', { name: 'New schedule', exact: true }).click();
  const create = page.getByRole('dialog', { name: 'New schedule', exact: true });
  await create.getByLabel('Schedule name').fill('Overnight calls');
  await create.getByRole('checkbox', { name: 'Coverage', exact: true }).last().check();
  await create.getByRole('button', { name: 'Create schedule' }).click();

  const days = [
    { title: 'Toronto unit', date: '2026-10-31', unit: 'First', zone: 'America/Toronto', time: '01:30', offset: '1', fold: 'later' },
    { title: 'Island unit', date: '2026-04-05', unit: 'Second', zone: 'Australia/Lord_Howe', time: '01:45', offset: '0', fold: 'earlier' },
  ];
  const calls: string[] = [];
  for (const day of days) {
    await view.getByRole('button', { name: 'Add shoot day', exact: true }).click();
    const form = page.getByRole('dialog', { name: 'Add shoot day', exact: true });
    await form.getByLabel('Day label').fill(day.title);
    await form.getByLabel('Shoot date').fill(day.date);
    await form.getByLabel('Unit', { exact: true }).fill(day.unit);
    await form.getByLabel('IANA timezone').fill(day.zone);
    await form.getByLabel('General call').fill(day.time);
    await form.getByLabel('Call day offset').fill(day.offset);
    await form.getByLabel('Repeated local time').selectOption(day.fold);
    await form.getByRole('button', { name: 'Save', exact: true }).click();
    const card = view.locator('.schedule-day').filter({ has: page.getByRole('heading', { name: day.title, exact: true }) });
    await expect(card).toContainText([day.date, day.unit, day.zone].join(' · '));
    const call = ['General call', day.time, day.offset === '1' ? 'day +1' : '', day.fold + ' occurrence'].filter(Boolean).join(' · ');
    calls.push(call);
    await expect(card).toContainText(call);
    await expect(card).toContainText('0 scene strips · 0/8 · 0 min · 0 cast');
  }
  await page.screenshot({ path: info.outputPath('01-board.png') });
  const id = await view.getByLabel('Schedule', { exact: true }).inputValue();
  const prefix = `/api/projects/${projectId}/schedule/${id}/`;
  await expect.poll(async () => ((await (await page.request.get(prefix + 'preview')).json()).days ?? []).length).toBe(days.length);
  for (const format of ['csv', 'summary.csv', 'pdf']) {
    const response = await page.request.get(prefix + format);
    await expect(response).toBeOK();
    const content = format === 'pdf'
      ? execFileSync('pdftotext', ['-raw', '-', '-'], { input: await response.body(), encoding: 'utf8' }).replace(/\s+/g, ' ')
      : await response.text();
    for (const [index, day] of days.entries()) {
      expect(content).toContain(day.date);
      expect(content).toContain(day.zone);
      expect(content).toContain(calls[index]);
      expect(content).toContain('0 scene strips · 0/8 · 0 min · 0 cast');
    }
  }

  await view.getByRole('button', { name: 'Manage share links', exact: true }).click();
  await page.getByRole('button', { name: 'Create view-only link' }).click();
  const url = await page.getByRole('link', { name: 'Open link', exact: true }).getAttribute('href');
  const guest = await browser.newContext({ timezoneId: 'Asia/Tokyo' });
  try {
    const shared = await guest.newPage();
    await shared.goto(new URL(url!, page.url()).href);
    for (const [index, day] of days.entries()) {
      const card = shared.locator('.schedule-shared section').filter({ has: shared.getByRole('heading', { name: day.title, exact: true }) });
      await expect(card).toContainText([day.date, day.unit, day.zone].join(' · '));
      await expect(card).toContainText(calls[index]);
    }
    await shared.screenshot({ path: info.outputPath('02-guest-share.png') });
  } finally {
    await guest.close();
  }
  await page.keyboard.press('Escape');
  await command(page, 'Open graph view');
  for (const [index, day] of days.entries()) {
    const node = page.getByRole('button', { name: 'shoot-day ' + day.title, exact: true });
    await node.press('Space');
    const details = page.getByLabel('Node details', { exact: true });
    await expect(details).toContainText(day.date);
    await page.screenshot({ path: info.outputPath(`03-graph-${index}.png`) });
    await expect.soft(details).toContainText(day.zone, { timeout: 1000 });
    await expect.soft(details).toContainText(calls[index], { timeout: 1000 });
    await expect.soft(details).toContainText('0 scene strips · 0/8 · 0 min · 0 cast', { timeout: 1000 });
  }
});
