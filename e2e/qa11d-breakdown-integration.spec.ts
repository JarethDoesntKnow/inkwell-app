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




test('QA11d reused creation name keeps two identities across entity graph database exports and crew',async({page,browser},info)=>{
 const {docId}=await fixture(page);await openBreakdown(page);
 await page.getByLabel('Element to add to this scene').fill('Alpha');await page.getByRole('button',{name:'Add',exact:true}).click();
 await page.getByRole('article').getByRole('button',{name:'Alpha',exact:true}).click();
 await page.locator('.entity-page:visible').getByLabel('Source',{exact:true}).fill('Original rental');await page.locator('.entity-page:visible').getByLabel('Source',{exact:true}).blur();
 await page.getByLabel('Element name').fill('Bravo');await page.getByLabel('Element name').blur();
 await openBreakdown(page);await page.getByLabel('Element to add to this scene').fill('Alpha');await page.getByRole('button',{name:'Add',exact:true}).click();
 await expect(page.getByRole('article').getByRole('button',{name:'Alpha',exact:true})).toBeVisible();
 await expect(page.getByRole('article').getByRole('button',{name:'Bravo',exact:true})).toBeVisible();
 await page.getByRole('article').getByRole('button',{name:'Alpha',exact:true}).click();await expect(page.locator('.entity-page:visible').getByLabel('Source',{exact:true})).toHaveValue('');
 await page.locator('.entity-page:visible').getByLabel('Source',{exact:true}).fill('New rental');await page.locator('.entity-page:visible').getByLabel('Source',{exact:true}).blur();
 await cmd(page,'Open characters & locations database');await page.getByRole('button',{name:'Props & elements',exact:true}).click();
 await expect(page.getByLabel('Source of Alpha',{exact:true})).toHaveValue('New rental');await expect(page.getByLabel('Source of Bravo',{exact:true})).toHaveValue('Original rental');
 await cmd(page,'Open graph view');for(const name of ['Alpha','Bravo'])await expect(page.getByRole('button',{name:`element ${name}`,exact:true})).toHaveCount(1);
 const elements=await csv(page,docId,'elements.csv');expect(elements).toContain('Original rental');expect(elements).toContain('New rental');
 await openBreakdown(page);await page.locator('.breakdown').getByRole('button',{name:'Share',exact:true}).click();await page.getByLabel('Link label').fill('Identity crew');await page.getByRole('button',{name:'Create view-only link'}).click();const url=await page.getByLabel('Link Identity crew').inputValue();
 const ctx=await browser.newContext();const guest=await ctx.newPage();await guest.goto(url);await expect(guest.getByRole('article').first()).toContainText('Alpha');await expect(guest.getByRole('article').first()).toContainText('Bravo');await guest.screenshot({path:info.outputPath('identity-shared.png')});await ctx.close();
});

test('QA11d entity duplicate panes rename undo redo keeps both records live zero axe',async({page},info)=>{
 await fixture(page);await openBreakdown(page);await page.getByLabel('Element to add to this scene').fill('Hero kettle');await page.getByRole('button',{name:'Add',exact:true}).click();await page.getByRole('article').getByRole('button',{name:'Hero kettle',exact:true}).click();await cmd(page,'Split current tab to the right');
 await page.getByLabel('Element name').last().fill('Renamed kettle');await page.getByLabel('Element name').last().blur();
 for(const input of await page.getByLabel('Element name').all())await expect(input).toHaveValue('Renamed kettle');
 await page.keyboard.press('Control+z');for(const input of await page.getByLabel('Element name').all())await expect(input).toHaveValue('Hero kettle');
 await page.keyboard.press('Control+Shift+z');for(const input of await page.getByLabel('Element name').all())await expect(input).toHaveValue('Renamed kettle');
 for(const width of [1400,390])for(const theme of ['dark','light']){
 await page.setViewportSize({width,height:900});if(await page.locator('html').getAttribute('data-theme')!==theme)await cmd(page,'Toggle light/dark theme');await page.screenshot({path:info.outputPath(`entity-identity-${width}-${theme}.png`)});
 const a=await new AxeBuilder({page}).analyze();writeFileSync(info.outputPath(`entity-${width}-${theme}-axe.json`),JSON.stringify(a.violations,null,2));expect.soft(a.violations).toEqual([]);
 }
});

