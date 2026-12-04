import { expect, test, type Page } from '@playwright/test';
import { asAdmin } from './helpers';

const SCRIPT = [
  '# ACT ONE',
  '= Act one setup',
  '',
  'INT. KITCHEN - DAY',
  '= Kitchen synopsis',
  'Alice brews coffee.',
  '',
  'EXT. PORCH - DAY',
  '= Porch synopsis',
  'Rain falls.',
  '',
  '# ACT TWO',
  '= Act two turns',
  '',
  'INT. OFFICE - DAY',
  '= Office synopsis',
  'Bob answers the phone.',
  '',
  'EXT. ROOF - NIGHT',
  '= Roof synopsis',
  'Wind howls.',
  '',
  '# ACT THREE',
  '= Act three finale',
].join('\n');

async function createActScript(page: Page) {
  await asAdmin(page);
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: `Cards acts ${Date.now()}` } })
  ).json();
  const { document } = await (
    await page.request.post(`/api/projects/${project.id}/import`, {
      multipart: { file: { name: 'Acts.fountain', mimeType: 'text/plain', buffer: Buffer.from(SCRIPT) } },
    })
  ).json();
  await page.goto(`/p/${project.id}/d/${document.id}`);
  await expect(page.locator('.pm-script:visible')).toContainText('Alice brews coffee.');
  return { pid: project.id as string, docId: document.id as string };
}

type ScriptBlock = { kind: string; type?: string; runs?: { text: string }[] };

async function scriptOutline(page: Page, docId: string) {
  const { script } = await (await page.request.get(`/api/docs/${docId}/script`)).json();
  return (script.blocks as ScriptBlock[])
    .filter((b) => b.kind === 'line' && (b.type === 'section' || b.type === 'scene' || b.type === 'synopsis'))
    .map((b) => `${b.type}:${(b.runs || []).map((r) => r.text).join('')}`);
}

const INITIAL_OUTLINE = [
  'section:ACT ONE',
  'synopsis:Act one setup',
  'scene:INT. KITCHEN - DAY',
  'synopsis:Kitchen synopsis',
  'scene:EXT. PORCH - DAY',
  'synopsis:Porch synopsis',
  'section:ACT TWO',
  'synopsis:Act two turns',
  'scene:INT. OFFICE - DAY',
  'synopsis:Office synopsis',
  'scene:EXT. ROOF - NIGHT',
  'synopsis:Roof synopsis',
  'section:ACT THREE',
  'synopsis:Act three finale',
];

test('dragging cards between acts, onto act headings, to act end, and into an empty act with undo', async ({ page }) => {
  const { docId } = await createActScript(page);
  await page.getByRole('button', { name: 'Index cards', exact: true }).click();
  const cards = page.locator('.cards-grid .index-card[draggable=true]');
  await expect(cards).toHaveCount(4);
  await expect(page.locator('.cards-grid .act-row')).toHaveCount(3);
  await expect.poll(() => scriptOutline(page, docId)).toEqual(INITIAL_OUTLINE);

  const cardByLoc = (loc: string) => page.locator(`.cards-grid .index-card[aria-label*="${loc}"]`);
  const actHeading = (name: string) => page.locator('.cards-grid .act-row', { hasText: name });

  // 1. Drag a card from Act 1 onto a card in Act 2 (before EXT. ROOF - NIGHT)
  await cardByLoc('KITCHEN').dragTo(cardByLoc('ROOF'));
  const afterCardDrop = [
    'section:ACT ONE',
    'synopsis:Act one setup',
    'scene:EXT. PORCH - DAY',
    'synopsis:Porch synopsis',
    'section:ACT TWO',
    'synopsis:Act two turns',
    'scene:INT. OFFICE - DAY',
    'synopsis:Office synopsis',
    'scene:INT. KITCHEN - DAY',
    'synopsis:Kitchen synopsis',
    'scene:EXT. ROOF - NIGHT',
    'synopsis:Roof synopsis',
    'section:ACT THREE',
    'synopsis:Act three finale',
  ];
  await expect.poll(() => scriptOutline(page, docId)).toEqual(afterCardDrop);

  // 2. Drag the remaining Act 1 card onto the ACT TWO heading (first scene of Act 2)
  await cardByLoc('PORCH').dragTo(actHeading('ACT TWO'));
  const afterHeadingDrop = [
    'section:ACT ONE',
    'synopsis:Act one setup',
    'section:ACT TWO',
    'synopsis:Act two turns',
    'scene:EXT. PORCH - DAY',
    'synopsis:Porch synopsis',
    'scene:INT. OFFICE - DAY',
    'synopsis:Office synopsis',
    'scene:INT. KITCHEN - DAY',
    'synopsis:Kitchen synopsis',
    'scene:EXT. ROOF - NIGHT',
    'synopsis:Roof synopsis',
    'section:ACT THREE',
    'synopsis:Act three finale',
  ];
  await expect.poll(() => scriptOutline(page, docId)).toEqual(afterHeadingDrop);

  // 3. Drag a card into the empty Act 3 via the ACT THREE heading
  await cardByLoc('ROOF').dragTo(actHeading('ACT THREE'));
  const afterEmptyActDrop = [
    'section:ACT ONE',
    'synopsis:Act one setup',
    'section:ACT TWO',
    'synopsis:Act two turns',
    'scene:EXT. PORCH - DAY',
    'synopsis:Porch synopsis',
    'scene:INT. OFFICE - DAY',
    'synopsis:Office synopsis',
    'scene:INT. KITCHEN - DAY',
    'synopsis:Kitchen synopsis',
    'section:ACT THREE',
    'synopsis:Act three finale',
    'scene:EXT. ROOF - NIGHT',
    'synopsis:Roof synopsis',
  ];
  await expect.poll(() => scriptOutline(page, docId)).toEqual(afterEmptyActDrop);

  // 4. Drag a card back into Act 1 (now empty) via its heading, then another to End of ACT ONE
  await cardByLoc('OFFICE').dragTo(actHeading('ACT ONE'));
  await cardByLoc('KITCHEN').dragTo(page.getByLabel('Drop here to move to end of ACT ONE'));
  const afterActEndDrop = [
    'section:ACT ONE',
    'synopsis:Act one setup',
    'scene:INT. OFFICE - DAY',
    'synopsis:Office synopsis',
    'scene:INT. KITCHEN - DAY',
    'synopsis:Kitchen synopsis',
    'section:ACT TWO',
    'synopsis:Act two turns',
    'scene:EXT. PORCH - DAY',
    'synopsis:Porch synopsis',
    'section:ACT THREE',
    'synopsis:Act three finale',
    'scene:EXT. ROOF - NIGHT',
    'synopsis:Roof synopsis',
  ];
  await expect.poll(() => scriptOutline(page, docId)).toEqual(afterActEndDrop);

  // 5. Undo restores previous orders step by step in single steps
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await expect.poll(() => scriptOutline(page, docId)).toEqual(afterEmptyActDrop);
  await page.keyboard.press('Control+z');
  await expect.poll(() => scriptOutline(page, docId)).toEqual(afterHeadingDrop);
  await page.keyboard.press('Control+z');
  await expect.poll(() => scriptOutline(page, docId)).toEqual(afterCardDrop);
  await page.getByRole('button', { name: 'Undo card change' }).click();
  await expect.poll(() => scriptOutline(page, docId)).toEqual(INITIAL_OUTLINE);
});

