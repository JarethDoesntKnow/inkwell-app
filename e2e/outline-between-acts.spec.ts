import { expect, test, type Locator, type Page } from '@playwright/test';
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
  '',
  'INT. LIVING ROOM - DAY',
  '= Living room synopsis',
  'Everyone exhales.',
].join('\n');

async function createActScript(page: Page) {
  await asAdmin(page);
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: `Outline acts ${Date.now()}` } })
  ).json();
  const { document } = await (
    await page.request.post(`/api/projects/${project.id}/import`, {
      multipart: { file: { name: 'OutlineActs.fountain', mimeType: 'text/plain', buffer: Buffer.from(SCRIPT) } },
    })
  ).json();
  await page.goto(`/p/${project.id}/d/${document.id}`);
  await expect(page.locator('.pm-script:visible')).toContainText('Alice brews coffee.');
  // Ensure the Outline panel is visible in the right sidebar
  const outlineTree = page.getByRole('tree', { name: 'Outline' });
  if (!(await outlineTree.isVisible())) {
    await page.getByRole('button', { name: 'Outline', exact: true }).click();
  }
  await expect(outlineTree).toBeVisible();
  return { pid: project.id as string, docId: document.id as string };
}

type ScriptBlock = { kind: string; type?: string; runs?: { text: string }[] };

async function scriptOutline(page: Page, docId: string) {
  const { script } = await (await page.request.get(`/api/docs/${docId}/script`)).json();
  return (script.blocks as ScriptBlock[])
    .filter((b) => b.kind === 'line' && (b.type === 'section' || b.type === 'scene' || b.type === 'synopsis'))
    .map((b) => `${b.type}:${(b.runs || []).map((r) => r.text).join('')}`);
}

async function dragToEdge(source: Locator, target: Locator, edge: 'top' | 'bottom' | 'center') {
  const box = await target.boundingBox();
  if (!box) throw new Error('Target bounding box missing');
  const y = edge === 'top' ? Math.max(2, Math.floor(box.height * 0.2)) : edge === 'bottom' ? Math.max(2, Math.floor(box.height * 0.85)) : Math.floor(box.height * 0.5);
  await source.dragTo(target, { targetPosition: { x: Math.floor(box.width * 0.5), y } });
}

