import { execFileSync } from 'node:child_process';
import { expect, test, type Locator, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block', actionTimeout: 7000, reducedMotion: 'reduce' });
const modal = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true });
const draft = (page: Page) => page.getByRole('region', { name: /^Call sheet draft/ }).last();
const schedule = (page: Page) => page.locator('.schedule-view:visible').last();

async function key(button: Locator) {
  await expect(button).toBeEnabled();
  await button.press('Enter');
}

async function command(page: Page, name: string) {
  await page.keyboard.press('Control+p');
  const palette = modal(page, 'Command palette');
  await expect(palette.getByRole('combobox')).toBeFocused();
  await page.keyboard.type(name);
  await expect(palette.getByRole('option').filter({ hasText: name }).first()).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(palette).toHaveCount(0);
}

async function setupDay(page: Page, screenplay?: string) {
  const project = await shotProject(page, screenplay);
  await command(page, 'Open Shooting Schedule');
  await key(button(schedule(page), 'New schedule'));
  const form = modal(page, 'New schedule');
  await form.getByLabel('Schedule name').fill('UX schedule');
  await form.getByRole('checkbox', { name: 'Coverage', exact: true }).last().check();
  await key(button(form, 'Create schedule'));
  await key(button(schedule(page), 'Add shoot day'));
  const day = modal(page, 'Add shoot day');
  await day.getByLabel('Day label').fill('Stage');
  await day.getByLabel('Shoot date').fill('2026-11-27');
  await day.getByLabel('General call').fill('06:30');
  await day.getByLabel('IANA timezone').fill('America/Toronto');
  await key(button(day, 'Save'));
  await key(button(schedule(page), 'Stage'));
  return project;
}

async function createDraft(page: Page) {
  const action = button(schedule(page), 'Create call sheet');
  await expect(action).toBeEnabled();
  for (let i = 0; i < 125 && !(await action.evaluate(el => el === document.activeElement)); i++) {
    await page.keyboard.press('Tab');
  }
  await expect(action).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(draft(page).getByRole('heading', { name: 'Stage', exact: true })).toBeVisible();
  await expect(draft(page)).toContainText('No releases available.');
}

const cases = [
  { module: 'Call Sheets', command: '', selector: '.cs-shell' },
  { module: 'Schedule', command: '', selector: '.schedule-view' },
  { module: 'Storyboard', command: 'Open storyboard', selector: '.sb-view' },
  { module: 'Shot List', command: 'Open shot list', selector: '.shot-list' },
];

async function markWord(editor: Locator) {
  const line = editor.locator('.el').filter({ hasText: 'private action' });
  await line.scrollIntoViewIfNeeded();
  return line.evaluate(el => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      const offset = text.textContent!.indexOf('private');
      if (offset === -1) continue;
      const range = document.createRange();
      range.setStart(text, offset);
      range.setEnd(text, offset + 'private'.length);
      (el.closest('.pm-script') as HTMLElement).focus();
      const selection = getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      const { x, y, width, height } = range.getBoundingClientRect();
      return { x: x + width / 2, y: y + height / 2 };
    }
    throw new Error('Cannot find the selection fixture');
  });
}

async function escapeTo(page: Page, surface: Locator, opener: Locator) {
  await page.keyboard.press('Escape');
  await expect(surface).toHaveCount(0);
  await expect.soft(opener).toBeFocused({ timeout: 1000 });
}