test('touch and keyboard Move to control moves cards across acts at 390px', async ({ page, browser }, testInfo) => {
  const { pid, docId } = await createActScript(page);
  const phone = await browser.newContext({
    storageState: await page.context().storageState(),
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const p = await phone.newPage();
  await p.goto(`/p/${pid}/d/${docId}`);
  await expect(p.locator('.pm-script:visible')).toContainText('Alice brews coffee.');
  await p.getByRole('button', { name: 'Index cards', exact: true }).tap();
  const cards = p.locator('.cards-grid .index-card[draggable=true]');
  await expect(cards).toHaveCount(4);

  // Fits within 390px without horizontal overflow
  expect(await p.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const kitchenSelect = p.locator('.cards-grid .index-card[aria-label*="KITCHEN"] select.card-move');
  await expect(kitchenSelect).toBeVisible();
  const box = await kitchenSelect.boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  await p.screenshot({ path: testInfo.outputPath('phone-cards-acts.png') });

  // Move Kitchen from Act 1 into empty Act 3 using Move to…
  await kitchenSelect.selectOption({ label: 'Into ACT THREE' });
  const afterIntoAct3 = [
    'section:ACT ONE',
    'synopsis:Act one setup',
    'scene:EXT. PORCH - DAY',
    'synopsis:Porch synopsis',
    'section:ACT TWO',
    'synopsis:Act two turns',
    'scene:INT. OFFICE - DAY',
    'synopsis:Office synopsis',
    'scene:EXT. ROOF - NIGHT',
    'synopsis:Roof synopsis',
    'section:ACT THREE',
    'synopsis:Act three finale',
    'scene:INT. KITCHEN - DAY',
    'synopsis:Kitchen synopsis',
  ];
  await expect.poll(() => scriptOutline(p, docId)).toEqual(afterIntoAct3);

  // Move Roof to End of ACT ONE using Move to… via keyboard focus
  const roofSelect = p.locator('.cards-grid .index-card[aria-label*="ROOF"] select.card-move');
  await roofSelect.focus();
  await roofSelect.selectOption({ label: 'End of ACT ONE' });
  const afterEndAct1 = [
    'section:ACT ONE',
    'synopsis:Act one setup',
    'scene:EXT. PORCH - DAY',
    'synopsis:Porch synopsis',
    'scene:EXT. ROOF - NIGHT',
    'synopsis:Roof synopsis',
    'section:ACT TWO',
    'synopsis:Act two turns',
    'scene:INT. OFFICE - DAY',
    'synopsis:Office synopsis',
    'section:ACT THREE',
    'synopsis:Act three finale',
    'scene:INT. KITCHEN - DAY',
    'synopsis:Kitchen synopsis',
  ];
  await expect.poll(() => scriptOutline(p, docId)).toEqual(afterEndAct1);
  await p.screenshot({ path: testInfo.outputPath('phone-cards-after-move.png') });

  // Undo button restores step by step on phone too
  await p.getByRole('button', { name: 'Undo card change' }).tap();
  await expect.poll(() => scriptOutline(p, docId)).toEqual(afterIntoAct3);
  await p.getByRole('button', { name: 'Undo card change' }).tap();
  await expect.poll(() => scriptOutline(p, docId)).toEqual(INITIAL_OUTLINE);

  await phone.close();
});
