import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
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

const els = (page: Page) => page.locator('.pm-script').evaluate((e) => [...e.querySelectorAll('.el')].map((x) => `${(x as HTMLElement).dataset.type}:${x.textContent}`));
const SRC = 'INT. ROOM - DAY #1#\n\nShe waits by the door.\n\nMAYA\nHello.\n\nEXT. YARD - NIGHT\n\nRain.\n';

test('undo brings back a select-all delete', async ({ page }) => {
  await asAdmin(page);
  await importDoc(page, 'Undo all', 'INT. ROOM - DAY\n\nShe waits.\n\nMAYA\nHello.\n');
  const before = await els(page);
  await page.locator('.pm-script .el').nth(1).click();
  await page.waitForTimeout(150);
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Backspace');
  await expect.poll(() => els(page)).toHaveLength(1);
  await page.keyboard.press('Control+z');
  await expect.poll(() => els(page)).toEqual(before);
  // and typing over a full selection
  await page.keyboard.press('Control+a');
  await page.keyboard.type('x');
  await expect.poll(() => els(page)).toHaveLength(1);
  await page.keyboard.press('Control+z');
  await expect.poll(() => els(page)).toEqual(before);
});

test('undo works for deletions in a script with fixed scene numbers', async ({ page }) => {
  await asAdmin(page);
  await importDoc(page, 'Undo fixed', SRC);
  const before = await els(page);
  // Backspace at the start of a cue
  await page.locator('.pm-script .el-character').first().click();
  await page.waitForTimeout(150);
  await page.keyboard.press('Home');
  await page.keyboard.press('Backspace');
  await expect.poll(() => els(page)).not.toEqual(before);
  await page.keyboard.press('Control+z');
  await expect.poll(() => els(page)).toEqual(before);
  // a selection from an action line into the cue
  await page.locator('.pm-script .el-action').first().click();
  await page.waitForTimeout(150);
  await page.keyboard.press('Home');
  await page.keyboard.down('Shift');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.up('Shift');
  await page.keyboard.press('Backspace');
  await expect.poll(() => els(page)).not.toEqual(before);
  await page.keyboard.press('Control+z');
  await expect.poll(() => els(page)).toEqual(before);
});

test('undo right after locking scene numbers keeps them 1, 2, 3', async ({ page }) => {
  await asAdmin(page);
  const { docId } = await importDoc(page, 'Undo lock', 'INT. A - DAY\n\nA.\n\nINT. B - DAY\n\nB.\n\nINT. C - DAY\n\nC.\n');
  await page.locator('.pm-script .el-action').first().click();
  await page.waitForTimeout(150);
  await cmd(page, 'Lock scene numbers');
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(400);
  await page.keyboard.press('End');
  await page.keyboard.type(' More.');
  await page.waitForTimeout(800);
  await expect(page.locator('.pm-script .el-scene').first()).toHaveAttribute('data-scene', '1');
  await expect(page.locator('.pm-script .el-scene').nth(2)).toHaveAttribute('data-scene', '3');
  const csv = await (await page.request.get(`/api/docs/${docId}/export/csv`)).text();
  expect(csv).not.toMatch(/\bA1\b|\bB1\b/);
});

test('undo removes text typed during a revision', async ({ page }) => {
  await asAdmin(page);
  await importDoc(page, 'Undo rev', 'INT. A - DAY\n\nStart.\n');
  await page.locator('.pm-script .el-action').first().click();
  await page.waitForTimeout(150);
  await cmd(page, 'Start next revision color');
  await page.locator('.pm-script .el-action').first().click();
  await page.waitForTimeout(150);
  await page.keyboard.press('End');
  await page.keyboard.type(' Revised words.');
  await expect.poll(() => els(page)).toContain('action:Start. Revised words.');
  await page.waitForTimeout(600);
  await page.keyboard.press('Control+z');
  await expect.poll(() => els(page)).toContain('action:Start.');
});

test('notes export their own content (Markdown, HTML, plain text) and backlinks work from the keyboard', async ({ page }) => {
  await asAdmin(page);
  const r = await (await page.request.post('/api/projects', { data: { name: 'Note export' } })).json();
  await page.goto(`/p/${r.project.id}`);
  await page.waitForTimeout(800);
  await cmd(page, 'New note');
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('\n# Ideas\n\nThe **lighthouse** keeper sings.\n');
  await page.waitForTimeout(1500);
  for (const [label, check] of [['Markdown', /# Ideas[\s\S]*\*\*lighthouse\*\*/], ['HTML', /<h1[^>]*>Ideas<\/h1>[\s\S]*<strong>lighthouse<\/strong>/], ['Plain text', /Ideas[\s\S]*The lighthouse keeper sings\./]] as const) {
    await cmd(page, 'Export / print');
    await page.getByRole('radio', { name: new RegExp(label) }).click();
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('dialog').getByRole('button', { name: 'Export', exact: true }).click()]);
    const text = readFileSync((await dl.path())!, 'utf8');
    expect(text, label).toMatch(check);
  }
  // a note that links to "Ideas": its entry under Ideas' Linked mentions opens with Enter
  const mk = async (name: string) => (await (await page.request.post(`/api/projects/${r.project.id}/docs`, { data: { kind: 'notes', name } })).json()).document.id as string;
  const ideas = await mk('Ideas');
  const linker = await mk('Linker');
  await page.goto(`/p/${r.project.id}/d/${linker}`);
  // builder: Route restoration can briefly show the previous note. Wait for Linker's own editor and its saved link.
  const linkerEditor = page.locator('.cm-content:visible', { hasText: '# Linker' });
  const syncStatus = page.getByLabel('Status bar').getByText('Saved & synced', { exact: true });
  await expect(syncStatus).toBeVisible();
  await linkerEditor.click();
  await expect(linkerEditor).toBeFocused();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('See [[Ideas]]');
  await page.keyboard.press('Escape');
  await expect(linkerEditor).toContainText('See [[Ideas]]');
  await expect(syncStatus).toBeVisible();
  await page.goto(`/p/${r.project.id}/d/${ideas}`);
  const mention = page.locator('[aria-label="Backlinks"] [role="button"]', { hasText: 'Linker' }).first();
  await expect(mention).toBeVisible({ timeout: 10000 });
  await mention.focus();
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await page.locator('.tab.active').innerText()).trim()).toBe('Linker');
});
