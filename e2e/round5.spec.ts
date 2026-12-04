import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { asAdmin } from './helpers';

async function cmd(page: Page, name: string) {
  await page.keyboard.press('Control+p');
  await page.waitForTimeout(150);
  await page.keyboard.type(name);
  await page.waitForTimeout(250);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(600);
}

async function importDoc(page: Page, name: string, text: string) {
  const r = await (await page.request.post('/api/projects', { data: { name } })).json();
  const pid = r.project.id;
  const imp = await (await page.request.post(`/api/projects/${pid}/import`, { multipart: { file: { name: 'x.fountain', mimeType: 'text/plain', buffer: Buffer.from(text) } } })).json();
  await page.goto(`/p/${pid}/d/${imp.document.id}`);
  await page.locator('.pm-script:visible .el').first().waitFor();
  await page.waitForTimeout(1200);
  return { pid, docId: imp.document.id as string };
}

const script = async (page: Page, docId: string) => (await (await page.request.get(`/api/docs/${docId}/script`)).json()).script;

test('Enter right after a click acts where the caret is (revision + omit + lock scene numbers)', async ({ page }) => {
  await asAdmin(page);
  const { docId } = await importDoc(page, 'Enter jump', readFileSync(join(process.cwd(), 'e2e', 'fixtures', 'enter-jump.fountain'), 'utf8'));
  const action = page.locator('.pm-script .el[data-type=action]').first();
  await action.click();
  await page.waitForTimeout(150);
  await cmd(page, 'Start next revision color');
  await action.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' She hums.', { delay: 5 });
  await page.waitForTimeout(500);
  await page.locator('.pm-script .el[data-type=scene]').nth(1).click();
  await page.waitForTimeout(150);
  await cmd(page, 'Omit scene');
  await cmd(page, 'Lock scene numbers');
  // after the palette closes the script has focus again
  await expect(page.locator('.pm-script')).toBeFocused();
  // click, End and Enter with no pause at all
  await action.click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('INT. CLOSET - NIGHT', { delay: 5 });
  await expect.poll(async () => JSON.stringify((await script(page, docId)).blocks)).toContain('INT. CLOSET - NIGHT');
  const lines = (await script(page, docId)).blocks.filter((b: { kind: string }) => b.kind === 'line');
  const text = (b: { runs: { text: string; del?: boolean }[] }) => b.runs.filter((r) => !r.del).map((r) => r.text).join('');
  const i = lines.findIndex((b: { runs: { text: string }[] }) => text(b as never).startsWith('Mara is standing'));
  expect(text(lines[i + 1])).toBe('INT. CLOSET - NIGHT');
  expect(lines[i + 1].type).toBe('scene');
  expect(lines.some((b: { runs: { text: string }[] }) => text(b as never) === 'FLASHBACK - TIMES SQUARE')).toBe(true);
  // the inserted scene sorts before the issued 1A and nothing else is renumbered
  const nums = lines.filter((b: { type: string }) => b.type === 'scene').map((b: { sceneNumber?: string }) => b.sceneNumber);
  expect(nums).toEqual(['1', 'A1A', '1A', '1B', '1C']);
});

test('Tab on an empty line cycles element types without accepting a suggestion', async ({ page }) => {
  await asAdmin(page);
  const { docId } = await importDoc(page, 'Tab cycle', 'INT. ROOM - DAY\n\nMAYA\nHello.\n');
  await page.locator('.pm-script .el[data-type=dialogue]').first().click();
  await page.waitForTimeout(150);
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  const types: string[] = [];
  for (let k = 0; k < 4; k++) {
    await page.keyboard.press('Tab');
    await page.waitForTimeout(120);
    types.push(await page.locator('.pm-script .el').nth(3).getAttribute('data-type') as string);
  }
  expect(types).toContain('transition');
  await page.keyboard.type('Back to work.');
  await expect.poll(async () => JSON.stringify((await script(page, docId)).blocks)).toContain('Back to work.');
  expect(JSON.stringify((await script(page, docId)).blocks)).not.toContain('CUT TO:');
});

test('an OMITTED placeholder keeps both scene numbers on its heading line', async ({ page }) => {
  await asAdmin(page);
  await importDoc(page, 'Omitted', 'INT. ONE - DAY\n\nA.\n\nINT. TWO - DAY\n\nB.\n\nINT. THREE - DAY\n\nC.\n\nINT. FOUR - DAY\n\nD.\n');
  await cmd(page, 'Lock scene numbers');
  await page.locator('.pm-script .el[data-type=scene]').nth(2).click();
  await page.waitForTimeout(150);
  await cmd(page, 'Omit scene');
  const om = page.locator('.pm-script .el.omitted');
  await expect(om).toHaveAttribute('data-scene', '3');
  await expect(om.locator('.omitted-label')).toHaveText('OMITTED');
  const geo = await om.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const before = getComputedStyle(el, '::before');
    const after = getComputedStyle(el, '::after');
    return { before: before.content, after: after.content, afterTop: after.top, h: r.height };
  });
  expect(geo.before).toBe('"3"');
  expect(geo.after).toBe('"3"');
  expect(geo.afterTop).toBe('0px');
});

test('history: keyboard-activated timeline, comparing two single edits, and a phone layout', async ({ page }) => {
  await asAdmin(page);
  const { docId } = await importDoc(page, 'Hist keys', 'INT. A - DAY\n\nStart.\n');
  await page.request.post(`/api/docs/${docId}/snapshots`, { data: { name: 'Draft one' } });
  await page.locator('.pm-script .el-action').first().click();
  await page.waitForTimeout(150);
  await page.keyboard.press('End');
  for (const w of [' one', ' two', ' three']) {
    await page.keyboard.type(w);
    await page.waitForTimeout(350);
  }
  await page.waitForTimeout(2500);
  await cmd(page, 'Browse history');
  const draft = page.getByRole('button', { name: 'Draft one' });
  await draft.click();
  await expect(draft).toHaveAttribute('aria-pressed', 'true');
  const sessionBtn = page.locator('.history-list .timeline-item').last();
  await sessionBtn.focus();
  await page.keyboard.press('Enter');
  await expect(sessionBtn).toHaveAttribute('aria-pressed', 'true');
  // compare: both sides can be moved to any single edit
  await page.locator('.view-header').getByRole('button', { name: 'Compare' }).click();
  await page.getByLabel('Compare with').selectOption({ index: 2 });
  const a = page.getByRole('slider', { name: 'Scrub through every edit in this session' });
  const b = page.getByRole('slider', { name: 'Scrub version B through every edit in its session' });
  await expect(a).toBeVisible();
  await expect(b).toBeVisible();
  await a.focus();
  await page.keyboard.press('Home');
  await b.focus();
  await page.keyboard.press('End');
  await expect(page.locator('.pill', { hasText: 'changed' })).toBeVisible();
  await expect(page.locator('.diff-line ins').first()).toBeVisible({ timeout: 5000 });
  // phone: the list stacks above the preview and the page fits
  await page.locator('.view-header').getByRole('button', { name: 'Preview', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(600);
  const list = (await page.locator('.history-list').boundingBox())!;
  const sheet = (await page.locator('.ppage').first().boundingBox())!;
  expect(list.width).toBeGreaterThan(300);
  expect(sheet.x).toBeGreaterThanOrEqual(0);
  expect(sheet.x + sheet.width).toBeLessThanOrEqual(390);
});
