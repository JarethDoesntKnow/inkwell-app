import { expect, test, type Page } from '@playwright/test';
import { shotProject } from './fixtures/shots';

// S21 siblings: every lazily loaded dialog, whether opened from the palette, a hotkey or a
// button/menu, must keep keystrokes out of the screenplay while its code downloads and while open.
test.use({ serviceWorkers: 'block' });

const script = (page: Page) => page.locator('.pm-script:visible');

async function typedLine(page: Page) {
  await script(page).locator('.el').filter({ hasText: 'private action' }).click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(' Keep this.');
  await expect(script(page)).toContainText('Keep this.');
  await expect(page.getByText('Saved & synced')).toBeVisible();
}

function hold(page: Page, pattern: string | RegExp) {
  let start!: () => void;
  let release!: () => void;
  const requested = new Promise<void>(resolve => { start = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  return {
    requested, release: () => release(),
    install: () => page.route(pattern, async route => { start(); await held; await route.continue(); }),
  };
}

async function paletteRun(page: Page, name: string) {
  await page.keyboard.press('Control+p');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette.getByRole('combobox')).toBeFocused();
  await page.keyboard.type(name);
  await expect(palette.getByRole('option').filter({ hasText: name }).first()).toBeVisible();
  await page.keyboard.press('Enter');
}

async function expectScriptIntact(page: Page) {
  await expect(script(page)).toContainText('Keep this.');
  await expect(script(page)).not.toContainText('Never in the script');
  await expect(script(page)).not.toContainText('NeverNever');
}

// Palette-launched dialogs whose component code is a separate chunk.
const paletteDialogs: [command: string, chunk: string, dialog: RegExp][] = [
  ['Filter: custom by line type', '**/assets/FilterModal-*.js', /Show only these line types/],
  ['Writing goals and streaks', '**/assets/GoalsModal-*.js', /goal/i],
  ['Edit title page', '**/assets/TitlePageModal-*.js', /title page/i],
  ['Document format: template', '**/assets/FormatEditor-*.js', /format/i],
  ['Open settings', '**/assets/Settings-*.js', /Appearance|Settings/],
];

for (const [command, chunk, dialog] of paletteDialogs) {
  test(`S21 held "${command}" dialog from the palette keeps typing out of the script`, async ({ page }) => {
    await shotProject(page);
    await typedLine(page);
    const gate = hold(page, chunk);
    await gate.install();
    try {
      await paletteRun(page, command);
      await gate.requested;
      await page.keyboard.type('Never in the script');
      await page.keyboard.press('Control+z');
      await page.keyboard.press('Backspace');
      await expectScriptIntact(page);
    } finally { gate.release(); }
    await expect(page.getByRole('dialog', { name: dialog }).last()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('[aria-modal="true"]')).toHaveCount(0);
    await expect(script(page)).toBeFocused();
    await expectScriptIntact(page);
    await expect(page.getByText('Saved & synced')).toBeVisible();
    await page.reload();
    await expectScriptIntact(page);
  });
}

// Screenplay hotkeys whose command implementation is downloaded on first use.
test('S21 held lazy command behind Ctrl+Alt+S keeps typing out of the script', async ({ page }) => {
  await shotProject(page);
  await typedLine(page);
  const gate = hold(page, '**/assets/commandActions-*.js');
  await gate.install();
  try {
    await page.keyboard.press('Control+Alt+s');
    await gate.requested;
    await page.keyboard.type('NeverNever');
    await expectScriptIntact(page);
  } finally { gate.release(); }
  await page.keyboard.press('Escape');
  await expectScriptIntact(page);
});

test('S21 held lazy command behind Ctrl+Alt+E (Export) keeps typing out of the script', async ({ page }) => {
  await shotProject(page);
  await typedLine(page);
  const gate = hold(page, '**/assets/commandActions-*.js');
  await gate.install();
  try {
    await page.keyboard.press('Control+Alt+e');
    await gate.requested;
    await page.keyboard.type('NeverNever');
    await expectScriptIntact(page);
  } finally { gate.release(); }
  await page.keyboard.press('Escape');
  await expectScriptIntact(page);
});

// Button / menu launched dialogs while lazy loading.
test('S21 held Export dialog opened from the toolbar button keeps typing and undo out of the script', async ({ page }) => {
  await shotProject(page);
  await typedLine(page);
  const gate = hold(page, '**/assets/Export-*.js');
  await gate.install();
  try {
    await page.getByRole('button', { name: 'Export / print' }).click();
    await gate.requested;
    await expect(page.getByRole('dialog', { name: 'Loading module' })).toBeVisible();
    await page.keyboard.type('NeverNever');
    await page.keyboard.press('Control+z');
    await expectScriptIntact(page);
  } finally { gate.release(); }
  await expect(page.getByRole('dialog', { name: 'Export', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expectScriptIntact(page);
});

test('S21 held lazy command behind a ribbon button blocks script undo while loading', async ({ page }) => {
  await shotProject(page);
  await typedLine(page);
  const gate = hold(page, '**/assets/commandActions-*.js');
  await gate.install();
  try {
    await page.getByRole('button', { name: 'Writing goals', exact: true }).click();
    await gate.requested;
    await page.keyboard.press('Control+z');
    await expectScriptIntact(page);
  } finally { gate.release(); }
  await expect(page.getByRole('dialog', { name: 'Writing goals' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expectScriptIntact(page);
});

test('app-level hotkeys (palette, switcher, settings, shortcuts, both sidebars) work over open and loading dialogs', async ({ page }) => {
  await shotProject(page);
  await typedLine(page);
  const gate = hold(page, '**/assets/AnchorModal-*.js');
  await gate.install();
  try {
    await page.getByRole('button', { name: 'Create shot from selection', exact: true }).click();
    await gate.requested;
    await expect(page.getByRole('dialog', { name: 'Loading module' })).toBeVisible();
    // Palette stays available while a dialog loads.
    await page.keyboard.press('Control+p');
    await expect(page.getByRole('dialog', { name: 'Command palette' }).getByRole('combobox')).toBeFocused();
    await page.keyboard.type('Never in the script');
    await page.keyboard.press('Escape');
    await expect(page.locator('[aria-modal="true"]')).toHaveCount(0);
  } finally { gate.release(); }
  await expectScriptIntact(page);

  await page.getByRole('button', { name: 'Create shot from selection', exact: true }).click();
  const create = page.getByRole('dialog', { name: 'Create shot from selection' });
  await expect(create.getByLabel('Title')).toBeFocused();

  // Left sidebar toggle (Ctrl+\)
  const left = page.getByRole('complementary', { name: 'Left sidebar' });
  const leftOpen = !(await left.evaluate(element => element.classList.contains('collapsed')));
  await page.keyboard.press('Control+\\');
  await expect.poll(() => left.evaluate(element => !element.classList.contains('collapsed'))).toBe(!leftOpen);
  await page.keyboard.press('Control+\\');
  await expect.poll(() => left.evaluate(element => !element.classList.contains('collapsed'))).toBe(leftOpen);

  // Right sidebar toggle (Ctrl+Shift+\)
  const right = page.getByRole('complementary', { name: 'Right sidebar' });
  const rightOpen = !(await right.evaluate(element => element.classList.contains('collapsed')));
  await page.keyboard.press('Control+Shift+\\');
  await expect.poll(() => right.evaluate(element => !element.classList.contains('collapsed'))).toBe(!rightOpen);
  await page.keyboard.press('Control+Shift+\\');
  await expect.poll(() => right.evaluate(element => !element.classList.contains('collapsed'))).toBe(rightOpen);

  // Quick switcher (Ctrl+O), Keyboard shortcuts (Ctrl+/), Settings (Ctrl+,)
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('dialog', { name: 'Quick switcher' }).getByRole('combobox')).toBeFocused();
  await page.keyboard.press('Control+/');
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
  await page.keyboard.press('Control+,');
  await expect(page.getByRole('dialog', { name: /Appearance|Settings/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('[aria-modal="true"]')).toHaveCount(0);
  await expect(script(page)).toBeFocused();
  await page.keyboard.type('Z');
  await expect(script(page)).toContainText('Keep this.Z');
});

test('global hotkeys (palette) remain usable over ShellSlot FilterModal without focus trap conflict', async ({ page }) => {
  await shotProject(page);
  await typedLine(page);
  await paletteRun(page, 'Filter: custom by line type');
  const filterDialog = page.getByRole('dialog', { name: /Show only these line types/ });
  await expect(filterDialog).toBeVisible();
  await page.keyboard.press('Control+p');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette).toBeVisible();
  await expect(palette.getByRole('combobox')).toBeFocused();
  await page.keyboard.press('Escape');
  await expectScriptIntact(page);
});

test('screenplay commands stay blocked inside a loaded shot dialog and Escape restores the caret', async ({ page }) => {
  await shotProject(page);
  await typedLine(page);
  await page.getByRole('button', { name: 'Create shot from selection', exact: true }).click();
  const create = page.getByRole('dialog', { name: 'Create shot from selection' });
  await expect(create.getByLabel('Title')).toBeFocused();
  await page.keyboard.type('Wide');
  // Ctrl+Z in a text field must not undo the script, and Ctrl+Alt+N must not create a script.
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+Alt+n');
  await page.keyboard.press('Control+b');
  await expectScriptIntact(page);
  await expect(page.locator('[aria-modal="true"]')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(script(page)).toBeFocused();
  await page.keyboard.type('Q');
  await expect(script(page)).toContainText('Keep this.Q');
});
