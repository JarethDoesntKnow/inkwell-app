import { expect, test, type Locator, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { createShot, shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block', reducedMotion: 'reduce' });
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

async function setupDay(page: Page) {
  const project = await shotProject(page);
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

async function typeField(field: Locator, value: string) {
  await field.fill(value);
  await field.press('Tab');
}

async function menuContract(page: Page, opener: Locator, shortcut = 'Enter') {
  await expect(opener).toBeVisible();
  await opener.press(shortcut);
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  await expect.soft(menu.locator('[role=menuitem]:not([disabled]), button:not([disabled])').first()).toBeFocused({ timeout: 1000 });
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect.soft(opener).toBeFocused({ timeout: 1000 });
}

test('CS12: recipient details and graph keyboard focus in both themes', async ({ page }, info) => {
  await setupDay(page);
  await createDraft(page);
  await page.setViewportSize({ width: 390, height: 844 });
  for (const theme of ['light', 'dark']) {
    if (await page.locator('html').getAttribute('data-theme') !== theme) await command(page, 'Toggle light/dark theme');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await key(button(draft(page), 'Add crew recipient'));
    const back = button(draft(page), 'Back to recipients');
    await expect(back).toBeFocused();
    const name = theme + ' lighting';
    await typeField(draft(page).getByLabel('Recipient name', { exact: true }), name);
    await key(back);
    const row = button(draft(page), name);
    await expect(row).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(back).toBeFocused();
    await page.screenshot({ path: info.outputPath(`recipient-${theme}.png`) });
    const axe = await new AxeBuilder({ page }).include('.cs-shell').analyze();
    expect.soft(axe.violations.map(v => [v.id, v.nodes.map(n => n.target)])).toEqual([]);
    await page.keyboard.press('Enter');
    await expect(row).toBeFocused();
  }
  await command(page, 'Open graph view');
  const node = page.locator('.graph-panel g[data-node-id^="call-sheet:"]');
  await menuContract(page, node, 'Shift+F10');
  await node.press('Shift+F10');
  await page.screenshot({ path: info.outputPath('graph-menu.png') });
  await page.getByRole('menuitem', { name: 'Inspect connections' }).press('Enter');
  const close = button(page, 'Close node details');
  await expect(close).toBeFocused();
  await key(close);
  await expect(node).toBeFocused();
});

test('CS12: schedule details transfer focus and restore the keyboard opener', async ({ page }, info) => {
  await setupDay(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const surface = schedule(page);
  await key(button(surface, 'Stripboard'));
  const details = button(surface, 'Details');
  await key(details);
  await expect(surface.getByRole('heading', { name: 'Details' })).toBeFocused();
  await page.screenshot({ path: info.outputPath('schedule-details.png') });
  await key(button(surface, 'Back'));
  await expect(details).toBeFocused();
});

test('files, card color and line type menus open and return to their controls', async ({ page }) => {
  await shotProject(page);
  const files = page.getByRole('tree', { name: 'Project files' });
  if (!(await files.isVisible())) await key(button(page, 'Toggle left sidebar'));
  await menuContract(page, page.getByRole('treeitem').filter({ hasText: 'Coverage' }).last(), 'Shift+F10');
  await command(page, 'Open index cards');
  await menuContract(page, button(page, 'Card color').first());
  await page.getByRole('tab', { name: 'Coverage', exact: true }).press('Enter');
  await menuContract(page, page.getByRole('button', { name: /^(Action|Scene Heading)$/ }).last());
});

test('shot and storyboard inspectors focus on open and return on close', async ({ page }, info) => {
  await shotProject(page);
  await createShot(page, 'Keyboard inspector');
  await key(button(page, 'Close inspector'));
  const shot = button(page, '1-1 Keyboard inspector');
  await expect(shot).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  await shot.press('Enter');
  const shotInspector = page.getByRole('region', { name: 'Shot inspector' });
  await expect(shotInspector).toBeVisible();
  await page.screenshot({ path: info.outputPath('shot-inspector.png') });
  await expect.soft(shotInspector.locator(':scope:focus, :focus')).toHaveCount(1, { timeout: 1000 });
  await key(button(shotInspector, 'Storyboard'));
  const board = page.locator('.sb-view:visible');
  await key(button(board, 'Add blank frame'));
  await key(button(board, 'Close inspector'));
  const inspect = button(board, 'Inspect').first();
  await expect(inspect).toBeFocused();
  await page.keyboard.press('Enter');
  const frame = board.getByRole('region', { name: 'Frame inspector' });
  await expect.soft(frame).toBeFocused({ timeout: 1000 });
  await page.screenshot({ path: info.outputPath('storyboard-inspector.png') });
  await key(button(board, 'Close inspector'));
  await expect(inspect).toBeFocused();
});

test('spelling menu moves focus into suggestions and Escape restores the screenplay', async ({ page }, info) => {
  await shotProject(page, 'INT. OFFICE - DAY\n\nAn umbrrella covers the private action.\n');
  await page.request.patch('/api/me', { data: { prefs: { spellcheck: 'inkwell' } } });
  await page.reload();
  const editor = page.locator('.pm-script:visible');
  const word = editor.locator('.misspelled').filter({ hasText: 'umbrrella' });
  await word.click();
  await page.keyboard.press('Shift+F10');
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: 'Add to dictionary' })).toBeVisible();
  const suggestion = menu.getByRole('menuitem', { name: 'umbrella', exact: true });
  await expect(suggestion).toBeFocused();
  await page.screenshot({ path: info.outputPath('spelling.png') });
  await page.keyboard.press('Escape');
  await expect(editor).toBeFocused();
  await word.click({ button: 'right' });
  await expect(menu.getByRole('menuitem', { name: 'Add to dictionary' })).toBeVisible();
  await expect(menu.getByRole('menuitem').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(editor).toBeFocused();
});

test('CS1 CS3 CS7 CS10 CS13: keyboard doorway, refresh and weather recovery, and focused undo', async ({ page }, info) => {
  await page.setViewportSize({ width: 1920, height: 1000 });
  await setupDay(page);
  await command(page, 'Open Call Sheets');
  await expect(page.getByText('Open a shoot day in Shooting Schedule to create a draft.')).toBeVisible();
  await command(page, 'Open Shooting Schedule');
  await key(button(schedule(page), 'Stage'));
  const published: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST' && /\/callsheets\/.*\/(publish|grants)$/.test(request.url())) published.push(request.url());
  });
  await createDraft(page);
  expect(published).toEqual([]);
  await expect(draft(page)).toContainText('No recipients yet.');
  await expect(page.locator('.active-leaf').getByRole('tab', { selected: true })).toContainText('Stage');
  const notices = draft(page).getByLabel('Public notices', { exact: true });
  await notices.fill('Keep the west door clear.');
  await notices.press('Control+z');
  await expect(notices).toHaveValue('');
  await notices.press('Control+Shift+z');
  await expect(notices).toHaveValue('Keep the west door clear.');
  await draft(page).getByLabel('Private production notes').fill('MEMBER-ONLY-QA');
  expect(published).toEqual([]);
  await typeField(draft(page).getByLabel('Manual weather', { exact: true }), 'Cloudy at call');
  const forecastOpener = button(draft(page), 'Fetch forecast…');
  await key(forecastOpener);
  const forecast = modal(page, 'Fetch forecast');
  await expect(forecast.getByLabel('Latitude')).toBeFocused();
  await forecast.getByLabel('Latitude').fill('43.65');
  await forecast.getByLabel('Longitude').fill('-79.38');
  await key(button(forecast, 'Fetch forecast'));
  await expect(forecast.getByRole('status')).toContainText(/Weather provider is unavailable.*manual/i);
  await page.keyboard.press('Escape');
  await expect(forecastOpener).toBeFocused();
  await expect(draft(page).getByLabel('Manual weather', { exact: true })).toHaveValue('Cloudy at call');

  await command(page, 'Open Shooting Schedule');
  await key(button(schedule(page), 'Edit day'));
  const edit = modal(page, 'Edit shoot day');
  await edit.getByLabel('Day label').fill('Stage revised');
  await edit.getByLabel('General call').fill('07:00');
  await key(button(edit, 'Save'));
  await command(page, 'Open Call Sheets');
  await key(button(page.locator('.cs-shell:visible').last(), 'Stage'));
  await expect(draft(page)).toContainText('Stale day source');
  const refreshOpener = button(draft(page), 'Refresh from day…');
  await key(refreshOpener);
  const refresh = modal(page, 'Refresh from day');
  const source = refresh.getByLabel('Refresh the generated day snapshot');
  await expect(source).toBeFocused();
  await expect(refresh).toContainText('Draft · Stage');
  await expect(refresh).toContainText('Day · Stage revised');
  await expect(refresh).toContainText(/06:30.*→.*07:00/);
  await expect(refresh.getByLabel('Use the day’s general call')).not.toBeChecked();
  await button(refresh, 'Close').focus();
  await page.keyboard.press('Shift+Tab');
  await expect(button(refresh, 'Apply selected changes')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(button(refresh, 'Close')).toBeFocused();
  await page.screenshot({ path: info.outputPath('desktop-refresh.png') });
  await page.keyboard.press('Escape');
  await expect(refreshOpener).toBeFocused();
  await expect(draft(page)).toContainText('Stale day source');
  await page.keyboard.press('Enter');
  await key(button(refresh, 'Apply selected changes'));
  await expect(draft(page)).toContainText('Day source current');
  await expect(draft(page)).toContainText('06:30');
  await expect(notices).toHaveValue('Keep the west door clear.');
  await expect(draft(page).getByLabel('Manual weather', { exact: true })).toHaveValue('Cloudy at call');
  await refreshOpener.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('desktop-draft.png') });

  await expect(refreshOpener).toBeFocused();
  expect(published).toEqual([]);
});

