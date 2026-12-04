import { expect, test, type Page } from '@playwright/test';
import { asAdmin, newUserContext } from './helpers';

const SCRIPT = 'INT. ATTIC - DAY\n\nMaya grabs an umbrella.\n\nMaya closes the umbrella.\n';
const editor = (page: Page) => page.locator('.pm-script:visible');
const menu = (page: Page) => page.getByRole('menu', { name: 'Breakdown tagging' });
const tagger = (page: Page) => page.getByRole('dialog', { name: 'Breakdown tagger' });

async function openScript(page: Page, text = SCRIPT) {
  await asAdmin(page);
  await page.request.patch('/api/me', { data: { prefs: { spellcheck: 'inkwell', extensions: { 'breakdown.mode': { version: 1, value: false } } } } });
  const { project } = await (await page.request.post('/api/projects', { data: { name: `Tag context menu ${Date.now()}` } })).json();
  const { document } = await (await page.request.post(`/api/projects/${project.id}/import`, {
    multipart: { file: { name: 'Pilot.fountain', mimeType: 'text/plain', buffer: Buffer.from(text) } },
  })).json();
  const url = `/p/${project.id}/d/${document.id}`;
  await page.goto(url);
  await expect(editor(page)).toContainText('Maya grabs an umbrella.');
  return { pid: project.id as string, docId: document.id as string, url };
}

// Use a DOM range as in the breakdown tests, then right-click real text coordinates.
async function selectWord(page: Page, word = 'umbrella', collapse = false) {
  return editor(page).evaluate((root, { word, collapse }) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const start = node.textContent!.indexOf(word);
      if (start < 0) continue;
      (root as HTMLElement).focus();
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + word.length);
      const rect = range.getBoundingClientRect();
      if (collapse) {
        range.setStart(node, start + 1);
        range.collapse(true);
      }
      const selection = getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    }
    throw new Error(`Word not found: ${word}`);
  }, { word, collapse });
}

async function rightClickWord(page: Page, collapse = false) {
  const { x, y } = await selectWord(page, 'umbrella', collapse);
  await page.mouse.click(x, y, { button: 'right' });
}

async function tagProp(page: Page) {
  await rightClickWord(page);
  await menu(page).getByRole('menuitem', { name: 'Props', exact: true }).click();
  await expect(editor(page).locator('.tag')).toHaveText('umbrella');
}

