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



test('QA10d rename undo keeps entity page usable and redo follows name', async ({page},info)=>{
 await fixture(page); await openBreakdown(page);
 await page.getByLabel('Element to add to this scene').fill('Hero kettle'); await page.getByRole('button',{name:'Add',exact:true}).click();
 await page.getByRole('article').getByRole('button',{name:/^Hero kettle/}).click();
 await page.getByLabel('Source',{exact:true}).fill('Rental'); await page.getByLabel('Source',{exact:true}).blur();
 await page.getByLabel('Element name').fill('Blue kettle'); await page.getByLabel('Element name').blur();
 await page.keyboard.press('Control+z');
 await page.screenshot({path:info.outputPath('rename-undo.png')});
 await expect(page.getByLabel('Element name')).toHaveValue('Hero kettle');
 await expect(page.getByLabel('Source',{exact:true})).toHaveValue('Rental');
 await page.keyboard.press('Control+Shift+z');await expect(page.getByLabel('Element name')).toHaveValue('Blue kettle');
});

test('QA10d split sheets unique ids and open tooltips zero axe both themes',async({page},info)=>{
 await fixture(page);await openBreakdown(page);await page.getByLabel('Element to add to this scene').fill('Hero kettle');await page.getByRole('button',{name:'Add',exact:true}).click();
 await page.getByRole('button',{name:'Split right',exact:true}).click();
 for(const theme of ['dark','light']){
 if(await page.locator('html').getAttribute('data-theme')!==theme)await cmd(page,'Toggle light/dark theme');
 await page.getByRole('article').first().getByRole('button',{name:/^Hero kettle/}).hover();
 await expect(page.getByRole('tooltip')).toBeVisible();
 await page.screenshot({path:info.outputPath(`tooltip-split-${theme}.png`)});
 const axe=await new AxeBuilder({page}).analyze();writeFileSync(info.outputPath(`tooltip-${theme}-axe.json`),JSON.stringify(axe.violations,null,2));expect.soft(axe.violations).toEqual([]);
 const duplicateIds=await page.evaluate(()=>{const ids=[...document.querySelectorAll('[id]')].map(e=>e.id);return [...new Set(ids.filter((id,i)=>ids.indexOf(id)!==i))];});expect.soft(duplicateIds,'IDs must be unique across panes').toEqual([]);
 }
});

test('QA10d long script visits every sheet then twelve renames and undo',async({page},info)=>{
 test.setTimeout(180000);
 const text=Array.from({length:110},(_,i)=>`INT. STUDIO ${i} - DAY\n\nCrew prepares the room. ${'Continuity matters for the next take. '.repeat(50)}\n`).join('\n');
 const {projectId,docId}=await fixture(page,text);const script=(await (await page.request.get(`/api/docs/${docId}/script`)).json()).script;
 script.meta.tags=Array.from({length:330},(_,i)=>({id:`load-${i}`,name:`Item ${i}`,category:'props',color:'#a371f7',element:true}));let ix=0;
 for(const block of script.blocks)if(block.type==='action')block.runs=[...Array.from({length:3},()=>{const t=script.meta.tags[ix++];return {text:t.name+' ',tags:[t.id]};}),...block.runs];
 const r=await page.request.post(`/api/projects/${projectId}/import`,{multipart:{file:{name:'Loaded.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(script))}}});expect(r.ok()).toBeTruthy();const imp=await r.json();await page.goto(`/p/${projectId}/d/${imp.document.id}`);await expect(page.locator('.pm-script:visible .tag')).toHaveCount(330);
 await openBreakdown(page);const start=Date.now();
 for(let i=0;i<110;i++){await sceneRow(page,`INT. STUDIO ${i} - DAY`).click();await expect(page.getByRole('article')).toContainText(`Item ${i*3}`);}
 const sheetsMs=Date.now()-start;await sceneRow(page,'INT. STUDIO 0 - DAY').click();await page.getByRole('article').getByRole('button',{name:'Item 0',exact:true}).click();
 const times=[];for(let i=1;i<=12;i++){const t=Date.now();await page.getByLabel('Element name').fill(`Rental kettle ${i}`);await page.getByLabel('Element name').blur();await expect(page.getByLabel('Element name')).toHaveValue(`Rental kettle ${i}`);times.push(Date.now()-t);}
 writeFileSync(info.outputPath('long-timings.json'),JSON.stringify({sheetsMs,renameMs:times}));await cmd(page,'Open graph view');await expect(page.getByRole('button',{name:'element Rental kettle 12',exact:true})).toHaveCount(1);await page.screenshot({path:info.outputPath('long-graph.png')});
});
