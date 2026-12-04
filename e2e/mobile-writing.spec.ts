import { expect, test, type Page } from '@playwright/test';
import { asAdmin } from './helpers';

const INDEX_CARD_SCRIPT = [
  "INT. JANE'S APARTMENT - MORNING",
  '',
  '= [PROLOGUE & PREP] Jane wakes up and packs her gear.',
  '',
  "INT. K'S BACKROOM - DAY",
  '',
  '= [THE STASH] Jane meets K in the dim storage room.',
  '',
].join('\n');

const editor = (page: Page) => page.locator('.pm-script:visible');

async function openScript(page: Page, text = INDEX_CARD_SCRIPT) {
  await asAdmin(page);
  await page.request.patch('/api/me', { data: { prefs: { showNotes: true, pageView: true } } });
  const { project } = await (await page.request.post('/api/projects', { data: { name: `Mobile writing ${Date.now()}` } })).json();
  const { document } = await (await page.request.post(`/api/projects/${project.id}/import`, {
    multipart: { file: { name: 'Mobile.fountain', mimeType: 'text/plain', buffer: Buffer.from(text) } },
  })).json();
  const url = `/p/${project.id}/d/${document.id}`;
  await page.goto(url);
  await expect(editor(page)).toContainText('[PROLOGUE & PREP]');
  return url;
}

test('Enter at start of an index-card synopsis switches to action and repeated Enters cycle state', async ({ page }) => {
  await openScript(page);
  const synopsis = editor(page).locator('.el-synopsis').first();
  const select = page.getByRole('combobox', { name: 'Line type' });

  await synopsis.click();
  await page.keyboard.press('Home');
  await expect(select).toHaveValue('synopsis');

  // First Enter: opens a blank action line instead of adding another "=" synopsis line.
  await page.keyboard.press('Enter');
  await expect(select).toHaveValue('action');
  await expect(editor(page).locator('.el-synopsis')).toHaveCount(2);

  // Repeated Enter presses cycle: action -> scene -> character -> action.
  await page.keyboard.press('Enter');
  await expect(select).toHaveValue('scene');
  await page.keyboard.press('Enter');
  await expect(select).toHaveValue('character');
  await page.keyboard.press('Enter');
  await expect(select).toHaveValue('action');

  // Writer can immediately type action without touching the synopsis.
  await page.keyboard.type('Sunlight slices through the blinds.');
  await expect(editor(page).locator('.el-action').first()).toHaveText('Sunlight slices through the blinds.');
  await expect(editor(page).locator('.el-synopsis').first()).toHaveText('[PROLOGUE & PREP] Jane wakes up and packs her gear.');
});

test('mobile virtual keyboard Return (beforeinput insertParagraph / keyCode 229) cycles element states without double-firing', async ({ page, browser }) => {
  const url = await openScript(page);
  const phone = await browser.newContext({
    storageState: await page.context().storageState(),
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  });
  try {
    const p = await phone.newPage();
    await p.goto(url);
    await expect(editor(p)).toContainText('[PROLOGUE & PREP]');

    const select = p.getByRole('combobox', { name: 'Line type' });
    const synopsis = editor(p).locator('.el-synopsis').first();
    await synopsis.tap({ position: { x: 4, y: 4 } });
    // Place caret at end of synopsis line
    await p.evaluate(() => {
      const syn = document.querySelector('.pm-script .el-synopsis');
      if (!syn) throw new Error('synopsis missing');
      const range = document.createRange();
      range.selectNodeContents(syn);
      range.collapse(false);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    });
    await expect(select).toHaveValue('synopsis');

    const fireMobileReturn = async (mode: 'android-229' | 'ios-beforeinput' | 'line-break') => {
      return p.evaluate((m) => {
        const pm = document.querySelector('.pm-script') as HTMLElement;
        if (m === 'android-229') {
          pm.dispatchEvent(new KeyboardEvent('keydown', { key: 'Unidentified', keyCode: 229, which: 229, bubbles: true, cancelable: true }));
        }
        const bi = new InputEvent('beforeinput', {
          inputType: m === 'line-break' ? 'insertLineBreak' : 'insertParagraph',
          bubbles: true,
          cancelable: true,
        });
        pm.dispatchEvent(bi);
        return bi.defaultPrevented;
      }, mode);
    };

    const initialLines = await editor(p).locator('p.el').count();

    // 1. Android Gboard Return (keyCode 229 + beforeinput insertParagraph) on non-empty synopsis -> new empty action line
    expect(await fireMobileReturn('android-229')).toBe(true);
    await expect(select).toHaveValue('action');
    await expect(editor(p).locator('p.el')).toHaveCount(initialLines + 1);

    // 2. Second mobile Return on empty action line -> cycles to scene (does NOT add another blank line)
    expect(await fireMobileReturn('android-229')).toBe(true);
    await expect(select).toHaveValue('scene');
    await expect(editor(p).locator('p.el')).toHaveCount(initialLines + 1);

    // 3. Third mobile Return (iOS beforeinput) -> cycles to character
    expect(await fireMobileReturn('ios-beforeinput')).toBe(true);
    await expect(select).toHaveValue('character');
    await expect(editor(p).locator('p.el')).toHaveCount(initialLines + 1);

    // 4. Fourth mobile Return (insertLineBreak from third-party keyboard) -> cycles back to action
    expect(await fireMobileReturn('line-break')).toBe(true);
    await expect(select).toHaveValue('action');
    await expect(editor(p).locator('p.el')).toHaveCount(initialLines + 1);

    // Wait >250ms to verify no iOS 200ms fallback timer double-fires
    await p.waitForTimeout(260);
    await expect(select).toHaveValue('action');
    await expect(editor(p).locator('p.el')).toHaveCount(initialLines + 1);
  } finally {
    await phone.close();
  }
});