for (const scenario of cases) {
  for (const theme of ['light', 'dark']) {
    test(`${scenario.module} split + merged script tools, ${theme}`, async ({ page }, info) => {
      test.setTimeout(120_000);
      if (scenario.command) {
        await shotProject(page);
        await command(page, scenario.command);
      } else {
        await setupDay(page);
        if (scenario.module === 'Call Sheets') await createDraft(page);
      }
      const module = page.locator(scenario.selector + ':visible');
      await expect(module).toBeVisible();
      await key(button(page, 'Split right'));
      const scriptPane = page.locator('.leaf').first();
      const modulePane = page.locator('.leaf').last();
      await key(scriptPane.getByRole('tab', { name: 'Coverage', exact: true }));
      const editor = scriptPane.locator('.pm-script:visible');
      await expect(editor).toContainText('private action');
      if (await page.locator('html').getAttribute('data-theme') !== theme) await command(page, 'Toggle light/dark theme');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      const tag = button(scriptPane, 'Tag');
      const format = scriptPane.getByRole('button', { name: /^Script format:/ });
      const title = button(scriptPane, 'Title page');
      const exportButton = button(scriptPane, 'Export / print');
      const tagger = modal(page, 'Breakdown tagger');
      const contextMenu = page.getByRole('menu', { name: 'Breakdown tagging' });

      for (const width of [1400, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(modulePane.locator(scenario.selector)).toBeVisible();
        await expect(editor).toBeVisible();
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
        for (const control of [tag, format, title, exportButton]) {
          await expect.soft(control).toBeInViewport({ ratio: 1, timeout: 1000 });
        }
        await page.screenshot({ path: info.outputPath(`toolbar-${width}.png`) });
        const shell = await new AxeBuilder({ page }).include('.workspace').analyze();
        expect.soft(shell.violations.map(v => [v.id, v.nodes.map(n => n.target)]), `axe workspace at ${width}`).toEqual([]);

        await markWord(editor);
        await key(tag);
        await expect(tagger.getByLabel('Element name')).toBeFocused();
        await escapeTo(page, tagger, tag);
        const point = await markWord(editor);
        await page.mouse.click(point.x, point.y, { button: 'right' });
        await expect(contextMenu.getByRole('menuitem').first()).toBeFocused();
        await escapeTo(page, contextMenu, editor);
        await markWord(editor);
        await page.keyboard.press('Shift+F10');
        const first = contextMenu.getByRole('menuitem').first();
        await expect(first).toBeFocused();
        await page.keyboard.press('ArrowDown');
        await expect(contextMenu.getByRole('menuitem').nth(1)).toBeFocused();
        await escapeTo(page, contextMenu, editor);

        await markWord(editor);
        await page.keyboard.press('Shift+F10');
        await key(contextMenu.getByRole('menuitem', { name: 'Tag with a different name…' }));
        await expect(tagger.getByLabel('Element name')).toBeFocused();
        await escapeTo(page, tagger, editor);

        await editor.press('Control+f');
        const find = scriptPane.getByRole('textbox', { name: 'Find', exact: true });
        await expect(find).toBeFocused();
        await find.fill('A car leaves');
        await expect(editor.locator('.find-match.current')).toBeInViewport();
        const findSearch = scriptPane.getByRole('search');
        await key(findSearch.getByRole('button', { name: 'Next match', exact: true }));
        await page.keyboard.press('Escape');
        await expect.soft(find, 'Escape from Find navigation closes the search').toHaveCount(0, { timeout: 1000 });
        if (await find.isVisible()) await find.press('Escape');
        await expect(editor).toBeFocused();

        await key(format);
        const formatDialog = modal(page, 'Document format');
        await expect(formatDialog).toBeVisible();
        await expect(formatDialog.locator(':focus')).toHaveCount(1);
        await escapeTo(page, formatDialog, format);

        await key(title);
        const titleDialog = modal(page, 'Title page');
        await expect(titleDialog.getByRole('textbox', { name: 'Title', exact: true })).toBeFocused();
        if (width === 1400) {
          await titleDialog.getByRole('textbox', { name: 'Title', exact: true }).fill('Coverage QA');
          await key(button(titleDialog, 'Save title page'));
          await expect(titleDialog).toHaveCount(0);
          await expect.soft(title).toBeFocused({ timeout: 1000 });
        } else {
          await expect(titleDialog.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue('Coverage QA');
          await escapeTo(page, titleDialog, title);
        }

        await key(exportButton);
        const exportDialog = modal(page, 'Export');
        const range = exportDialog.getByLabel('Export range');
        await range.selectOption('pages');
        await exportDialog.getByLabel('From page').selectOption({ index: 1 });
        await expect(exportDialog.getByLabel('Through page')).toHaveValue(await exportDialog.getByLabel('From page').inputValue());
        await range.selectOption('scenes');
        const start = exportDialog.getByLabel('From scene');
        await start.selectOption({ index: 2 });
        const selection = await start.inputValue();
        const end = exportDialog.getByLabel('Through scene');
        await end.selectOption({ index: 1 });
        const through = await end.inputValue();
        const editTitle = button(exportDialog, 'Edit title page…');
        const password = exportDialog.getByLabel(/^Password to open the PDF/);
        const recipients = exportDialog.getByPlaceholder(/Jane Producer/);
        const notes = exportDialog.getByRole('checkbox', { name: /^PDF with notes/ });
        const includeTitle = exportDialog.getByLabel('Include title page');
        await password.fill('qa5r3c-fixture-password');
        await recipients.fill('QA Reader');
        await notes.check();
        await includeTitle.uncheck();
        for (const exit of ['Save title page', 'Cancel', 'Escape']) {
          await key(editTitle);
          await expect(titleDialog.getByRole('textbox', { name: 'Title', exact: true })).toBeFocused();
          if (exit === 'Escape') await page.keyboard.press('Escape');
          else await key(button(titleDialog, exit));
          await expect(editTitle).toBeFocused();
          await expect(exportDialog.getByRole('radio', { checked: true })).toHaveAccessibleName(/^PDF/);
          await expect(range).toHaveValue('scenes');
          await expect(start).toHaveValue(selection);
          await expect(end).toHaveValue(through);
          await expect(notes).toBeChecked();
          await expect(includeTitle).not.toBeChecked();
          await expect(recipients).toHaveValue('QA Reader');
          await expect(password).toHaveValue('qa5r3c-fixture-password');
        }
        expect(await page.evaluate(() =>
          [JSON.stringify(localStorage), JSON.stringify(sessionStorage), document.cookie]
            .some(value => value.includes('qa5r3c-fixture-password')))).toBe(false);
        await page.screenshot({ path: info.outputPath(`export-${width}.png`) });
        const scan = await new AxeBuilder({ page }).include('[role="dialog"]').analyze();
        expect.soft(scan.violations.map(v => [v.id, v.nodes.map(n => n.target)]), `axe Export at ${width}`).toEqual([]);
        if (width === 1400) {
          await escapeTo(page, exportDialog, exportButton);
          await key(exportButton);
          await expect(password).toHaveValue('');
          await escapeTo(page, exportDialog, exportButton);
        } else {
          await key(button(exportDialog, 'Print preview'));
          const preview = page.locator('.preview-pages');
          await expect(preview).toContainText('A car leaves.');
          await expect(preview).not.toContainText('private action');
          const previewPane = page.locator('.leaf').filter({ has: preview });
          const previewTitle = button(previewPane, 'Edit title page');
          await key(previewTitle);
          await expect(titleDialog.getByRole('textbox', { name: 'Title', exact: true })).toBeFocused();
          await escapeTo(page, titleDialog, previewTitle);
          const previewExport = button(previewPane, 'Export PDF…');
          await key(previewExport);
          await expect(start).toHaveValue(selection);
          await expect(password).toHaveValue('');
          let releaseFonts!: () => void;
          const fontsReady = new Promise<void>(resolve => { releaseFonts = resolve; });
          let fontRequested = false;
          await page.route('**/fonts/CourierPrime-*.ttf', async route => {
            fontRequested = true;
            await fontsReady;
            await route.continue();
          });
          const downloads: string[] = [];
          page.on('download', download => downloads.push(download.suggestedFilename()));
          try {
            await key(button(exportDialog, 'Export'));
            await expect.poll(() => fontRequested).toBe(true);
            await escapeTo(page, exportDialog, previewExport);
          } finally {
            releaseFonts();
          }
          await page.unrouteAll({ behavior: 'wait' });
          await expect.poll(() => page.evaluate(() => performance.getEntriesByType('resource')
            .some(entry => /CourierPrime-.*\.ttf/.test(entry.name)))).toBe(true);
          expect(downloads).toEqual([]);
          await expect(page.getByText(/^Exported /)).toHaveCount(0);
          await key(previewExport);
          const [file] = await Promise.all([page.waitForEvent('download'), key(button(exportDialog, 'Export'))]);
          expect(file.suggestedFilename()).toMatch(/\.pdf$/);
          expect(downloads).toEqual([file.suggestedFilename()]);
        }
      }
      await expect(modulePane.locator(scenario.selector)).toBeVisible();
    });
  }
}

test('editing the title page preserves the pending PDF password and encryption', async ({ page }, info) => {
  await shotProject(page);
  const open = button(page, 'Export / print');
  const exportDialog = modal(page, 'Export');
  const password = exportDialog.getByLabel(/^Password to open the PDF/);
  const encryption = /\/Encrypt\s+\d+\s+\d+\s+R/;

  async function downloadPdf() {
    const [file] = await Promise.all([page.waitForEvent('download'), key(button(exportDialog, 'Export'))]);
    return Buffer.concat(await (await file.createReadStream()).toArray()).toString('latin1');
  }

  await key(open);
  await password.fill('qa5r3c-fixture-password');
  expect(await downloadPdf()).toMatch(encryption);
  await expect(exportDialog).toHaveCount(0);

  await key(open);
  await password.fill('qa5r3c-fixture-password');
  await key(button(exportDialog, 'Edit title page…'));
  const title = modal(page, 'Title page');
  await title.getByRole('textbox', { name: 'Title', exact: true }).fill('Coverage QA');
  await key(button(title, 'Save title page'));
  await expect(password).toBeVisible();
  await password.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('export-password-after-title.png') });
  await expect.soft(password).toHaveValue('qa5r3c-fixture-password', { timeout: 1200 });
  const pdf = await downloadPdf();
  expect(encryption.test(pdf)).toBe(true);
  await key(open);
  await expect(password).toHaveValue('');
  await password.fill('qa5r3c-cancel-password');
  await key(button(exportDialog, 'Cancel'));
  await expect(exportDialog).toHaveCount(0);
  await key(open);
  await expect(password).toHaveValue('');
});

