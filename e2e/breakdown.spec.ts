import { test, expect, type Page } from '@playwright/test';
import { asAdmin, newUserContext } from './helpers';

const SCRIPT = `INT. KITCHEN - NIGHT

Maya grabs a red umbrella and her leather jacket.

MAYA
Where are the keys?

EXT. STREET - DAY

The old man opens the umbrella. A police car speeds past.

INT. GARAGE - NIGHT

Jonas waits by the car.
`;

async function fixture(page: Page, text = SCRIPT) {
  await asAdmin(page);
  const { project } = await (await page.request.post('/api/projects', { data: { name: `Breakdown ${Date.now()}-${Math.random().toString(36).slice(2, 6)}` } })).json();
  const imp = await (await page.request.post(`/api/projects/${project.id}/import`, { multipart: { file: { name: 'Feature.fountain', mimeType: 'text/plain', buffer: Buffer.from(text) } } })).json();
  await page.goto(`/p/${project.id}/d/${imp.document.id}`);
  // builder: a script without scenes passes the count check before the editor has loaded; wait for its text too.
  if (!(text.match(/^(INT|EXT)\./gm) || []).length) await expect(page.locator('.pm-script:visible')).toContainText(text.trim().split('\n')[0].slice(0, 20));
  await expect(page.locator('.pm-script:visible .el-scene')).toHaveCount((text.match(/^(INT|EXT)\./gm) || []).length);
  return { projectId: project.id as string, docId: imp.document.id as string };
}

async function cmd(page: Page, name: string) {
  await page.keyboard.press('Control+p');
  await page.getByRole('dialog').getByRole('combobox').or(page.getByRole('dialog').getByRole('textbox')).first().fill(name);
  await page.keyboard.press('Enter');
}

/** Select a phrase in the visible script, the way a mouse drag would. */
async function select(page: Page, phrase: string, nth = 0) {
  await page.locator('.pm-script:visible').evaluate(
    (root, { phrase, nth }) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let seen = 0;
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const i = n.textContent!.indexOf(phrase);
        if (i < 0 || seen++ < nth) continue;
        (root as HTMLElement).focus();
        const r = document.createRange();
        r.setStart(n, i);
        r.setEnd(n, i + phrase.length);
        const s = getSelection()!;
        s.removeAllRanges();
        s.addRange(r);
        return;
      }
      throw new Error(`phrase not found: ${phrase}`);
    },
    { phrase, nth },
  );
}

async function tag(page: Page, phrase: string, category: string, name?: string, nth = 0) {
  await select(page, phrase, nth);
  const bubble = page.getByRole('dialog', { name: 'Breakdown tagger' });
  await expect(bubble).toBeVisible();
  if (name) await bubble.getByLabel('Element name').fill(name);
  await bubble.getByRole('button', { name: `Tag as ${category}`, exact: true }).click();
}

/** Breakdown mode is a saved preference, so it may already be on from an earlier session. */
async function breakdownMode(page: Page, want = true) {
  const on = page.getByRole('button', { name: /Breakdown mode/ });
  await page.waitForTimeout(400);
  if ((await on.isVisible()) !== want) await cmd(page, 'Toggle breakdown mode');
  await expect(on).toHaveCount(want ? 1 : 0);
  await expect(page.locator('.modal')).toHaveCount(0);
  await page.locator('.pm-script:visible').focus();
}
const openBreakdown = (page: Page) => page.keyboard.press('Control+Alt+k');
const sceneRow = (page: Page, text: string) => page.getByRole('navigation', { name: 'Scenes' }).getByRole('button').filter({ hasText: text });
const csv = async (page: Page, docId: string, kind = 'scenes.csv') => (await page.request.get(`/api/docs/${docId}/breakdown/${kind}`)).text();