test('dragging scenes between acts in the Outline sidebar (before/after scene, act heading, collapsed act, empty act, end of outline, and undo)', async ({ page }) => {
  const { docId } = await createActScript(page);
  const tree = page.getByRole('tree', { name: 'Outline' });
  const sceneRow = (loc: string) => tree.locator('.outline-item[role="treeitem"]', { hasText: loc });
  const actRow = (name: string) => tree.locator('.outline-item.section', { hasText: name });

  await expect(tree.locator('.outline-item[role="treeitem"]')).toHaveCount(5);

  // 1. Drag OFFICE (Act Two) to the bottom half of PORCH (last scene of Act One) -> lands at end of Act One before ACT TWO
  await dragToEdge(sceneRow('OFFICE'), sceneRow('PORCH'), 'bottom');
  const afterDropAtEndOfActOne = [
    'section:ACT ONE',
    'synopsis:Act one setup',
    'scene:INT. KITCHEN - DAY',
    'synopsis:Kitchen synopsis',
    'scene:EXT. PORCH - DAY',
    'synopsis:Porch synopsis',
    'scene:INT. OFFICE - DAY',
    'synopsis:Office synopsis',
    'section:ACT TWO',
    'synopsis:Act two turns',
    'scene:EXT. ROOF - NIGHT',
    'synopsis:Roof synopsis',
    'section:ACT THREE',
    'synopsis:Act three finale',
    'scene:INT. LIVING ROOM - DAY',
    'synopsis:Living room synopsis',
  ];
  await expect.poll(() => scriptOutline(page, docId)).toEqual(afterDropAtEndOfActOne);

  // 2. Drag ROOF (Act Two) to the top half of KITCHEN (first scene of Act One) -> lands before KITCHEN in Act One
  await dragToEdge(sceneRow('ROOF'), sceneRow('KITCHEN'), 'top');
  const afterDropTopOfActOne = [
    'section:ACT ONE',
    'synopsis:Act one setup',
    'scene:EXT. ROOF - NIGHT',
    'synopsis:Roof synopsis',
    'scene:INT. KITCHEN - DAY',
    'synopsis:Kitchen synopsis',
    'scene:EXT. PORCH - DAY',
    'synopsis:Porch synopsis',
    'scene:INT. OFFICE - DAY',
    'synopsis:Office synopsis',
    'section:ACT TWO',
    'synopsis:Act two turns',
    'section:ACT THREE',
    'synopsis:Act three finale',
    'scene:INT. LIVING ROOM - DAY',
    'synopsis:Living room synopsis',
  ];
  await expect.poll(() => scriptOutline(page, docId)).toEqual(afterDropTopOfActOne);

  // 3. Drag KITCHEN onto the ACT THREE heading -> lands at start of Act Three (before LIVING ROOM)
  await dragToEdge(sceneRow('KITCHEN'), actRow('ACT THREE'), 'center');
  const afterDropOnActThree = [
    'section:ACT ONE',
    'synopsis:Act one setup',
    'scene:EXT. ROOF - NIGHT',
    'synopsis:Roof synopsis',
    'scene:EXT. PORCH - DAY',
    'synopsis:Porch synopsis',
    'scene:INT. OFFICE - DAY',
    'synopsis:Office synopsis',
    'section:ACT TWO',
    'synopsis:Act two turns',
    'section:ACT THREE',
    'synopsis:Act three finale',
    'scene:INT. KITCHEN - DAY',
    'synopsis:Kitchen synopsis',
    'scene:INT. LIVING ROOM - DAY',
    'synopsis:Living room synopsis',
  ];
  await expect.poll(() => scriptOutline(page, docId)).toEqual(afterDropOnActThree);

  // 4. Collapse ACT TWO (currently empty) and drag PORCH onto the collapsed ACT TWO heading -> moves into ACT TWO
  await actRow('ACT TWO').locator('.twisty').click();
  await dragToEdge(sceneRow('PORCH'), actRow('ACT TWO'), 'center');
  const afterDropOnCollapsedActTwo = [
    'section:ACT ONE',
    'synopsis:Act one setup',
    'scene:EXT. ROOF - NIGHT',
    'synopsis:Roof synopsis',
    'scene:INT. OFFICE - DAY',
    'synopsis:Office synopsis',
    'section:ACT TWO',
    'synopsis:Act two turns',
    'scene:EXT. PORCH - DAY',
    'synopsis:Porch synopsis',
    'section:ACT THREE',
    'synopsis:Act three finale',
    'scene:INT. KITCHEN - DAY',
    'synopsis:Kitchen synopsis',
    'scene:INT. LIVING ROOM - DAY',
    'synopsis:Living room synopsis',
  ];
  await expect.poll(() => scriptOutline(page, docId)).toEqual(afterDropOnCollapsedActTwo);
  // Expand ACT TWO again to verify PORCH renders inside it
  await actRow('ACT TWO').locator('.twisty').click();
  await expect(sceneRow('PORCH')).toBeVisible();

  // 5. Add an empty ACT FOUR via "+ Act" and drag OFFICE into it via the ACT FOUR heading
  await page.getByRole('button', { name: 'Act', exact: true }).click();
  await expect(actRow('ACT FOUR')).toBeVisible();
  await dragToEdge(sceneRow('OFFICE'), actRow('ACT FOUR'), 'center');
  const afterDropOnActFour = [
    'section:ACT ONE',
    'synopsis:Act one setup',
    'scene:EXT. ROOF - NIGHT',
    'synopsis:Roof synopsis',
    'section:ACT TWO',
    'synopsis:Act two turns',
    'scene:EXT. PORCH - DAY',
    'synopsis:Porch synopsis',
    'section:ACT THREE',
    'synopsis:Act three finale',
    'scene:INT. KITCHEN - DAY',
    'synopsis:Kitchen synopsis',
    'scene:INT. LIVING ROOM - DAY',
    'synopsis:Living room synopsis',
    'section:ACT FOUR',
    'scene:INT. OFFICE - DAY',
    'synopsis:Office synopsis',
  ];
  await expect.poll(() => scriptOutline(page, docId)).toEqual(afterDropOnActFour);

  // 6. Drag ROOF into the trailing end-of-outline drop zone below ACT FOUR -> moves to very end of script
  const endZone = tree.locator('[data-outline-end="true"]');
  await expect(endZone).toBeVisible();
  await dragToEdge(sceneRow('ROOF'), endZone, 'top');
  const afterDropAtEnd = [
    'section:ACT ONE',
    'synopsis:Act one setup',
    'section:ACT TWO',
    'synopsis:Act two turns',
    'scene:EXT. PORCH - DAY',
    'synopsis:Porch synopsis',
    'section:ACT THREE',
    'synopsis:Act three finale',
    'scene:INT. KITCHEN - DAY',
    'synopsis:Kitchen synopsis',
    'scene:INT. LIVING ROOM - DAY',
    'synopsis:Living room synopsis',
    'section:ACT FOUR',
    'scene:INT. OFFICE - DAY',
    'synopsis:Office synopsis',
    'scene:EXT. ROOF - NIGHT',
    'synopsis:Roof synopsis',
  ];
  await expect.poll(() => scriptOutline(page, docId)).toEqual(afterDropAtEnd);

  // 7. Undo via Ctrl+Z restores the previous cross-act move cleanly
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => scriptOutline(page, docId)).toEqual(afterDropOnActFour);

  // Verify the live Script Editor reflects the exact scene headings
  const editorText = await page.locator('.pm-script:visible').innerText();
  expect(editorText.indexOf('EXT. ROOF - NIGHT')).toBeLessThan(editorText.indexOf('ACT TWO'));
  expect(editorText.indexOf('ACT FOUR')).toBeLessThan(editorText.indexOf('INT. OFFICE - DAY'));
});