test('390px Breakdown scene details take focus and Escape returns to the selected scene', async ({ page }, info) => {
  await shotProject(page);
  await command(page, 'Open production breakdown');
  await page.setViewportSize({ width: 390, height: 844 });
  const scene = page.getByRole('navigation', { name: 'Scenes', exact: true })
    .getByRole('button', { name: /EXT. STREET/ });
  await key(scene);
  const detail = page.getByRole('region', { name: 'Scene breakdown' });
  await expect(detail).toBeFocused();
  await expect(detail.getByRole('heading', { name: /EXT. STREET/ })).toBeInViewport();
  await page.screenshot({ path: info.outputPath('breakdown-details.png') });
  await page.keyboard.press('Escape');
  await expect(scene).toBeFocused();
});

test('390px Storyboard and Schedule modal openers survive Escape and Cancel', async ({ page }, info) => {
  await setupDay(page);
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [openerName, dialogName] of [
    ['Add shoot day', 'Add shoot day'],
    ['Choose scripts', 'Choose scripts'],
    ['Preview exports', 'Schedule exports'],
  ]) {
    const opener = button(schedule(page), openerName);
    await key(opener);
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(new RegExp(dialogName === 'Schedule exports' ? 'Export' : dialogName, 'i'));
    await expect(dialog.locator(':scope:focus, :focus')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
  }

  await key(page.getByRole('tab', { name: 'Coverage', exact: true }));
  await createShot(page, 'Frame owner');
  await key(button(page.getByRole('region', { name: 'Shot inspector' }), 'Storyboard'));
  const board = page.locator('.sb-view:visible');
  await key(button(board, 'Add blank frame'));
  const inspector = board.getByRole('region', { name: 'Frame inspector' });
  const preview = button(inspector, 'Preview');
  await key(preview);
  const previewDialog = page.getByRole('dialog', { name: /^Preview/ });
  await expect(previewDialog.locator(':scope:focus, :focus')).toHaveCount(1);
  await page.screenshot({ path: info.outputPath('storyboard-preview.png') });
  await page.keyboard.press('Escape');
  await expect(previewDialog).toHaveCount(0);
  await expect(preview).toBeFocused();
  const move = button(inspector, 'Move to shot');
  await key(move);
  const moveDialog = modal(page, 'Move frame to shot');
  await expect(moveDialog.getByRole('radio').first()).toBeFocused();
  await key(button(moveDialog, 'Cancel'));
  await expect(moveDialog).toHaveCount(0);
  await expect(move).toBeFocused();
  const pdf = button(board, 'Export PDF');
  await key(pdf);
  const pdfDialog = modal(page, 'Export storyboard PDF');
  await expect(pdfDialog.locator(':scope:focus, :focus')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(pdfDialog).toHaveCount(0);
  await expect(pdf).toBeFocused();
});

test('CS12: keyboard focus stays in Call Sheet links after revoking a row', async ({ page }, info) => {
  await setupDay(page);
  await createDraft(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await command(page, 'Toggle light/dark theme');
  const manual = button(draft(page), 'Manual weather details…');
  await key(manual);
  const weather = modal(page, 'Manual weather details');
  await expect(weather.getByLabel('Summary')).toBeFocused();
  await weather.getByLabel('Summary').fill('Fog at call');
  await key(button(weather, 'Save manual weather'));
  await expect(manual).toBeFocused();

  const publish = button(draft(page), 'Publish…');
  await key(publish);
  const confirmation = modal(page, 'Publish call sheet');
  await expect(confirmation.getByLabel('Acknowledge remaining warnings')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(publish).toBeFocused();
  await key(publish);
  await confirmation.getByLabel('Acknowledge remaining warnings').check();
  await key(button(confirmation, 'Publish release'));

  const release = page.getByRole('region', { name: /^Call sheet release/ });
  await expect(release).toContainText('Release 1');
  const archive = button(release, 'Archive release…');
  await key(archive);
  const archiveDialog = modal(page, 'Archive release');
  await expect(button(archiveDialog, 'Archive and revoke links')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(archive).toBeFocused();
  const manage = button(release, 'Manage links…');
  await key(manage);
  const links = modal(page, 'Call sheet links');
  await expect(links.getByLabel('Projection')).toBeFocused();
  await key(button(links, 'Create link'));
  const revoke = button(links, 'Revoke General link');
  await expect(revoke).toBeVisible();
  await key(revoke);
  await expect(links.getByRole('status')).toContainText('Link revoked');
  await expect(revoke).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('link-revoked.png') });
  await expect.soft(links.locator(':scope:focus, :focus')).toHaveCount(1, { timeout: 1500 });
  await page.keyboard.press('Escape');
  await expect(manage).toBeFocused();
});

test('held Document format chunk isolates typing, paste, delete and undo', async ({ page }, info) => {
  await setupDay(page);
  await createDraft(page);
  await key(button(page, 'Split right'));
  const scriptPane = page.locator('.leaf').first();
  await key(scriptPane.getByRole('tab', { name: 'Coverage', exact: true }));
  const editor = scriptPane.locator('.pm-script:visible');
  await expect(editor).toBeVisible();
  const opener = scriptPane.getByRole('button', { name: /^Script format:/ });
  const before = await editor.locator('.el').allTextContents();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate(() => navigator.clipboard.writeText('QA PASTE'));
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let requested = false;
  await page.route('**/assets/FormatEditor-*.js', async route => {
    requested = true;
    await held;
    await route.continue();
  });
  try {
    await key(opener);
    await expect.poll(() => requested).toBe(true);
    await page.screenshot({ path: info.outputPath('format-chunk-held.png') });
    await editor.evaluate(el => (el as HTMLElement).focus());
    await page.keyboard.type('QA LEAK');
    await page.keyboard.press('Control+v');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Control+z');
    expect(await editor.locator('.el').allTextContents()).toEqual(before);
    await expect(editor).not.toBeFocused();
  } finally {
    release();
  }
  await expect(modal(page, 'Document format')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(modal(page, 'Document format')).toHaveCount(0);
  await expect(opener).toBeFocused();
  expect(await editor.locator('.el').allTextContents()).toEqual(before);
  await expect(draft(page)).toContainText('No releases available.');
});

test('CS7 CS12: forecast failure keeps keyboard focus in the dialog and leaves manual weather usable', async ({ page }, info) => {
  await setupDay(page);
  await createDraft(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const opener = button(draft(page), 'Fetch forecast…');
  await key(opener);
  const forecast = modal(page, 'Fetch forecast');
  await forecast.getByLabel('Latitude').fill('43.65');
  await forecast.getByLabel('Longitude').fill('-79.38');
  let respond!: () => void;
  const response = new Promise<void>(resolve => { respond = resolve; });
  await page.route('**/callsheets/weather', async route => {
    await response;
    await route.continue();
  });
  const fetch = button(forecast, 'Fetch forecast');
  try {
    await key(fetch);
    await expect(fetch).toBeDisabled();
    await expect.soft(forecast.locator(':scope:focus, :focus')).toHaveCount(1, { timeout: 1500 });
  } finally {
    respond();
  }
  await expect(forecast.getByRole('status')).toContainText(/Weather provider is unavailable.*manual/i);
  await page.screenshot({ path: info.outputPath('forecast-failure.png') });
  await expect.soft(forecast.locator(':scope:focus, :focus')).toHaveCount(1, { timeout: 1500 });
  await page.keyboard.press('Escape');
  await expect(opener).toBeFocused();
  await typeField(draft(page).getByLabel('Manual weather', { exact: true }), 'Clear at call');
  await expect(draft(page).getByLabel('Manual weather', { exact: true })).toHaveValue('Clear at call');
  await expect(button(draft(page), 'Publish…')).toBeEnabled();
});

test('390px split Shot List relink returns to its inspector opener', async ({ page }, info) => {
  await shotProject(page);
  await createShot(page, 'Relink fixture');
  await key(button(page, 'Split right'));
  const scriptPane = page.locator('.leaf').first();
  await key(scriptPane.getByRole('tab', { name: 'Coverage', exact: true }));
  await page.setViewportSize({ width: 390, height: 844 });
  await scriptPane.locator('.pm-script:visible .el').filter({ hasText: 'A car leaves' }).click();
  const inspector = page.locator('.leaf').last().getByRole('region', { name: 'Shot inspector' });
  const opener = button(inspector, 'Relink to selection');
  await key(opener);
  const relink = modal(page, 'Relink shot');
  await expect(relink.locator(':scope:focus, :focus')).toHaveCount(1);
  await page.screenshot({ path: info.outputPath('shot-relink.png') });
  await key(button(relink, 'Cancel'));
  await expect(relink).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test('CS12: the shared production link dialog retains focus after turning off the last link', async ({ page }, info) => {
  await setupDay(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const opener = button(schedule(page), 'Manage share links');
  await key(opener);
  const links = page.getByRole('dialog', { name: /^Share:/ });
  await expect(links.getByRole('textbox', { name: 'Link label' })).toBeFocused();
  await expect(links).toContainText('No links yet.');
  await key(button(links, 'Create view-only link'));
  const turnOff = button(links, 'Turn off link');
  await key(turnOff);
  await expect(links).toContainText('No links yet.');
  await page.screenshot({ path: info.outputPath('schedule-link-revoked.png') });
  await expect.soft(links.locator(':scope:focus, :focus')).toHaveCount(1, { timeout: 1500 });
  await page.keyboard.press('Escape');
  await expect(opener).toBeFocused();
});
