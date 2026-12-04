import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { shotProject } from './fixtures/shots';
import { newUserContext } from './helpers';

const script = `# ACT ONE

INT. KITCHEN - DAY
= Kitchen synopsis
Alice brews coffee during a private action.

# ACT TWO

EXT. ROOF - NIGHT
= Roof synopsis
Wind howls.
`;

async function sceneOrder(page: Page, docId: string) {
  const response = await page.request.get('/api/docs/' + docId + '/script');
  expect(response.ok()).toBe(true);
  const { script } = await response.json();
  return script.blocks
    .filter((block: { type?: string }) => block.type === 'scene')
    .map((block: { id: string }) => block.id);
}

async function createBoard(page: Page, name: string) {
  await page.getByRole('button', { name: 'Command palette (Ctrl/Cmd+P)', exact: true }).click();
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByRole('combobox').fill('New mood board');
  await palette.getByRole('option').filter({ hasText: 'New mood board' }).first().click();
  const create = page.getByRole('dialog', { name: 'New mood board' });
  await create.getByLabel('Board name').fill(name);
  await create.getByRole('button', { name: 'Create mood board' }).click();

}

test('a linked scene keeps its identity across the synopsis toggle, cross-act move and undo', async ({ page }, info) => {
  const { docId } = await shotProject(page, script);
  const initial = await sceneOrder(page, docId);
  expect(initial).toHaveLength(2);

  await createBoard(page, 'Kitchen references');
  const board = page.locator('.mb-workspace:visible');
  const details = board.locator('.mb-board-details');
  await board.getByRole('button', { name: 'Link entity', exact: true }).click();
  const link = page.getByRole('dialog', { name: 'Link entity' });
  const option = link.getByRole('option', { name: /^scene · .*KITCHEN/ });
  await expect(option).toBeAttached();
  await link.getByRole('combobox').selectOption((await option.getAttribute('value'))!);
  await link.getByRole('button', { name: 'Link entity' }).click();
  await details.locator('summary').click();
  const linkedScene = details.locator('.mb-targets > li');
  await expect(linkedScene).toContainText('KITCHEN');
  await expect(linkedScene).not.toContainText(/Needs review|Source removed/);

  const boardTab = page.getByRole('tab').filter({ hasText: 'Kitchen references' });
  const scriptTab = page.getByRole('tab', { name: 'Coverage', exact: true });
  await scriptTab.click();
  const toggle = page.getByRole('button', { name: 'Synopses', exact: true });
  if (await toggle.getAttribute('aria-pressed') === 'false') await toggle.click();
  await expect(page.locator('.pm-script:visible .el-synopsis').first()).toBeVisible();
  await toggle.click();
  await expect(page.locator('.pm-script:visible .el-synopsis').first()).toBeHidden();
  await boardTab.click();
  if (await details.getAttribute('open') === null) await details.locator('summary').click();
  await expect(linkedScene).toContainText('KITCHEN');
  await expect(linkedScene).not.toContainText(/Needs review|Source removed/);

  await scriptTab.click();
  await page.getByRole('button', { name: 'Index cards', exact: true }).click();
  const kitchen = page.locator('.cards-grid .index-card[aria-label*="KITCHEN"]');
  await kitchen.locator('select.card-move').selectOption({ label: 'End of ACT TWO' });
  await expect.poll(() => sceneOrder(page, docId)).toEqual([...initial].reverse());

  await boardTab.click();
  if (await details.getAttribute('open') === null) await details.locator('summary').click();
  await expect(linkedScene).toContainText('KITCHEN');
  await expect(linkedScene).toContainText(/Needs review.*renumbered/);
  await expect(linkedScene).not.toContainText('Source removed');
  await page.screenshot({ path: info.outputPath('linked-scene-after-move.png') });

  await page.getByRole('tab', { name: 'Cards: Coverage', exact: true }).click();
  await page.getByRole('button', { name: 'Undo card change' }).click();
  await expect.poll(() => sceneOrder(page, docId)).toEqual(initial);
  await boardTab.click();
  if (await details.getAttribute('open') === null) await details.locator('summary').click();
  await expect(linkedScene).toContainText('KITCHEN');
  await expect(linkedScene).not.toContainText(/Needs review|Source removed/);
  await page.screenshot({ path: info.outputPath('linked-scene-after-undo.png') });
});

test('a peer’s image-only edit remains discoverable after the author undoes card creation', async ({ page, browser }, info) => {
  const { projectId, docId } = await shotProject(page);
  await createBoard(page, 'Shared references');
  const ownerBoard = page.locator('.mb-workspace:visible');
  const invite = await page.request.post('/api/projects/' + projectId + '/invites', { data: { role: 'editor' } });
  expect(invite.ok()).toBe(true);
  const { token } = await invite.json();
  const editor = await newUserContext(browser, 'Reference editor', 'qa7r2a-' + Date.now() + '@example.com');
  let releaseUpload!: () => void;
  let markStarted!: () => void;
  const requested = new Promise<void>(resolve => { markStarted = resolve; });
  const held = new Promise<void>(resolve => { releaseUpload = resolve; });
  const png = async (name: string, background: string) => ({
    name, mimeType: 'image/png',
    buffer: await sharp({ create: { width: 20, height: 10, channels: 3, background } }).png().toBuffer(),
  });
  try {
    const accepted = await editor.page.request.post('/api/invites/' + token + '/accept');
    expect(accepted.ok()).toBe(true);
    await editor.page.goto('/p/' + projectId + '/d/' + docId);
    await editor.page.getByRole('tab', { name: 'Mood Boards', exact: true }).click();
    await editor.page.getByRole('button', { name: 'Shared references', exact: true }).click();
    const peerBoard = editor.page.locator('.mb-workspace:visible');

    await page.route('**/production-media', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      const response = await route.fetch();
      markStarted();
      await held;
      await route.fulfill({ response });
    });
    await ownerBoard.getByLabel('Choose board images').setInputFiles(await png('Shared photo.png', 'red'));
    await requested;
    await peerBoard.getByRole('button', { name: 'Details for Shared photo' }).click();
    await peerBoard.getByLabel('Choose replacement image').setInputFiles(await png('Replacement.png', 'blue'));
    await expect(peerBoard.locator('.mb-preview img[src^="/api/"]')).toHaveCount(1);
    releaseUpload();
    // builder: The concurrent upload now attaches. Wait for the upload's undo step to be recorded.
    await expect(ownerBoard.getByText('Images queued for upload')).toHaveCount(0);

    // builder: Undo the completed local upload first, then undo the card's creation.
    await ownerBoard.getByRole('button', { name: 'Details for Shared photo' }).press('Control+z');
    await ownerBoard.getByRole('button', { name: 'Details for Shared photo' }).press('Control+z');
    await expect(peerBoard.getByRole('button', { name: 'Details for Shared photo' })).toHaveCount(0);
    await ownerBoard.getByRole('button', { name: 'All mood boards' }).click();
    await page.screenshot({ path: info.outputPath('missing-peer-image-recovery.png') });
    await expect(ownerBoard.getByText(/Cards needing board recovery/)).toBeVisible();
  } finally {
    releaseUpload();
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await editor.ctx.close();
  }
});