test('390px page-range PDF includes only the selected middle page beside Call Sheets', async ({ page }, info) => {
  await setupDay(page, [
    'INT. ATTIC - DAY', 'First page private action.', '===',
    'EXT. STREET - NIGHT', 'Only the middle page.', '===',
    'INT. LOBBY - DAY', 'Last page outside the range.',
  ].join('\n\n'));
  await createDraft(page);
  await key(button(page, 'Split right'));
  const scriptPane = page.locator('.leaf').first();
  await key(scriptPane.getByRole('tab', { name: 'Coverage', exact: true }));
  await page.setViewportSize({ width: 390, height: 844 });
  await key(button(scriptPane, 'Export / print'));
  const dialog = modal(page, 'Export');
  await dialog.getByLabel('Export range').selectOption('pages');
  await dialog.getByLabel('From page').selectOption('2');
  await expect(dialog.getByLabel('Through page')).toHaveValue('2');
  await dialog.getByLabel('Include title page').uncheck();
  await page.screenshot({ path: info.outputPath('export-middle-page.png') });
  const [file] = await Promise.all([page.waitForEvent('download'), key(button(dialog, 'Export'))]);
  const pdf = Buffer.concat(await (await file.createReadStream()).toArray());
  const output = execFileSync('pdftotext', ['-', '-'], { input: pdf, encoding: 'utf8' });
  expect(output).toContain('Only the middle page.');
  expect(output).not.toMatch(/First page private action|Last page outside the range/);
  expect(output.split('\f').filter(content => content.trim())).toHaveLength(1);
  await expect(draft(page)).toContainText('No releases available.');
});

