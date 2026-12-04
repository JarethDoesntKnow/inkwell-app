import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { writeFileSync } from 'node:fs';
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
  await page.locator('.pm-script:visible .el').filter({hasText:phrase}).nth(nth).scrollIntoViewIfNeeded();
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





for(const direction of ['left','right','top','bottom'])test(`QA13d ${direction} divider keyboard mouse limits and axe`,async({page},info)=>{
 await fixture(page);await openBreakdown(page);await page.getByLabel('Notes for this scene').fill('Continuity survives resizing');
 await page.getByRole('button',{name:'Split right',exact:true}).click();
 const tab=page.locator('.leaf').last().getByRole('tab',{name:/Breakdown: Feature/});const target=page.locator('.leaf').first();
 await tab.dispatchEvent('dragstart');await target.dispatchEvent('dragenter');await target.locator(`.drop-zone.${direction}`).dispatchEvent('drop');
 const divider=page.getByRole('separator',{name:'Resize panes'});const horizontal=direction==='top'||direction==='bottom';
 await expect(divider).toHaveAttribute('aria-orientation',horizontal?'horizontal':'vertical');
 await page.getByLabel('Notes for this scene').first().focus();
 for(let i=0;i<100 && !(await divider.evaluate(el=>el===document.activeElement));i++)await page.keyboard.press('Tab');
 await expect(divider).toBeFocused();
 const before=Number(await divider.getAttribute('aria-valuenow'));
 await page.keyboard.press(horizontal?'ArrowDown':'ArrowRight');await expect(divider).toHaveAttribute('aria-valuenow',String(before+2));
 await page.keyboard.press(horizontal?'ArrowUp':'ArrowLeft');await expect(divider).toHaveAttribute('aria-valuenow',String(before));
 for(let i=0;i<60;i++)await page.keyboard.press(horizontal?'ArrowUp':'ArrowLeft');
 await expect(divider).toHaveAttribute('aria-valuenow','10');
 for(let i=0;i<20;i++)await page.keyboard.press(horizontal?'ArrowDown':'ArrowRight');
 const rect=(await divider.boundingBox())!;await page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2);await page.mouse.down();await page.mouse.move(rect.x+rect.width/2+(horizontal?0:80),rect.y+rect.height/2+(horizontal?80:0));await page.mouse.up();
 expect(Number(await divider.getAttribute('aria-valuenow'))).toBeGreaterThan(50);
 for(const theme of ['dark','light']){
 if(await page.locator('html').getAttribute('data-theme')!==theme)await cmd(page,'Toggle light/dark theme');await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
 await page.screenshot({path:info.outputPath(`resized-${direction}-${theme}.png`)});
 expect((await new AxeBuilder({page}).analyze()).violations).toEqual([]);
 }
 for(const notes of await page.getByLabel('Notes for this scene').all())await expect(notes).toHaveValue('Continuity survives resizing');
});

for(const theme of ['dark','light'] as const)test(`QA13d unavailable crew link guidance zero axe ${theme}`,async({page},info)=>{
 await page.emulateMedia({colorScheme:theme});await page.goto('/share/qa13d-missing-token');
 await expect(page.getByRole('heading',{name:'Link not available'})).toBeVisible();
 await expect(page.getByRole('alert')).toContainText('Ask the person who sent it for a new link.');
 for(const width of [1400,390]){
 await page.setViewportSize({width,height:900});await page.screenshot({path:info.outputPath(`unavailable-${width}-${theme}.png`)});
 const axe=await new AxeBuilder({page}).analyze();writeFileSync(info.outputPath(`unavailable-${width}-${theme}-axe.json`),JSON.stringify(axe.violations,null,2));expect.soft(axe.violations).toEqual([]);
 }
});
