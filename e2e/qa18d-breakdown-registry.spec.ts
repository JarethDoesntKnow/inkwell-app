import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { writeFileSync } from 'node:fs';
import { asAdmin, newUserContext } from './helpers';

test.use({ serviceWorkers: 'block' });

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




test('QA18d legacy tabs hydrate split notes entity links and survive reload', async ({page},info)=>{
 const {projectId,docId}=await fixture(page);await openBreakdown(page);
 await page.getByLabel('Element to add to this scene').fill('Legacy kettle');await page.getByRole('button',{name:'Add',exact:true}).click();
 await page.getByLabel('Notes for this scene').fill('Legacy continuity');await page.getByLabel('Notes for this scene').blur();
 await page.getByRole('article').getByRole('button',{name:'Legacy kettle',exact:true}).click();
 const layout=await page.evaluate(p=>JSON.parse(localStorage.getItem(`inkwell:layout:${p}`)!),projectId);
 const entity=layout.tabs.find((t:any)=>t.kind==='entity');expect(entity).toBeTruthy();
 await page.evaluate(({p,d,ref})=>localStorage.setItem(`inkwell:layout:${p}`,JSON.stringify({type:'split',id:'old-split',dir:'row',sizes:[40,60],children:[{type:'leaf',id:'old-a',active:'old-sheet',tabs:[{id:'old-sheet',kind:'breakdown',docId:d}]},{type:'leaf',id:'old-b',active:'old-entity',tabs:[{id:'old-entity',kind:'entity',ref}]}]})),{p:projectId,d:docId,ref:entity.ref});
 await page.reload();await expect(page.getByLabel('Notes for this scene')).toHaveValue('Legacy continuity');await expect(page.getByLabel('Element name')).toHaveValue('Legacy kettle');
 await page.getByLabel('Element name').fill('Current kettle');await page.getByLabel('Element name').blur();await expect(page.getByRole('tab',{name:'Current kettle',exact:true})).toBeVisible();
 await cmd(page,'Show links and backlinks');await expect(page.getByRole('tab',{name:'Links',exact:true})).toHaveAttribute('aria-selected','true');
 for(const width of [1400,390])for(const theme of ['dark','light']){await page.setViewportSize({width,height:900});if(await page.locator('html').getAttribute('data-theme')!==theme)await cmd(page,'Toggle light/dark theme');await expect(page.locator('html')).toHaveAttribute('data-theme',theme);await page.screenshot({path:info.outputPath(`legacy-${width}-${theme}.png`)});expect.soft((await new AxeBuilder({page}).analyze()).violations).toEqual([]);}
 await page.reload();await expect(page.getByLabel('Element name')).toHaveValue('Current kettle');await expect(page.getByLabel('Notes for this scene')).toHaveValue('Legacy continuity');
});

test('QA18d registry shortcuts status mode and tag panel remain discoverable',async({page},info)=>{
 await fixture(page);await breakdownMode(page,true);await expect(page.getByRole('button',{name:/Breakdown mode/})).toBeVisible();
 await page.keyboard.press('Control+Alt+g');await expect(page.getByRole('tab',{name:'Tags',exact:true})).toHaveAttribute('aria-selected','true');await expect(page.getByLabel('New tag name')).toBeFocused();
 await page.locator('.pm-script:visible').focus();await page.keyboard.press('Control+Home');await page.keyboard.press('ArrowDown');await page.keyboard.press('Home');await page.keyboard.press('Control+Shift+g');
 await expect(page.getByText('Select the words to tag first.',{exact:true})).toBeVisible();
 await openBreakdown(page);await expect(page.getByLabel('Notes for this scene')).toBeVisible();
 await page.getByLabel('Notes for this scene').fill('Saved on registry view');await cmd(page,'Split current tab to the right');await expect(page.getByLabel('Notes for this scene')).toHaveCount(2);
 await page.getByLabel('Notes for this scene').last().fill('Both panes live');for(const n of await page.getByLabel('Notes for this scene').all())await expect(n).toHaveValue('Both panes live');
 await page.screenshot({path:info.outputPath('registry-shortcuts.png')});expect((await new AxeBuilder({page}).analyze()).violations).toEqual([]);
});

test('QA18d failed module status chunk leaves script usable and offers recovery',async({page},info)=>{
 await asAdmin(page);
 const {project}=await(await page.request.post('/api/projects',{data:{name:'Status failure'}})).json();
 const {document}=await(await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Status.fountain',mimeType:'text/plain',buffer:Buffer.from(SCRIPT)}}})).json();
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 let aborted=0;await page.route('**/StatusEntry-*.js',r=>{aborted++;return r.abort('failed');});
 await page.goto(`/p/${project.id}/d/${document.id}`);
 await page.waitForTimeout(700);writeFileSync(info.outputPath('status-errors.json'),JSON.stringify(errors));
 expect(aborted).toBeGreaterThan(0);await page.screenshot({path:info.outputPath('status-load-failure.png')});
 await expect(page.locator('.pm-script:visible')).toContainText('Maya grabs');
});

test('QA18d failed share modal chunk preserves the working sheet',async({page},info)=>{
 await fixture(page);await openBreakdown(page);
 await page.getByLabel('Notes for this scene').fill('Keep working after a failed download');
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 let aborted=0;await page.route('**/ModalEntry-*.js',r=>{aborted++;return r.abort('failed');});
 await page.locator('.breakdown').getByRole('button',{name:'Share',exact:true}).click();
 await page.waitForTimeout(700);
 writeFileSync(info.outputPath('share-errors.json'),JSON.stringify(errors));
 expect(aborted).toBeGreaterThan(0);await page.screenshot({path:info.outputPath('share-chunk-failure.png')});
 await expect(page.getByLabel('Notes for this scene')).toHaveValue('Keep working after a failed download');
 await expect(page.getByRole('alert')).toContainText(/could|failed|try/i);
});