test('right-click tags Props and writes the breakdown with breakdown mode off', async ({ page }) => {
  const { docId } = await openScript(page);
  await expect(tagger(page)).toHaveCount(0);
  await tagProp(page);
  await expect(menu(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Tag every occurrence' })).toBeVisible();
  await expect.poll(async () => (await page.request.get(`/api/docs/${docId}/breakdown/scenes.csv`)).text()).toContain('Umbrella');
  expect(await page.evaluate(() => localStorage.getItem('inkwell:breakdown:lastCategory'))).toBe('props');
  await expect(tagger(page)).toHaveCount(0);
});

test('the menu supports keyboard navigation and opens the existing tagger for a custom name', async ({ page }) => {
  await openScript(page);
  await selectWord(page);
  await page.keyboard.press('Shift+F10');
  const items = menu(page).getByRole('menuitem');
  await expect(items.first()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(items.nth(1)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);
  await expect(editor(page)).toBeFocused();
  await rightClickWord(page);
  await menu(page).getByRole('menuitem', { name: 'Tag with a different name…' }).click();
  await expect(tagger(page).getByLabel('Element name')).toBeFocused();
});

test('right-click on a tag shows its category and name and can remove it', async ({ page }) => {
  await openScript(page);
  await tagProp(page);
  await rightClickWord(page, true);
  const prop = menu(page).getByRole('group', { name: 'Props: Umbrella' });
  await expect(prop.getByRole('menuitem', { name: 'Open element' })).toBeVisible();
  await prop.getByRole('menuitem', { name: 'Remove tag' }).click();
  await expect(menu(page)).toHaveCount(0);
  await expect(editor(page).locator('.tag')).toHaveCount(0);
});

test('Shift+right-click leaves the selection to the browser', async ({ page }) => {
  await openScript(page);
  const { x, y } = await selectWord(page);
  const canceled = page.evaluate(() => new Promise<boolean>((resolve) => {
    document.addEventListener('contextmenu', (e) => resolve(e.defaultPrevented), { once: true });
  }));
  await page.keyboard.down('Shift');
  await page.mouse.click(x, y, { button: 'right' });
  await page.keyboard.up('Shift');
  expect(await canceled).toBe(false);
  await expect(page.locator('.context-menu')).toHaveCount(0);
});

test('the menu copies the selected text and closes on outside clicks and scrolling', async ({ page, context }) => {
  await openScript(page);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await rightClickWord(page);
  await menu(page).getByRole('menuitem', { name: 'Copy' }).click();
  await expect(menu(page)).toHaveCount(0);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('umbrella');
  await rightClickWord(page);
  await page.getByRole('combobox', { name: 'Line type' }).click();
  await expect(menu(page)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await rightClickWord(page);
  await expect(menu(page)).toBeVisible();
  await page.getByRole('region', { name: 'Script pages' }).dispatchEvent('scroll');
  await expect(menu(page)).toHaveCount(0);
});

test('empty selections on misspelled words still get spelling suggestions', async ({ page }) => {
  await openScript(page, SCRIPT + '\nAn umbrrella sits on the floor.\n');
  const misspelled = editor(page).locator('.misspelled').filter({ hasText: 'umbrrella' });
  await expect(misspelled).toBeVisible();
  await misspelled.click();
  await misspelled.click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Add to dictionary' })).toBeVisible();
  await expect(menu(page)).toHaveCount(0);
});

test('view-only collaborators have no tag menu or toolbar Tag button', async ({ page, browser }) => {
  const { pid, url } = await openScript(page);
  await tagProp(page);
  const invite = await (await page.request.post(`/api/projects/${pid}/invites`, { data: { role: 'viewer' } })).json();
  const viewer = await newUserContext(browser, 'Read-only crew', `tag-viewer-${Date.now()}@example.com`);
  try {
    expect((await viewer.page.request.post(`/api/invites/${invite.token}/accept`)).ok()).toBe(true);
    await viewer.page.goto(url);
    await expect(editor(viewer.page).locator('.tag')).toHaveText('umbrella');
    await rightClickWord(viewer.page);
    await expect(menu(viewer.page)).toHaveCount(0);
    await rightClickWord(viewer.page, true);
    await expect(menu(viewer.page)).toHaveCount(0);
    await expect(viewer.page.getByRole('button', { name: 'Tag', exact: true })).toHaveCount(0);
  } finally {
    await viewer.ctx.close();
  }
});

test('the toolbar Tag button prompts for a selection and opens the tagger', async ({ page }) => {
  await openScript(page);
  const tag = page.getByRole('button', { name: 'Tag', exact: true });
  await tag.click();
  await expect(page.getByText('Select the words to tag first.')).toBeVisible();
  await selectWord(page);
  await tag.click();
  await expect(tagger(page).getByLabel('Element name')).toBeFocused();
});

test('the format button opens Document format and follows the selected template', async ({ page }) => {
  await openScript(page);
  await page.getByRole('button', { name: 'Script format: Feature Screenplay' }).click();
  const dialog = page.getByRole('dialog', { name: 'Document format' });
  await dialog.getByLabel(/^Template/).selectOption({ label: 'Stage Play' });
  await page.keyboard.press('Escape');
  const format = page.getByRole('button', { name: 'Script format: Stage Play' });
  await expect(format).toHaveText('Stage Play');
});

test('Tag and script format fit on a 390px phone', async ({ page, browser }, testInfo) => {
  const { url } = await openScript(page);
  const phone = await browser.newContext({ storageState: await page.context().storageState(), viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    const p = await phone.newPage();
    await p.goto(url);
    for (const name of ['Tag', 'Script format: Feature Screenplay']) {
      const button = p.getByRole('button', { name, exact: true });
      await expect(button).toBeInViewport({ ratio: 1 });
    }
    expect(await p.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await p.screenshot({ path: testInfo.outputPath('phone-tag-and-format.png') });
  } finally {
    await phone.close();
  }
});
