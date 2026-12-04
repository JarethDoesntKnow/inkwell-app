import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { chromium, expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import sharp from 'sharp';
import { shotProject } from './fixtures/shots';

const workspace = (page: Page) => page.locator('.mb-workspace:visible').last();
const button = (page: Page, name: string) => workspace(page).getByRole('button', { name, exact: true });
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
async function png(name: string, background: string, width = 80, height = 60) {
  return {
    name: name + '.png',
    mimeType: 'image/png',
    buffer: await sharp({ create: { width, height, channels: 3, background } }).png().toBuffer(),
  };
}

async function command(page: Page, name: string) {
  await page.getByRole('button', { name: 'Command palette (Ctrl/Cmd+P)', exact: true }).click();
  const palette = dialog(page, 'Command palette');
  await palette.getByRole('combobox').fill(name);
  await palette.getByRole('option').filter({ hasText: name }).first().click();
  await expect(palette).toHaveCount(0);
}

async function createBoard(page: Page, name: string) {
  await command(page, 'New mood board');
  const form = dialog(page, 'New mood board');
  await form.getByLabel('Board name').fill(name);
  await form.getByRole('button', { name: 'Create mood board' }).click();
  await expect(workspace(page).getByRole('heading', { name, exact: true })).toBeVisible();
}


async function screenshot(page: Page, info: TestInfo, label: string) {
  const path = info.outputPath(label + '.png');
  if (page.viewportSize()) return page.screenshot({ path });
  const cdp = await page.context().newCDPSession(page);
  try {
    const shot = await cdp.send('Page.captureScreenshot');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, Buffer.from(shot.data, 'base64'));
  } finally {
    await cdp.detach();
  }
}

async function checkMenu(
  page: Page, info: TestInfo, label: string, opener: Locator, target = opener,
  prepare?: () => Promise<unknown>,
) {
  const menu = page.getByRole('menu');
  const items = menu.locator('[role=menuitem], button');
  const first = items.first();
  const checkBounds = async (position: string) => {
    await expect(menu).toBeVisible({ timeout: 4000 });
    const bounds = await menu.evaluate(el => {
      const { x, y, right, bottom } = el.getBoundingClientRect();
      const { offsetLeft, offsetTop, width, height } = visualViewport!;
      return {
        left: x - offsetLeft,
        top: y - offsetTop,
        right: offsetLeft + width - right,
        bottom: offsetTop + height - bottom,
      };
    });
    for (const [edge, margin] of Object.entries(bounds)) {
      expect.soft(margin, label + ' ' + position + ' ' + edge).toBeGreaterThanOrEqual(-1);
    }
    await expect.soft(first, label + ' ' + position + ' initial focus').toBeFocused({ timeout: 600 });
  };
  const restore = async (position: string) => {
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect.soft(opener, label + ' ' + position + ' Escape focus').toBeFocused({ timeout: 600 });
  };

  await opener.focus();
  await prepare?.();
  await page.keyboard.press('Shift+F10');
  await checkBounds('keyboard');
  await page.keyboard.press('ArrowUp');
  await expect.soft(items.last(), label + ' ArrowUp wrap focus').toBeFocused({ timeout: 700 });
  await restore('keyboard');

  await prepare?.();
  if (label.startsWith('graph-')) {
    const closeDetails = page.getByRole('button', { name: 'Close node details' });
    if (await closeDetails.isVisible()) await closeDetails.click();
    await page.getByRole('button', { name: 'Fit graph', exact: true }).click();
  }
  if (label.startsWith('breakdown-')) {
    const point = await page.evaluate(() => {
      const rect = getSelection()!.getRangeAt(0).getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    });
    await page.mouse.click(point.x, point.y, { button: 'right' });
  } else await target.click({ button: 'right' });
  await checkBounds('right click');
  await restore('right click');

  // Send the same contextmenu event with corner coordinates so every edge is
  // exercised even when the actual opener cannot be scrolled to that edge.
  const corners = await page.evaluate(() => ({
    'top-left': [1, 1],
    'top-right': [innerWidth - 1, 1],
    'bottom-left': [1, innerHeight - 1],
    'bottom-right': [innerWidth - 1, innerHeight - 1],
  }));
  for (const [corner, [clientX, clientY]] of Object.entries(corners)) {
    await prepare?.();
    const event = { button: 2, clientX, clientY, bubbles: true, cancelable: true };
    if (label.startsWith('breakdown-')) {
      // The Breakdown handler validates a pointer against the selected range.
      // Translate that range's hit rectangle for this synthetic corner probe.
      await target.evaluate((el, event) => {
        const original = Range.prototype.getClientRects;
        const { clientX: x, clientY: y } = event;
        Range.prototype.getClientRects = () => [new DOMRect(x - 1, y - 1, 2, 2)] as unknown as DOMRectList;
        try {
          el.dispatchEvent(new MouseEvent('contextmenu', event));
        } finally {
          Range.prototype.getClientRects = original;
        }
      }, event);
    } else await target.evaluate((el, init) => el.dispatchEvent(new MouseEvent('contextmenu', init)), event);
    await checkBounds(corner);
    if (corner === 'bottom-right') await screenshot(page, info, label);
    await restore(corner);
  }
}

