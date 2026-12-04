import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block' });

function builtChunk(prefix: string, marker: string) {
  const assets = resolve(process.env.WEB_DIST ?? 'apps/web/dist', 'assets');
  const matches = readdirSync(assets).filter(name => name.startsWith(prefix + '-') && name.endsWith('.js') &&
    readFileSync(resolve(assets, name), 'utf8').includes(marker));
  expect(matches, 'unique built ' + prefix + ' chunk containing ' + marker).toHaveLength(1);
  return '**/assets/' + matches[0];
}

async function openFromPalette(page: Page) {
  await page.keyboard.press('Control+p');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette.getByRole('combobox')).toBeFocused();
  await page.keyboard.type('Open Shooting Schedule');
  await expect(palette.getByRole('option').filter({ hasText: 'Open Shooting Schedule' })).toBeVisible();
  await page.keyboard.press('Enter');
}

const editor = (page: Page) => page.locator('.pm-script:visible');
async function seedScript(page: Page) {
  const project = await shotProject(page);
  await editor(page).locator('.el').filter({ hasText: 'private action' }).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' SCHEDULE GUARD');
  await expect(editor(page)).toContainText('SCHEDULE GUARD');
  const expected = await editor(page).innerText();
  return { ...project, expected };
}

async function watchScriptInput(page: Page) {
  await page.evaluate(() => {
    document.body.removeAttribute('data-qa-key-leak');
    for (const type of ['keydown', 'beforeinput', 'paste']) {
      document.addEventListener(type, event => {
        if (!(event.target instanceof Element) || !event.target.closest('.pm-script')) return;
        const previous = document.body.getAttribute('data-qa-key-leak') ?? '';
        document.body.setAttribute('data-qa-key-leak', previous + ' ' + event.type);
      }, { capture: true });
    }
  });
}

async function hammer(page: Page) {
  await page.keyboard.type('LEAK');
  await page.keyboard.insertText('PASTE');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+Alt+1');
}

async function intercept(page: Page, pattern: string) {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let hits = 0;
  await page.route(pattern, async route => {
    if (++hits === 1) {
      await held;
      await route.abort('failed');
    } else {
      await route.continue();
    }
  });
  return { release, hits: () => hits };
}

for (const kind of ['command', 'view', 'panel', 'share'] as const) {
  test('held ' + kind + ' chunk blocks script keys, contains failure and recovers on Retry', async ({ page }, info) => {
    const { expected, docId } = await seedScript(page);
    const board = page.locator('.schedule-view:visible');
    if (kind === 'view' || kind === 'share') {
      await page.getByRole('button', { name: 'Split right', exact: true }).click();
      await expect(editor(page)).toHaveCount(2);
      await page.locator('.active-leaf .pm-script').locator('.el').filter({ hasText: 'SCHEDULE GUARD' }).click();
    }
    if (kind === 'share') {
      await openFromPalette(page);
      await board.getByRole('button', { name: 'New schedule', exact: true }).click();
      const form = page.getByRole('dialog', { name: 'New schedule' });
      await form.getByLabel('Schedule name').fill('Share retry');
      await form.locator('input[name=script][value="' + docId + '"]').check();
      await form.getByRole('button', { name: 'Create schedule' }).click();
    }
    const pattern = {
      command: () => builtChunk('commands', 'as openSchedule'),
      view: () => builtChunk('View', 'No shoot days yet.'),
      panel: () => builtChunk('Panel', 'Schedule sidebar'),
      share: () => builtChunk('ModalEntry', 'Create view-only link'),
    }[kind]();
    const gate = await intercept(page, pattern);
    try {
      if (kind === 'panel') await page.getByRole('tab', { name: 'Schedule', exact: true }).click();
      else if (kind === 'share') await board.getByRole('button', { name: 'Manage share links' }).click();
      else await openFromPalette(page);
      await expect.poll(gate.hits, { timeout: 5000 }).toBe(1);
      const loading = kind === 'command' ? page.getByRole('dialog', { name: 'Command palette' }) :
        kind === 'view' ? page.locator('.active-leaf [data-view-loading]') :
          kind === 'panel' ? page.locator('.sidebar.left [data-panel-loading]') :
            page.getByRole('dialog', { name: 'Loading module' });
      await expect(loading).toBeVisible();
      await watchScriptInput(page);
      await hammer(page);
      expect.soft(await page.locator('body').getAttribute('data-qa-key-leak'), kind + ' loading').toBeNull();
      for (const script of await editor(page).all()) await expect.soft(script).toHaveText(expected, { useInnerText: true });
      await page.screenshot({ path: info.outputPath(kind + '-loading.png') });
      if (kind === 'panel') {
        for (let step = 0; step < 45; step++) {
          await page.keyboard.press('Tab');
          if (await page.locator('.pm-script:focus').count()) {
            await hammer(page);
            break;
          }
        }
        expect.soft(await page.locator('body').getAttribute('data-qa-key-leak'), 'panel loading after Tab').toBeNull();
        await expect.soft(editor(page)).toHaveText(expected, { useInnerText: true });
      }
    } finally {
      gate.release();
    }
    const retry = page.getByRole('button', { name: 'Retry', exact: true });
    await expect(retry).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Ribbon' })).toBeVisible();
    await page.screenshot({ path: info.outputPath(kind + '-retry.png') });
    await retry.click();
    if (kind === 'panel') {
      await expect(page.getByRole('region', { name: 'Schedule sidebar' })).toBeVisible();
    } else if (kind === 'share') {
      await expect(page.getByRole('button', { name: 'Create view-only link' })).toBeVisible();
      await hammer(page);
      expect.soft(await page.locator('body').getAttribute('data-qa-key-leak'), 'share dialog').toBeNull();
      await page.keyboard.press('Escape');
      await expect(board.getByRole('button', { name: 'Manage share links' })).toBeFocused();
    } else {
      await expect(board.getByRole('heading', { name: 'Shooting Schedule' })).toBeVisible();
    }
    if (await editor(page).count() === 0) await page.getByRole('tab', { name: 'Coverage', exact: true }).click();
    await expect.soft(editor(page).first()).toHaveText(expected, { useInnerText: true, timeout: 2000 });
    if (kind === 'panel') {
      await expect(page.getByText('Saved & synced')).toBeVisible();
      await page.reload();
      await expect(page.getByText('Saved & synced')).toBeVisible();
      await page.screenshot({ path: info.outputPath('panel-after-reload.png') });
      await expect(editor(page)).toHaveText(expected, { useInnerText: true });
    }
  });
}
