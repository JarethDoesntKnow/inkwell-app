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



test('QA9d database edits override existing element fields',async({page},info)=>{
 await fixture(page); await openBreakdown(page);
 await page.getByLabel('Element to add to this scene').fill('Hero kettle');await page.getByRole('button',{name:'Add',exact:true}).click();
 await page.getByRole('button',{name:/^Elements \(/}).click();
 await page.locator('input[aria-label="Source of Hero kettle"]:visible').fill('First rental');await page.locator('input[aria-label="Source of Hero kettle"]:visible').blur();
 await cmd(page,'Open characters & locations database');await page.getByRole('button',{name:'Props & elements',exact:true}).click();
 await expect(page.locator('input[aria-label="Source of Hero kettle"]:visible')).toHaveValue('First rental');
 await page.locator('input[aria-label="Source of Hero kettle"]:visible').fill('Second rental');await page.locator('input[aria-label="Source of Hero kettle"]:visible').blur();
 await openBreakdown(page);await page.getByRole('button',{name:/^Elements \(/}).click();
 await expect(page.locator('input[aria-label="Source of Hero kettle"]:visible')).toHaveValue('Second rental');
});

test('QA9d database elements strict accessibility theme mobile matrix',async({page},info)=>{
 await fixture(page);await openBreakdown(page);await page.getByLabel('Element to add to this scene').fill('Hero kettle');await page.getByRole('button',{name:'Add',exact:true}).click();
 await cmd(page,'Open characters & locations database');await page.getByRole('button',{name:'Props & elements',exact:true}).click();
 for(const width of [1400,390])for(const theme of ['dark','light']){
 await page.setViewportSize({width,height:900});if(await page.locator('html').getAttribute('data-theme')!==theme)await cmd(page,'Toggle light/dark theme');
 await expect(page.locator('html')).toHaveAttribute('data-theme',theme);await page.waitForTimeout(300);
 await page.screenshot({path:info.outputPath(`database-${width}-${theme}.png`),fullPage:true});
 const result=await new AxeBuilder({page}).analyze();writeFileSync(info.outputPath(`database-${width}-${theme}-axe.json`),JSON.stringify(result.violations,null,2));expect.soft(result.violations).toEqual([]);
 }
});

test('QA9d split pane strict accessibility and width matrix',async({page},info)=>{
 await fixture(page);await openBreakdown(page);await page.getByLabel('Notes for this scene').fill('Continuity');await page.getByRole('button',{name:'Split right',exact:true}).click();
 await expect(page.locator('.breakdown:visible')).toHaveCount(2);
 for(const width of [1400,900,390])for(const theme of ['dark','light']){
 await page.setViewportSize({width,height:900});if(await page.locator('html').getAttribute('data-theme')!==theme)await cmd(page,'Toggle light/dark theme');
 await expect(page.locator('html')).toHaveAttribute('data-theme',theme);await page.waitForTimeout(300);
 await page.screenshot({path:info.outputPath(`split-${width}-${theme}.png`),fullPage:true});
 const result=await new AxeBuilder({page}).analyze();writeFileSync(info.outputPath(`split-${width}-${theme}-axe.json`),JSON.stringify(result.violations,null,2));expect.soft(result.violations).toEqual([]);
 for(const sheet of await page.locator('.breakdown-sheet').all())expect.soft((await sheet.boundingBox())!.width).toBeGreaterThanOrEqual(200);
 }
});

test('QA9d twelve sequential renames retain field and one graph node',async({page},info)=>{
 await fixture(page);await openBreakdown(page);await page.getByLabel('Element to add to this scene').fill('Hero kettle');await page.getByRole('button',{name:'Add',exact:true}).click();
 await page.getByRole('article').getByRole('button',{name:/^Hero kettle/}).click();await page.getByLabel('Source',{exact:true}).fill('Rental');await page.getByLabel('Source',{exact:true}).blur();
 const timings=[];for(let i=1;i<=12;i++){const start=Date.now();await page.getByLabel('Element name').fill(`Kettle revision ${i}`);await page.getByLabel('Element name').blur();await expect(page.getByLabel('Element name')).toHaveValue(`Kettle revision ${i}`);timings.push(Date.now()-start);}
 await expect(page.getByLabel('Source',{exact:true})).toHaveValue('Rental');await cmd(page,'Open graph view');await expect(page.getByRole('button',{name:'element Kettle revision 12',exact:true})).toHaveCount(1);await expect(page.getByRole('button',{name:'element Hero kettle',exact:true})).toHaveCount(0);writeFileSync(info.outputPath('rename-timings.json'),JSON.stringify(timings));
});

for(const direction of ['left','right','top','bottom'])test(`QA9d drag split ${direction} preserves breakdown`,async({page},info)=>{
 await fixture(page);await openBreakdown(page);await page.getByLabel('Notes for this scene').fill('Split continuity');
 await page.getByRole('button',{name:'Split right',exact:true}).click();
 const tab=page.locator('.leaf').last().getByRole('tab',{name:/Breakdown: Feature/});
 const target=page.locator('.leaf').first();
 await tab.dispatchEvent('dragstart');await target.dispatchEvent('dragenter');await target.locator(`.drop-zone.${direction}`).dispatchEvent('drop');
 await expect(page.locator('.breakdown:visible')).toHaveCount(2);await expect(page.getByLabel('Notes for this scene').first()).toHaveValue('Split continuity');await expect(page.getByLabel('Notes for this scene').last()).toHaveValue('Split continuity');
 await page.screenshot({path:info.outputPath(`split-${direction}.png`)});
 const a=await page.locator('.breakdown:visible').first().boundingBox(),b=await page.locator('.breakdown:visible').last().boundingBox();
 if(direction==='left'||direction==='right')expect(Math.abs(a!.x-b!.x)).toBeGreaterThan(100);else expect(Math.abs(a!.y-b!.y)).toBeGreaterThan(100);
});

test('QA9d entity split command retains selected entity',async({page},info)=>{
 await fixture(page);await openBreakdown(page);await page.getByLabel('Element to add to this scene').fill('Hero kettle');await page.getByRole('button',{name:'Add',exact:true}).click();await page.getByRole('article').getByRole('button',{name:/^Hero kettle/}).click();
 await cmd(page,'Split current tab to the right');
 await page.screenshot({path:info.outputPath('entity-split.png')});await expect(page.getByLabel('Element name')).toHaveCount(2);
});

test('QA9d every production view narrow split both themes zero axe',async({browser},info)=>{
 test.setTimeout(300000);
 for(const view of ['sheets','elements','entity','graph','database']){
 const context=await browser.newContext();const page=await context.newPage();
 await page.setViewportSize({width:1200,height:900});await fixture(page);await openBreakdown(page);await page.getByLabel('Element to add to this scene').fill('Hero kettle');await page.getByRole('button',{name:'Add',exact:true}).click();
 if(view==='entity')await page.getByRole('article').getByRole('button',{name:/^Hero kettle/}).click();
 if(view==='graph')await cmd(page,'Open graph view');if(view==='database')await cmd(page,'Open characters & locations database');
 await cmd(page,'Split current tab to the right');
 if(view==='elements')for(const b of await page.getByRole('button',{name:/^Elements \(/}).all())await b.click();
 if(view==='database')for(const b of await page.getByRole('button',{name:'Props & elements',exact:true}).all())await b.click();
 for(const theme of ['dark','light']){
 if(await page.locator('html').getAttribute('data-theme')!==theme)await cmd(page,'Toggle light/dark theme');
 await expect(page.locator('html')).toHaveAttribute('data-theme',theme);await page.waitForTimeout(300);
 await page.screenshot({path:info.outputPath(`narrow-${view}-${theme}.png`),fullPage:true});const result=await new AxeBuilder({page}).analyze();writeFileSync(info.outputPath(`narrow-${view}-${theme}-axe.json`),JSON.stringify(result.violations,null,2));expect.soft(result.violations,`${view} ${theme}`).toEqual([]);
 }
 await context.close();
 }
});