const modules = ['mood-boards', 'contacts', 'files', 'graph', 'spelling', 'breakdown'] as const;

async function exercise(page: Page, info: TestInfo, surface: typeof modules[number], mode: string, zoom?: () => Promise<void>) {
  const { projectId, docId } = await shotProject(page, 'INT. OFFICE - DAY\n\nAn umbrrella covers the private action. A camera waits.\n');
  if (surface === 'spelling' || surface === 'breakdown') {
    await page.request.patch('/api/me', { data: { prefs: { spellcheck: 'inkwell' } } });
    await page.reload();
  }
  if (mode !== 'phone') await page.getByRole('button', { name: 'Split right', exact: true }).click();
  let opener: Locator;
  let target: Locator | undefined;
  let prepare: (() => Promise<unknown>) | undefined;
  switch (surface) {
    case 'mood-boards':
      await createBoard(page, 'Menu probe');
      await workspace(page).getByLabel('Choose board images').setInputFiles(await png('Doorway', 'blue'));
      for (const title of ['Exterior', 'Interior', 'Street', 'Window', 'Roof', 'Lobby']) {
        await button(page, 'Add section').click();
        await dialog(page, 'Add section').getByLabel('Section title').fill(title);
        await dialog(page, 'Add section').getByRole('button', { name: 'Add section' }).click();
      }
      opener = button(page, 'Details for Doorway');
      break;
    case 'contacts': {
      await command(page, 'Open Contacts');
      await page.getByRole('button', { name: 'New person', exact: true }).click();
      const form = dialog(page, 'New person');
      await form.getByLabel('Display name').fill('Camera operator');
      await form.getByRole('button', { name: 'Create person', exact: true }).click();
      const back = page.getByRole('button', { name: /Back to (people|list|contacts|directory)/i });
      if (await back.isVisible()) await back.click();
      opener = page.getByRole('button', { name: 'Camera operator', exact: true });
      break;
    }
    case 'files':
      opener = page.getByRole('treeitem').filter({ hasText: 'Coverage' }).last();
      break;
    case 'graph':
      await command(page, 'Open graph view');
      opener = page.locator('svg g[data-node-id^="scene:"][aria-label*="OFFICE"]');
      target = opener.locator('circle').first();
      break;
    default:
      opener = page.locator('.pm-script:visible').last();
      target = surface === 'spelling'
        ? opener.locator('.misspelled').filter({ hasText: 'umbrrella' })
        : opener.locator('.el').filter({ hasText: 'A camera waits.' });
      prepare = async () => {
        await target!.scrollIntoViewIfNeeded();
        await opener.evaluate((root, isSpelling) => {
          const word = isSpelling ? 'umbrrella' : 'camera';
          const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const index = node.textContent!.indexOf(word);
            if (index < 0) continue;
            (root as HTMLElement).focus({ preventScroll: true });
            const range = document.createRange();
            range.setStart(node, index + (isSpelling ? 2 : 0));
            range.setEnd(node, index + (isSpelling ? 2 : word.length));
            getSelection()!.removeAllRanges();
            getSelection()!.addRange(range);
            return;
          }
          throw new Error('Missing ' + word);
        }, surface === 'spelling');
      };
      break;
  }
  if (mode === 'phone') await page.setViewportSize({ width: 390, height: 844 });
  await zoom?.();

  if (surface === 'files' && !await opener.isVisible()) {
    await page.getByRole('button', { name: 'Toggle left sidebar', exact: true }).click();
  }
  if (surface === 'files' && !await opener.isVisible()) await page.getByRole('tab', { name: 'Files', exact: true }).click();
  if (surface === 'contacts' && !await opener.isVisible()) {
    await page.getByRole('button', { name: /Back to (people|list|contacts|directory)/i }).click();
  }
  await expect(opener, surface + ' in ' + mode + ' at ' + projectId + '/' + docId).toBeVisible({ timeout: 5000 });
  await checkMenu(page, info, surface + '-' + mode, opener, target, prepare);
}

for (const surface of modules) {
  for (const mode of ['phone', 'split', 'zoom']) {
    test(surface + ' context menu at every edge in ' + mode, async ({ page }, info) => {
      if (mode !== 'zoom') return exercise(page, info, surface, mode);
      const profile = mkdtempSync(join(info.project.outputDir, 'zoom-menu-'));
      try {
        const context = await chromium.launchPersistentContext(profile, {
          channel: 'chromium', viewport: null, args: ['--window-size=1400,900'],
          baseURL: info.project.use.baseURL, serviceWorkers: 'block',
        });
        try {
          const zoomed = context.pages()[0];
          await exercise(zoomed, info, surface, mode, async () => {
            const dpr = await zoomed.evaluate(() => devicePixelRatio);
            const settings = await context.newPage();
            await settings.goto('chrome://settings/appearance');
            await settings.getByRole('combobox', { name: 'Page zoom', exact: true }).selectOption({ label: '200%' });
            await settings.close();
            await zoomed.bringToFront();
            await expect.poll(() => zoomed.evaluate(() => devicePixelRatio)).toBe(dpr * 2);
          });
        } finally {
          await context.close();
        }
      } finally {
        rmSync(profile, { recursive: true, force: true });
      }
    });
  }
}