test('keyboard focus enters the selected breakdown sheet and returns to that scene', async ({ page }) => {
  await fixture(page);
  await openBreakdown(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const scene = sceneRow(page, 'EXT. STREET');
  await scene.press('Enter');
  const details = page.getByRole('region', { name: 'Scene breakdown' });
  await expect(details).toBeFocused();
  await expect(details.getByRole('article', { name: 'Breakdown sheet for scene 2' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(scene).toBeFocused();
});

test('tag words in the editor: they become elements on the sheet, with a page and backlinks', async ({ page }) => {
  const { docId } = await fixture(page);
  // the tagger stays out of the way until breakdown mode is on
  await breakdownMode(page, false);
  await select(page, 'red umbrella');
  await expect(page.getByRole('dialog', { name: 'Breakdown tagger' })).toHaveCount(0);
  await breakdownMode(page);
  await tag(page, 'red umbrella', 'Props');
  await expect(page.locator('.pm-script:visible .tag')).toHaveText('red umbrella');
  await expect(page.getByText('Tagged “red umbrella” as Props: Red umbrella.')).toBeVisible();
  // other words, same element: one record, two scenes
  await tag(page, 'the umbrella', 'Props', 'Red umbrella');
  await tag(page, 'leather jacket', 'Wardrobe');
  await tag(page, 'The old man', 'Cast', 'Grandpa');
  await expect(page.locator('.pm-script:visible .tag')).toHaveCount(4);
  await expect.poll(() => csv(page, docId)).toContain('Red umbrella');
  const rows = (await csv(page, docId)).trim().split('\n');
  expect(rows[0]).toBe('Scene,Int/Ext,Location,Time,Page,Length,Synopsis,Cast,Props,Wardrobe');
  expect(rows[1]).toContain('MAYA,Red umbrella,Leather jacket');
  expect(rows[2]).toContain('GRANDPA,Red umbrella,');
  expect(await csv(page, docId, 'elements.csv')).toContain('Props,Red umbrella,1 2,2');

  await openBreakdown(page);
  const sheet = page.getByRole('article', { name: 'Breakdown sheet for scene 1' });
  await expect(sheet.getByRole('region', { name: 'Props' })).toContainText('Red umbrella');
  await expect(sheet.getByRole('region', { name: 'Wardrobe' })).toContainText('Leather jacket');
  await expect(sheet.getByRole('region', { name: 'Cast' })).toContainText('MAYA');
  await sceneRow(page, 'EXT. STREET').click();
  await expect(page.getByRole('article', { name: 'Breakdown sheet for scene 2' }).getByRole('region', { name: 'Cast' })).toContainText('GRANDPA');

  // the element's page lists every scene that links to it
  await page.getByRole('article', { name: 'Breakdown sheet for scene 2' }).getByRole('button', { name: /^Red umbrella/ }).click();
  const entity = page.locator('.entity-page:visible');
  await expect(entity.getByLabel('Element name')).toHaveValue('Red umbrella');
  const scenes = entity.getByRole('region', { name: 'Scenes in Feature' });
  await expect(scenes.getByRole('button')).toHaveText(['1. INT. KITCHEN - NIGHT', '2. EXT. STREET - DAY']);
  // the tagged cast member became a character record
  await entity.getByRole('combobox', { name: 'Status' }).selectOption('Sourced');
  await scenes.getByRole('button', { name: /EXT\. STREET/ }).click();
  await expect(page.locator('.pm-script:visible')).toBeVisible();
  await expect.poll(() => csv(page, docId, 'elements.csv')).toContain('Sourced');
  await cmd(page, 'Open characters & locations database');
  await expect(page.getByRole('textbox', { name: 'Name' }).and(page.locator('[value="GRANDPA"]'))).toHaveCount(1);
});

test('a caret in tagged words shows the element; the tag can be removed; Escape closes the tagger', async ({ page }) => {
  await fixture(page);
  await breakdownMode(page);
  await tag(page, 'police car', 'Vehicles');
  const bubble = page.getByRole('dialog', { name: 'Breakdown tagger' });
  await expect(bubble).toHaveCount(0);
  await page.locator('.pm-script:visible .tag').click();
  await expect(bubble).toContainText('Police car');
  await expect(bubble).toContainText('Vehicles');
  await bubble.getByRole('button', { name: 'Remove tag Police car' }).click();
  await expect(page.locator('.pm-script:visible .tag')).toHaveCount(0);
  // Escape dismisses it for this selection and typing goes back to the script
  await select(page, 'Jonas');
  await expect(bubble).toBeVisible();
  await bubble.getByLabel('Element name').focus();
  await page.keyboard.press('Escape');
  await expect(bubble).toHaveCount(0);
  // an empty name is refused with a message
  await select(page, 'the car');
  await bubble.getByLabel('Element name').fill('   ');
  await bubble.getByRole('button', { name: 'Tag as Props', exact: true }).click();
  await expect(page.getByText('Give the element a name.')).toBeVisible();
  await expect(page.locator('.pm-script:visible .tag')).toHaveCount(0);
  // the keyboard route: shortcut focuses the name, Enter tags with the highlighted category
  await select(page, 'Jonas');
  await page.keyboard.press('Control+Shift+g');
  await expect(bubble.getByLabel('Element name')).toBeFocused();
  await bubble.getByRole('button', { name: 'Tag as Stunts', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.pm-script:visible .tag')).toHaveText('Jonas');
});

test('elements added by hand, sheet notes, and exports', async ({ page }) => {
  const { docId } = await fixture(page);
  await openBreakdown(page);
  const sheet = page.getByRole('article', { name: 'Breakdown sheet for scene 1' });
  await expect(sheet).toContainText('MAYA');
  await sheet.getByLabel('Category of the element to add').selectOption('sfx');
  await sheet.getByLabel('Element to add to this scene').fill('Rain machine');
  await sheet.getByRole('button', { name: 'Add' }).click();
  await expect(sheet.getByRole('region', { name: 'Special Effects' })).toContainText('Rain machine');
  // adding it again changes nothing
  await sheet.getByLabel('Element to add to this scene').fill('rain MACHINE');
  await sheet.getByRole('button', { name: 'Add' }).click();
  await expect(sheet.getByRole('region', { name: 'Special Effects' }).getByRole('button', { name: /^rain machine/i })).toHaveCount(1);
  await expect(sheet.getByRole('button', { name: 'Add' })).toBeDisabled();
  await sheet.getByLabel('Notes for this scene').fill('Wet floor: non-slip mats.');
  await sheet.getByLabel('Notes for this scene').blur();
  await expect.poll(() => csv(page, docId)).toContain('Wet floor: non-slip mats.');
  expect(await csv(page, docId)).toMatch(/Special Effects.*Notes/);
  const html = await (await page.request.get(`/api/docs/${docId}/breakdown/sheets.html`)).text();
  expect(html).toContain('<li>Rain machine</li>');
  expect(html).toContain('Wet floor: non-slip mats.');
  // survives a reload, and can be removed
  await page.reload();
  await openBreakdown(page);
  await expect(sheet.getByLabel('Notes for this scene')).toHaveValue('Wet floor: non-slip mats.');
  await sheet.getByRole('button', { name: 'Remove Rain machine from this scene' }).click();
  await expect(sheet.getByRole('region', { name: 'Special Effects' })).toHaveCount(0);
  await expect.poll(() => csv(page, docId)).not.toContain('Rain machine');
  // the elements list filters by category
  await page.getByRole('button', { name: /^Elements \(/ }).click();
  await expect(page.getByRole('row').filter({ hasText: 'MAYA' })).toBeVisible();
  await page.getByLabel('Category', { exact: true }).selectOption('props');
  await expect(page.getByText('No elements in this category yet.')).toBeVisible();
});

test('editing, renumbering and deleting a scene flags its breakdown instead of breaking it', async ({ page }) => {
  const { docId } = await fixture(page);
  await openBreakdown(page);
  // scene 2 gets breakdown work: a hand-added element and a note
  await sceneRow(page, 'EXT. STREET').click();
  const sheet2 = page.getByRole('article', { name: /Breakdown sheet for scene/ });
  await sheet2.getByLabel('Element to add to this scene').fill('Traffic cones');
  await sheet2.getByRole('button', { name: 'Add' }).click();
  await sheet2.getByLabel('Notes for this scene').fill('Road closure permit.');
  await sheet2.getByLabel('Notes for this scene').blur();
  await expect(page.locator('.stale-banner')).toHaveCount(0);
  await page.waitForTimeout(1500); // the first review snapshot is taken once the sheet settles

  // edit the scene's text
  await page.getByRole('tab', { name: 'Feature' }).first().click();
  await page.locator('.pm-script:visible .el-action', { hasText: 'police car' }).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Sirens wail.');
  await openBreakdown(page);
  const banner = page.locator('.stale-banner');
  await expect(banner).toContainText('The script changed under 1 breakdown sheet');
  await expect(sceneRow(page, 'EXT. STREET').getByLabel('Script changed')).toBeVisible();
  await expect(sceneRow(page, 'INT. KITCHEN').getByLabel('Script changed')).toHaveCount(0);
  await sceneRow(page, 'EXT. STREET').click();
  await expect(sheet2.getByRole('alert')).toContainText('Scene text edited.');
  await expect(sheet2).toContainText('Traffic cones');
  await sheet2.getByRole('button', { name: 'Mark reviewed' }).click();
  await expect(banner).toHaveCount(0);

  // a new scene in front renumbers it
  await page.getByRole('tab', { name: 'Feature' }).first().click();
  await page.locator('.pm-script:visible').evaluate((root) => {
    const v = (root as HTMLElement & { inkView: { state: any; dispatch: (tr: unknown) => void } }).inkView;
    const { schema } = v.state;
    const line = (id: string, type: string, text: string) => schema.nodes.line.create({ id, type }, schema.text(text));
    v.dispatch(v.state.tr.insert(0, [line('e2e-hall', 'scene', 'INT. HALL - DAY'), line('e2e-hall-a', 'action', 'Empty.')]));
  });
  await expect(page.locator('.pm-script:visible .el-scene')).toHaveCount(4);
  await openBreakdown(page);
  await sceneRow(page, 'EXT. STREET').click();
  await expect(sheet2.getByRole('alert')).toContainText('renumbered from 2 to 3');
  await page.getByRole('button', { name: 'Mark all reviewed' }).click();
  await expect(banner).toHaveCount(0);

  // deleting the scene keeps what was added by hand, flagged, and movable
  await page.getByRole('tab', { name: 'Feature' }).first().click();
  const script = (await (await page.request.get(`/api/docs/${docId}/script`)).json()).script as { blocks: { id: string; type: string; runs: { text: string }[] }[] };
  const from = script.blocks.findIndex((b) => b.runs.some((r) => r.text.includes('EXT. STREET')));
  const to = script.blocks.findIndex((b) => b.runs.some((r) => r.text.includes('INT. GARAGE')));
  await page.locator('.pm-script:visible').evaluate(
    (root, { a, b }) => {
      const v = (root as HTMLElement & { inkView: { state: any; dispatch: (tr: unknown) => void } }).inkView;
      let start = -1;
      let end = -1;
      v.state.doc.forEach((n: { attrs: { id: string } }, pos: number) => {
        if (n.attrs.id === a) start = pos;
        if (n.attrs.id === b) end = pos;
      });
      v.dispatch(v.state.tr.delete(start, end));
    },
    { a: script.blocks[from].id, b: script.blocks[to].id },
  );
  await expect(page.locator('.pm-script:visible .el-scene')).toHaveCount(3);
  await openBreakdown(page);
  await expect(banner).toBeVisible();
  const removed = page.getByRole('navigation', { name: 'Scenes' }).getByRole('button').filter({ hasText: 'EXT. STREET - DAY' });
  await expect(removed.getByLabel('Scene deleted')).toBeVisible();
  await removed.click();
  const orphan = page.getByRole('article', { name: 'Breakdown of a deleted scene' });
  await expect(orphan.getByRole('alert')).toContainText('This scene was deleted from the script');
  await expect(orphan).toContainText('Props: Traffic cones');
  await expect(orphan).toContainText('Road closure permit.');
  await orphan.getByLabel('Move to scene').selectOption({ label: '3. INT. GARAGE - NIGHT' });
  await orphan.getByRole('button', { name: 'Move', exact: true }).click();
  await expect(removed).toHaveCount(0);
  await sceneRow(page, 'INT. GARAGE').click();
  await expect(page.getByRole('article', { name: 'Breakdown sheet for scene 3' })).toContainText('Traffic cones');
  await expect(page.getByRole('article', { name: 'Breakdown sheet for scene 3' }).getByLabel('Notes for this scene')).toHaveValue('Road closure permit.');
  await expect.poll(() => csv(page, docId)).toContain('Traffic cones');
});

test('the links panel and the graph show breakdown elements', async ({ page }) => {
  await fixture(page);
  await breakdownMode(page);
  await tag(page, 'police car', 'Vehicles');
  await cmd(page, 'Show links and backlinks');
  await page.locator('.pm-script:visible .el-action', { hasText: 'police car' }).click();
  const links = page.locator('.links-panel');
  await expect(links.locator('.links-head')).toContainText('2. EXT. STREET - DAY');
  await expect(links.getByRole('region', { name: 'Breakdown elements' })).toContainText('Police car');
  await expect(links.getByRole('region', { name: 'Locations' })).toContainText('STREET');
  await page.locator('.pm-script:visible .el-dialogue').first().click();
  await expect(links.locator('.links-head')).toContainText('1. INT. KITCHEN - NIGHT');
  await expect(links.getByRole('region', { name: 'Characters' })).toContainText('MAYA');
  await expect(links.getByRole('region', { name: 'Breakdown elements' })).toHaveCount(0);
  // the same element is a node in the graph view
  await cmd(page, 'Open graph view');
  await expect(page.locator('.graph-view:visible, svg:visible').first()).toBeVisible();
  await expect(page.locator('svg:visible text', { hasText: 'Police car' })).toHaveCount(1);
});

test('renaming an element renames it in the script tags and every sheet', async ({ page }) => {
  const { docId } = await fixture(page);
  await breakdownMode(page);
  await tag(page, 'red umbrella', 'Props');
  await tag(page, 'keys', 'Props');
  await openBreakdown(page);
  await page.getByRole('article', { name: 'Breakdown sheet for scene 1' }).getByRole('button', { name: /^Red umbrella/ }).click();
  const name = page.locator('.entity-page:visible').getByLabel('Element name');
  await name.fill('Keys');
  await name.blur();
  await expect(page.getByText('“Keys” already exists in this category.')).toBeVisible();
  await name.fill('Blue parasol');
  await name.blur();
  await expect(page.locator('.entity-page:visible').getByRole('region', { name: 'Scenes in Feature' })).toContainText('INT. KITCHEN');
  await expect.poll(() => csv(page, docId)).toContain('Blue parasol');
  expect(await csv(page, docId)).not.toContain('Red umbrella');
});

test('view-only share link: opens without an account, shows only the sheets, and can be turned off', async ({ page, browser }) => {
  const { projectId, docId } = await fixture(page);
  await openBreakdown(page);
  const sheet = page.getByRole('article', { name: 'Breakdown sheet for scene 1' });
  await sheet.getByLabel('Element to add to this scene').fill('Kettle');
  await sheet.getByRole('button', { name: 'Add' }).click();
  await sheet.getByLabel('Notes for this scene').fill('Steam on cue.');
  await sheet.getByLabel('Notes for this scene').blur();
  await page.locator('.breakdown').getByRole('button', { name: 'Share', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Link label').fill('Art department');
  await dialog.getByRole('button', { name: 'Create view-only link' }).click();
  const url = await dialog.getByLabel('Link Art department').inputValue();
  expect(url).toMatch(/\/share\/[\w-]{20,}$/);

  const anon = await browser.newContext();
  const guest = await anon.newPage();
  await guest.goto(url);
  await expect(guest.getByRole('heading', { level: 1 })).toContainText('Breakdown');
  await expect(guest.getByText(/view only/).first()).toBeVisible();
  const shared = guest.getByRole('article', { name: 'Scene 1' });
  await expect(shared).toContainText('INT. KITCHEN - NIGHT');
  await expect(shared).toContainText('Kettle');
  await expect(shared).toContainText('MAYA');
  await expect(shared).toContainText('Steam on cue.');
  await expect(guest.getByRole('article')).toHaveCount(3);
  // nothing to edit, and no way into the app
  await expect(guest.getByRole('textbox')).toHaveCount(0);
  await expect(guest.getByRole('navigation', { name: 'Ribbon' })).toHaveCount(0);
  // the payload carries the sheets, not the script's text, and the link opens nothing else
  const token = url.split('/').pop()!;
  const api = await guest.request.get(`/api/public/share/${token}`);
  expect(api.status()).toBe(200);
  expect(api.headers()['cache-control']).toBe('no-store');
  const body = await api.text();
  expect(body).not.toContain('Where are the keys');
  expect(body).not.toContain('grabs a red umbrella');
  expect((await guest.request.get(`/api/docs/${docId}/script`)).status()).toBe(401);
  expect((await guest.request.get(`/api/projects/${projectId}/share-links`)).status()).toBe(401);
  expect((await guest.request.get(`/api/docs/${docId}/breakdown/scenes.csv`)).status()).toBe(401);
  expect((await guest.request.get('/api/public/share/not-a-real-token-0000000000')).status()).toBe(404);

  // live: a later change shows on reload; turning the link off closes it
  await page.keyboard.press('Escape');
  await sheet.getByLabel('Element to add to this scene').fill('Toaster');
  await sheet.getByRole('button', { name: 'Add' }).click();
  await expect.poll(async () => (await guest.request.get(`/api/public/share/${token}`)).text()).toContain('Toaster');
  await page.locator('.breakdown').getByRole('button', { name: 'Share', exact: true }).click();
  await expect(dialog).toContainText(/[1-9]\d* views?/);
  await dialog.getByRole('button', { name: 'Turn off link' }).click();
  await expect(dialog.getByText('No links yet.')).toBeVisible();
  await guest.reload();
  await expect(guest.getByRole('alert')).toContainText('Link not available');
  expect((await guest.request.get(`/api/public/share/${token}`)).status()).toBe(404);
  await anon.close();
});

test('permissions: a read-only member sees the breakdown but cannot change it or share it', async ({ page, browser }) => {
  const { projectId, docId } = await fixture(page);
  await openBreakdown(page);
  const sheet = page.getByRole('article', { name: 'Breakdown sheet for scene 1' });
  await sheet.getByLabel('Element to add to this scene').fill('Kettle');
  await sheet.getByRole('button', { name: 'Add' }).click();
  const email = `viewer-${Date.now()}@example.com`;
  const { ctx, page: viewer } = await newUserContext(browser, 'Vera Viewer', email);
  // no access before being invited
  expect((await viewer.request.get(`/api/docs/${docId}/breakdown/scenes.csv`)).status()).toBe(403);
  expect((await page.request.post(`/api/projects/${projectId}/members`, { data: { email, role: 'viewer' } })).status()).toBe(200);
  expect((await viewer.request.post(`/api/projects/${projectId}/share-links`, { data: { kind: 'breakdown', docId } })).status()).toBe(403);
  expect((await viewer.request.get(`/api/projects/${projectId}/share-links`)).status()).toBe(403);
  expect((await viewer.request.get(`/api/docs/${docId}/breakdown/scenes.csv`)).status()).toBe(200);
  await viewer.goto(`/p/${projectId}/d/${docId}`);
  await expect(viewer.locator('.pm-script:visible .el-scene')).toHaveCount(3);
  await viewer.keyboard.press('Control+Alt+k');
  const vsheet = viewer.getByRole('article', { name: 'Breakdown sheet for scene 1' });
  await expect(vsheet).toContainText('Kettle');
  await expect(vsheet.getByLabel('Element to add to this scene')).toHaveCount(0);
  await expect(vsheet.getByRole('button', { name: /Remove Kettle/ })).toHaveCount(0);
  await expect(vsheet.getByLabel('Notes for this scene')).not.toBeEditable();
  await expect(viewer.locator('.breakdown').getByRole('button', { name: 'Share', exact: true })).toHaveCount(0);
  await expect(viewer.getByRole('button', { name: 'Tag in script' })).toHaveCount(0);
  // bad requests are refused cleanly
  expect((await page.request.post(`/api/projects/${projectId}/share-links`, { data: { kind: 'nonsense', docId } })).status()).toBe(400);
  expect((await page.request.post(`/api/projects/${projectId}/share-links`, { data: { kind: 'breakdown', docId: 'missing' } })).status()).toBe(404);
  expect((await page.request.post(`/api/projects/${projectId}/share-links`, { data: { kind: 'breakdown', docId, expiresDays: -3 } })).status()).toBe(400);
  expect((await page.request.delete(`/api/projects/${projectId}/share-links/nope`)).status()).toBe(404);
  expect((await page.request.get(`/api/docs/${docId}/breakdown/unknown.bin`)).status()).toBe(404);
  await ctx.close();
});

test('empty states: a script without scenes, and a duplicated project keeps its breakdown', async ({ page }) => {
  const { projectId, docId } = await fixture(page);
  await openBreakdown(page);
  const sheet = page.getByRole('article', { name: 'Breakdown sheet for scene 1' });
  await sheet.getByLabel('Element to add to this scene').fill('Kettle');
  await sheet.getByRole('button', { name: 'Add' }).click();
  await expect.poll(() => csv(page, docId)).toContain('Kettle');
  await page.waitForTimeout(2500); // let the project document reach storage
  const copy = (await (await page.request.post(`/api/projects/${projectId}/duplicate`)).json()).project as { id: string; documents: { id: string; kind: string; name: string }[] };
  const copied = copy.documents.find((d) => d.kind === 'script' && d.name === 'Feature')!;
  expect(copied.id).not.toBe(docId);
  await expect.poll(() => csv(page, copied.id), { timeout: 10000 }).toContain('Kettle');

  const empty = await (await page.request.post(`/api/projects/${projectId}/import`, { multipart: { file: { name: 'Loose.fountain', mimeType: 'text/plain', buffer: Buffer.from('Just a loose line, no scene heading.\n') } } })).json();
  await page.goto(`/p/${projectId}/d/${empty.document.id}`);
  await expect(page.locator('.pm-script:visible')).toBeVisible();
  await openBreakdown(page);
  await expect(page.getByText('This script has no scenes yet.')).toBeVisible();
  await expect(page.getByText('Select a scene to see its breakdown sheet.')).toBeVisible();
});
