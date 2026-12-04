import { expect, test, type Page } from '@playwright/test';
import { createDecoder, readVarString, readVarUint } from 'lib0/decoding';
import { shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const draft = (page: Page) => page.getByRole('region', { name: /^Call sheet draft/ }).last();
async function command(page: Page, name: string) {
  await page.getByRole('button', { name: 'Command palette (Ctrl/Cmd+P)', exact: true }).click();
  const palette = dialog(page, 'Command palette');
  await palette.getByRole('combobox').fill(name);
  await palette.getByRole('option').filter({ hasText: name }).first().click();
  await expect(palette).toHaveCount(0);
}
test('browser backup restore defers draft freshness until the scheduled script reloads', async ({ page }, info) => {
  let scriptName = '';
  let holdScript = false;
  const pending: (() => void)[] = [];
  await page.routeWebSocket('**/collab', socket => {
    const server = socket.connectToServer();
    socket.onMessage(message => {
      if (holdScript && typeof message !== 'string' && message.length > 1) {
        const decoder = createDecoder(message);
        const [name] = readVarString(decoder).split('\0');
        // Delay the replacement script's request for sync data. Leave project sync and authentication live.
        if (name === scriptName && readVarUint(decoder) === 0 && readVarUint(decoder) === 0) {
          pending.push(() => server.send(message));
          return;
        }
      }
      server.send(message);
    });
  });
  const { docId } = await shotProject(page, 'INT. QA STAGE - DAY\n\nA camera follows the private action.\n\nMAYA\nReady.');
  const schedule = page.locator('.schedule-view:visible').last();
  const button = (name: string) => schedule.getByRole('button', { name, exact: true });
  await command(page, 'Open Shooting Schedule');
  await button('New schedule').click();
  const form = dialog(page, 'New schedule');
  await form.getByLabel('Schedule name').fill('QA production');
  await form.getByRole('checkbox', { name: 'Coverage', exact: true }).last().check();
  await form.getByRole('button', { name: 'Create schedule' }).click();
  await button('Add shoot day').click();
  const day = dialog(page, 'Add shoot day');
  await day.getByLabel('Day label').fill('Stage');
  await day.getByLabel('Shoot date').fill('2026-11-01');
  await day.getByLabel('General call').fill('00:00');
  await day.getByLabel('IANA timezone').fill('America/Toronto');
  await day.getByRole('button', { name: 'Save', exact: true }).click();
  if (await button('Unscheduled').isVisible()) await button('Unscheduled').click();
  await schedule.locator('.schedule-list > li').filter({ hasText: 'QA STAGE' }).getByRole('button', { name: /Schedule scene/ }).click();
  const assign = dialog(page, 'Schedule scene');
  await assign.getByLabel('Destination').selectOption({ label: 'Stage · 2026-11-01' });
  await assign.getByRole('button', { name: 'Save', exact: true }).click();
  await button('Stage').click();
  await button('Create call sheet').click();
  await expect(draft(page)).toContainText('Day source current');

  scriptName = 'doc:' + docId;
  await page.getByRole('tab', { name: 'Coverage', exact: true }).last().click();
  await expect(page.locator('.pm-script[contenteditable="true"]:visible')).toContainText('private action');
  await expect(page.getByText('Saved & synced')).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('beforeunload')));
  let backupLabel: string | undefined;
  await expect.poll(async () => {
    backupLabel = await page.evaluate(id => new Promise<string | undefined>((resolve, reject) => {
      const request = indexedDB.open('inkwell-local-backups', 1);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const store = request.result.transaction('backups').objectStore('backups').getAll();
        store.onsuccess = () => {
          const snapshot = store.result.find(item => item.docId === id && !item.incomplete &&
            JSON.stringify(item.script).includes('QA production'));
          resolve(snapshot && `${new Date(snapshot.savedAt).toLocaleString()} · ${snapshot.words} words`);
          request.result.close();
        };
        store.onerror = () => reject(store.error);
      };
    }), docId);
    return backupLabel;
  }).toBeTruthy();
  await command(page, 'Open local backups');
  await page.locator('.timeline-item').filter({ hasText: backupLabel! }).getByRole('button', { name: /^Coverage/ }).first().click();
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  holdScript = true;
  await page.getByRole('dialog').getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(page.getByText('Restored from local backup.')).toBeVisible({ timeout: 15_000 });

  await command(page, 'Open Call Sheets');
  await page.locator('.cs-shell:visible').last().getByRole('button', { name: 'Stage', exact: true }).click();
  await expect(draft(page)).toBeVisible();
  await page.screenshot({ path: info.outputPath('qa5r3a-source-reloading.png') });
  await expect.poll(() => pending.length).toBeGreaterThan(0);
  const beforeSync = await draft(page).locator('.cs-header').innerText();

  holdScript = false;
  pending.forEach(deliver => deliver());
  await expect(draft(page)).toContainText('Day source current');
  await page.screenshot({ path: info.outputPath('qa5r3a-source-reloaded.png') });
  expect(beforeSync).not.toContain('Stale day source');
});