test('QA11d tagger projects current identity name after rename and opens matching record',async({page},info)=>{
 await fixture(page);await breakdownMode(page);await tag(page,'red umbrella','Props');await openBreakdown(page);await page.getByRole('article').getByRole('button',{name:'Red umbrella',exact:true}).click();
 await page.getByLabel('Element name').fill('Rain cover');await page.getByLabel('Element name').blur();await page.locator('.entity-page:visible').getByLabel('Source',{exact:true}).fill('Hero rental');await page.locator('.entity-page:visible').getByLabel('Source',{exact:true}).blur();
 await page.getByRole('tab',{name:'Feature',exact:true}).click();await select(page,'red umbrella');await page.keyboard.press('Control+Shift+g');
 const bubble=page.getByRole('dialog',{name:'Breakdown tagger'});await expect(bubble).toBeVisible();await page.screenshot({path:info.outputPath('renamed-tagger.png')});
 await expect.soft(bubble.locator('strong')).toHaveText('Rain cover');
 await bubble.getByRole('button',{name:/^Open /}).click();await expect(page.locator('.entity-page:visible').getByLabel('Element name')).toHaveValue('Rain cover');await expect(page.locator('.entity-page:visible').getByLabel('Source',{exact:true})).toHaveValue('Hero rental');
});

test('QA11d tagger opens newly recreated former name by fixed identity',async({page},info)=>{
 await fixture(page);await breakdownMode(page);await tag(page,'red umbrella','Props');await openBreakdown(page);await page.getByRole('article').getByRole('button',{name:'Red umbrella',exact:true}).click();await page.getByLabel('Element name').fill('Rain cover');await page.getByLabel('Element name').blur();await page.locator('.entity-page:visible').getByLabel('Source',{exact:true}).fill('Original identity');await page.locator('.entity-page:visible').getByLabel('Source',{exact:true}).blur();
 await page.getByRole('tab',{name:'Feature',exact:true}).click();await tag(page,'keys','Props','Red umbrella');await select(page,'keys');await page.keyboard.press('Control+Shift+g');await page.getByRole('dialog',{name:'Breakdown tagger'}).getByRole('button',{name:'Open Red umbrella',exact:true}).click();await page.screenshot({path:info.outputPath('recreated-tagger-entity.png')});
 await expect(page.locator('.entity-page:visible').getByLabel('Element name')).toHaveValue('Red umbrella');await expect(page.locator('.entity-page:visible').getByLabel('Source',{exact:true})).toHaveValue('');
});

test('QA11d legacy former-name import links both scripts to current entity without replacing fields',async({page},info)=>{
 const {projectId}=await fixture(page);await openBreakdown(page);await page.getByLabel('Element to add to this scene').fill('Old lantern');await page.getByRole('button',{name:'Add',exact:true}).click();await page.getByRole('article').getByRole('button',{name:'Old lantern',exact:true}).click();await page.locator('.entity-page:visible').getByLabel('Source',{exact:true}).fill('Keep original');await page.locator('.entity-page:visible').getByLabel('Source',{exact:true}).blur();await page.getByLabel('Element name').fill('Hero lantern');await page.getByLabel('Element name').blur();
 const raw={meta:{template:'feature',tags:[{id:'old-tag',name:'Old lantern',category:'props',color:'#a371f7',element:true}],production:{version:1,scenes:[],elements:{'props:old lantern':{name:'Old lantern',category:'props',source:'Stale backup'}}}},blocks:[{kind:'line',id:'s',type:'scene',runs:[{text:'INT. LEGACY - NIGHT'}]},{kind:'line',id:'a',type:'action',runs:[{text:'A lantern.',tags:['old-tag']}]}]};
 const r=await page.request.post(`/api/projects/${projectId}/import`,{multipart:{file:{name:'Legacy-backup.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(raw))}}});expect(r.ok()).toBeTruthy();const imp=await r.json();await page.goto(`/p/${projectId}/d/${imp.document.id}`);await expect(page.locator('.pm-script:visible')).toBeVisible();await openBreakdown(page);await page.getByRole('article').getByRole('button',{name:'Hero lantern',exact:true}).click();await expect(page.locator('.entity-page:visible').getByLabel('Source',{exact:true})).toHaveValue('Keep original');await expect(page.locator('.entity-page:visible')).toContainText('INT. LEGACY');await expect(page.locator('.entity-page:visible')).toContainText('INT. KITCHEN');
 await cmd(page,'Open graph view');await expect(page.getByRole('button',{name:'element Hero lantern',exact:true})).toHaveCount(1);await expect(page.getByRole('button',{name:'element Old lantern',exact:true})).toHaveCount(0);await page.screenshot({path:info.outputPath('legacy-identity-graph.png')});
});

test('QA11d entity tab title follows renamed identity',async({page},info)=>{
 await fixture(page);await openBreakdown(page);await page.getByLabel('Element to add to this scene').fill('Original kettle');await page.getByRole('button',{name:'Add',exact:true}).click();await page.getByRole('article').getByRole('button',{name:'Original kettle',exact:true}).click();await page.getByLabel('Element name').fill('Current kettle');await page.getByLabel('Element name').blur();await expect(page.getByLabel('Element name')).toHaveValue('Current kettle');await page.screenshot({path:info.outputPath('stale-tab-title.png')});await expect(page.getByRole('tab',{name:'Current kettle',exact:true})).toBeVisible();
});