test('390px exact character cue and toolbar edit stay in the script beside a draft', async ({ page }, info) => {
  await setupDay(page, [
    'INT. STUDIO - DAY', "CHARLIE'S DAD\nHello.", "CHARLIE'S MOM\nHi.", 'CHARLIE\nHey.',
    'The camera follows a private action.',
  ].join('\n\n'));
  await createDraft(page);
  await key(button(page, 'Split right'));
  const scriptPane = page.locator('.leaf').first();
  await key(scriptPane.getByRole('tab', { name: 'Coverage', exact: true }));
  await page.setViewportSize({ width: 390, height: 844 });
  const editor = scriptPane.locator('.pm-script:visible');
  const line = editor.locator('.el-action').filter({ hasText: 'private action' });
  await line.click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  const selector = scriptPane.getByRole('combobox', { name: 'Line type' });
  await selector.selectOption('character');
  await page.keyboard.type('CHARLI');
  const cue = page.getByRole('listbox').getByRole('option', { selected: true });
  await page.keyboard.type('E');
  await expect(cue).toHaveText('CHARLIE');
  await page.screenshot({ path: info.outputPath('exact-cue.png') });
  await page.keyboard.press('Enter');
  await page.keyboard.type('I am here.');
  await expect(editor.locator('.el-character').last()).toHaveText(/^CHARLIE(?: \(CONT'D\))?$/);
  const dialogue = editor.locator('.el-dialogue').last();
  await expect(dialogue).toHaveText('I am here.');
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  const bold = button(scriptPane, 'Bold');
  await key(bold);
  await expect(dialogue.locator('strong')).toHaveText('I am here.');
  await expect(draft(page)).toContainText('No releases available.');
});

test('390px split Find scrolls to a distant match and keeps its controls visible', async ({ page }, info) => {
  const beats = Array.from({ length: 60 }, (_, index) => `The camera follows a private action, beat ${index + 1}.`);
  await setupDay(page, ['INT. TEST ROOM - DAY', ...beats, 'EXT. STREET - NIGHT', 'A car leaves.'].join('\n\n'));
  await createDraft(page);
  await key(button(page, 'Split right'));
  const scriptPane = page.locator('.leaf').first();
  await key(scriptPane.getByRole('tab', { name: 'Coverage', exact: true }));
  await page.setViewportSize({ width: 390, height: 844 });
  const editor = scriptPane.locator('.pm-script:visible');
  await expect(editor.locator('.el').filter({ hasText: 'A car leaves' })).not.toBeInViewport();
  await editor.press('Control+f');
  const find = scriptPane.getByRole('search');
  await find.getByRole('textbox', { name: 'Find', exact: true }).fill('A car leaves');
  await expect(find).toContainText('1 of 1');
  await expect(editor.locator('.find-match.current')).toBeInViewport({ ratio: 0.75 });
  await page.screenshot({ path: info.outputPath('find-controls.png') });
  for (const name of ['Previous match', 'Next match', 'Replace…', 'Close find']) {
    await expect.soft(button(find, name), name).toBeInViewport({ ratio: 1, timeout: 1000 });
  }
});