test('phone toolbar stays on a single row and keyboard-open mode maximizes writing space with quick element pills', async ({ page, browser }, testInfo) => {
  const url = await openScript(page);
  const phone = await browser.newContext({
    storageState: await page.context().storageState(),
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    const p = await phone.newPage();
    // Install a controllable mock visualViewport so we can simulate iOS/Android virtual keyboard resize.
    await p.addInitScript(() => {
      const target = new EventTarget();
      let height = 844;
      let offsetTop = 0;
      const vv = {
        get width() { return window.innerWidth; },
        get height() { return height; },
        get offsetLeft() { return 0; },
        get offsetTop() { return offsetTop; },
        get pageLeft() { return 0; },
        get pageTop() { return offsetTop; },
        get scale() { return 1; },
        addEventListener: target.addEventListener.bind(target),
        removeEventListener: target.removeEventListener.bind(target),
        dispatchEvent: target.dispatchEvent.bind(target),
      };
      Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => vv });
      (window as unknown as { __setMockKeyboard?: (open: boolean, h?: number) => void }).__setMockKeyboard = (open: boolean, h = 420) => {
        height = open ? h : window.innerHeight;
        offsetTop = 0;
        target.dispatchEvent(new Event('resize'));
      };
    });

    await p.goto(url);
    await expect(editor(p)).toContainText('[PROLOGUE & PREP]');

    // Keyboard closed: toolbar fits on ONE row at 390px with zero horizontal overflow.
    const toolbar = p.locator('.editor-toolbar');
    const closedToolbarBox = await toolbar.boundingBox();
    expect(closedToolbarBox!.height).toBeLessThanOrEqual(58);
    expect(await p.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await p.screenshot({ path: testInfo.outputPath('mobile-keyboard-closed.png') });

    // Focus script and simulate virtual keyboard opening (420px visual viewport).
    await editor(p).locator('.el-synopsis').first().tap({ position: { x: 4, y: 4 } });
    await p.evaluate(() => (window as unknown as { __setMockKeyboard: (open: boolean, h?: number) => void }).__setMockKeyboard(true, 420));

    await expect(p.locator('html')).toHaveClass(/\bkb-open\b/);
    await expect(p.locator('.tabbar')).toBeHidden();
    await expect(p.locator('.ribbon')).toBeHidden();

    // App fits strictly inside the 420px visual viewport and toolbar docks at the bottom above the keyboard.
    const appBox = await p.locator('.app').boundingBox();
    const kbToolbarBox = await toolbar.boundingBox();
    const scrollBox = await p.locator('.editor-scroll').boundingBox();
    expect(appBox!.height).toBeLessThanOrEqual(422);
    expect(kbToolbarBox!.y).toBeGreaterThanOrEqual(scrollBox!.y + scrollBox!.height - 2);
    expect(kbToolbarBox!.y + kbToolbarBox!.height).toBeLessThanOrEqual(422);
    expect(scrollBox!.height).toBeGreaterThanOrEqual(350);

    // One-tap element pills work right above the keyboard without closing keyboard mode.
    const actionBtn = p.getByRole('group', { name: 'Quick line type' }).getByRole('button', { name: 'Action', exact: true });
    const charBtn = p.getByRole('group', { name: 'Quick line type' }).getByRole('button', { name: 'Char', exact: true });
    await expect(actionBtn).toBeVisible();
    await p.keyboard.press('Home');
    await p.keyboard.press('Enter');
    await expect(actionBtn).toHaveAttribute('aria-pressed', 'true');
    await charBtn.click();
    await expect(charBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(p.locator('html')).toHaveClass(/\bkb-open\b/);

    await p.screenshot({ path: testInfo.outputPath('mobile-keyboard-open.png') });

    // Tapping Done blurs the editor and restores normal layout.
    await p.getByRole('button', { name: 'Hide keyboard' }).click();
    await p.evaluate(() => (window as unknown as { __setMockKeyboard: (open: boolean) => void }).__setMockKeyboard(false));
    await expect(p.locator('html')).not.toHaveClass(/\bkb-open\b/);
    await expect(p.locator('.tabbar')).toBeVisible();
    await expect(p.locator('.ribbon')).toBeVisible();
  } finally {
    await phone.close();
  }
});
