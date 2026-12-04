import Database from 'better-sqlite3';
import { join } from 'node:path';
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





for (const theme of ['dark','light'] as const) test(`QA15d public state matrix zero axe ${theme}`, async ({page,browser},info) => {
 test.setTimeout(180000);
 const {projectId,docId}=await fixture(page);
 const {link}=await(await page.request.post(`/api/projects/${projectId}/share-links`,{data:{kind:'breakdown',docId,label:'Crew'}})).json();
 const context=await browser.newContext({colorScheme:theme});const guest=await context.newPage();
 async function audit(state:string) {
  for(const width of [1400,390]) {
   await guest.setViewportSize({width,height:900});
   await expect(guest.getByRole('main')).toHaveCount(1);
   await guest.screenshot({path:info.outputPath(`${state}-${width}-${theme}.png`),fullPage:true});
   const a=await new AxeBuilder({page:guest}).analyze();writeFileSync(info.outputPath(`${state}-${width}-${theme}-axe.json`),JSON.stringify(a.violations,null,2));expect.soft(a.violations,`${state} ${width}`).toEqual([]);
  }
 }
 try {
  await guest.goto(`/share/${link.token}`);await expect(guest.getByRole('article')).toHaveCount(3);await audit('success');
  await page.request.delete(`/api/projects/${projectId}/share-links/${link.token}`);await guest.reload();await expect(guest.getByRole('alert')).toBeVisible();await audit('revoked');
  const {link:expired}=await(await page.request.post(`/api/projects/${projectId}/share-links`,{data:{kind:'breakdown',docId,expiresDays:1}})).json();
  const db=new Database(join(process.env.E2E_DATA!, 'inkwell.db'));try{db.prepare('UPDATE share_links SET expires_at = 1 WHERE token = ?').run(expired.token);}finally{db.close();}
  await guest.goto(`/share/${expired.token}`);await expect(guest.getByRole('alert')).toBeVisible();await audit('expired');
  await guest.goto('/share/qa15d-unknown');await expect(guest.getByRole('alert')).toBeVisible();await audit('unknown');
  await guest.route('**/api/public/share/**',r=>r.abort('failed'));await guest.reload();await expect(guest.getByRole('alert')).toContainText('Check your connection and reload');await audit('network-failure');
  await guest.unroute('**/api/public/share/**');
  await guest.route('**/api/public/share/**',r=>r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Service unavailable. Try again.'})}));await guest.reload();await expect(guest.getByRole('alert')).toContainText('Service unavailable');await audit('server-failure');
  await guest.unroute('**/api/public/share/**');
  let release!:()=>void;const gate=new Promise<void>(r=>release=r);
  // builder: finish the held response before unroute/navigation can cancel it.
  let didFulfill!:()=>void;const fulfilled=new Promise<void>(r=>didFulfill=r);
  await guest.route('**/api/public/share/**',async r=>{await gate;await r.fulfill({status:404,contentType:'application/json',body:'{}'});didFulfill();});
  await guest.reload({waitUntil:'domcontentloaded'});await expect(guest.getByText('Loading…')).toBeVisible();await audit('loading');release();await fulfilled;await guest.unroute('**/api/public/share/**');
  const empty=await(await page.request.post(`/api/projects/${projectId}/import`,{multipart:{file:{name:'Empty.fountain',mimeType:'text/plain',buffer:Buffer.from('Just a line.')}}})).json();
  const {link:emptyLink}=await(await page.request.post(`/api/projects/${projectId}/share-links`,{data:{kind:'breakdown',docId:empty.document.id}})).json();await guest.goto(`/share/${emptyLink.token}`);await expect(guest.getByText('This script has no scenes yet.')).toBeVisible();await audit('empty');
 } finally {await context.close();}
});

for(const action of ['remove','demote','delete-group'] as const)test(`QA15d live ${action} UI and restored access`,async({page,browser},info)=>{
 const {projectId,docId}=await fixture(page);const email=`qa15d-${action}-${Date.now()}@example.com`;const u=await newUserContext(browser,'Working crew',email);
 try {
 let groupId='';
 if(action==='delete-group'){
  const {group}=await(await page.request.post('/api/groups',{data:{name:'QA15d crew'}})).json();groupId=group.id;
  expect((await page.request.post(`/api/groups/${groupId}/members`,{data:{email}})).ok()).toBeTruthy();
  expect((await page.request.patch(`/api/projects/${projectId}`,{data:{groupId,groupRole:'editor'}})).ok()).toBeTruthy();
 }else expect((await page.request.post(`/api/projects/${projectId}/members`,{data:{email,role:'editor'}})).ok()).toBeTruthy();
 await u.page.goto(`/p/${projectId}/d/${docId}`);await expect(u.page.locator('.pm-script:visible')).toBeVisible();await openBreakdown(u.page);
 await u.page.getByLabel('Notes for this scene').fill('Saved before access change');await u.page.getByLabel('Notes for this scene').blur();
 await expect.poll(()=>csv(page,docId)).toContain('Saved before access change');
 const me=await(await u.page.request.get('/api/me')).json();
 if(action==='remove')expect((await page.request.delete(`/api/projects/${projectId}/members/${me.user.id}`)).ok()).toBeTruthy();
 if(action==='demote')expect((await page.request.post(`/api/projects/${projectId}/members`,{data:{email,role:'viewer'}})).ok()).toBeTruthy();
 if(action==='delete-group')expect((await page.request.delete(`/api/groups/${groupId}`)).ok()).toBeTruthy();
 // A heartbeat/update must make the access-version guard check the open connection.
 await u.page.evaluate(()=>{for(const c of (window as any).__inkConns.values())c.provider.setAwarenessField('qa15d','check');});
 if(action==='demote')await expect(u.page.getByLabel('Notes for this scene')).not.toBeEditable();
 else {await expect(u.page).toHaveURL(/\/$/);await expect(u.page.locator('.toast')).toContainText('Your access to this project was removed.');}
 await u.page.screenshot({path:info.outputPath(`access-${action}.png`)});expect((await new AxeBuilder({page:u.page}).analyze()).violations).toEqual([]);
 expect((await page.request.post(`/api/projects/${projectId}/members`,{data:{email,role:'editor'}})).ok()).toBeTruthy();
 await u.page.goto(`/p/${projectId}/d/${docId}`);await expect(u.page.locator('.pm-script:visible')).toBeVisible();await openBreakdown(u.page);await expect(u.page.getByLabel('Notes for this scene')).toBeEditable();await expect(u.page.getByLabel('Notes for this scene')).toHaveValue('Saved before access change');
 await u.page.getByLabel('Notes for this scene').fill('Working after restoration');await u.page.getByLabel('Notes for this scene').blur();await expect.poll(()=>csv(page,docId)).toContain('Working after restoration');
 }finally{await u.ctx.close();}
});

test('QA15d guarded long script typing remains responsive and reloads',async({page},info)=>{
 test.setTimeout(120000);
 const start=Date.now();const {projectId,docId}=await fixture(page,Array.from({length:120},(_,i)=>`INT. ROOM ${i} - DAY\n\nCrew prepares room ${i}. ${'Continuity for the next take. '.repeat(60)}\n`).join('\n'));
 const initialLoadMs=Date.now()-start;
 const script=(await(await page.request.get(`/api/docs/${docId}/script`)).json()).script;
 script.meta.tags=Array.from({length:360},(_,i)=>({id:`qa15d-${i}`,name:`Item ${i}`,category:'props',color:'#a371f7',element:true}));let ix=0;
 for(const b of script.blocks)if(b.type==='action')b.runs=[...Array.from({length:3},()=>{const t=script.meta.tags[ix++];return{text:t.name+' ',tags:[t.id]};}),...b.runs];
 const imp=await(await page.request.post(`/api/projects/${projectId}/import`,{multipart:{file:{name:'Guarded.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(script))}}})).json();
 const loaded=Date.now();await page.goto(`/p/${projectId}/d/${imp.document.id}`);await expect(page.locator('.pm-script:visible .tag')).toHaveCount(360);const taggedLoadMs=Date.now()-loaded;
 await page.locator('.pm-script:visible').focus();await page.keyboard.press('Control+End');
 const sentence=' Guarded typing keeps every production detail.';const samples:number[]=[];
 for(const c of sentence){const t=Date.now();await page.keyboard.type(c);samples.push(Date.now()-t);}
 await expect.poll(async()=>(await(await page.request.get(`/api/docs/${imp.document.id}/script`)).json()).script.blocks.at(-1).runs.map((r:any)=>r.text).join('')).toContain(sentence);
 writeFileSync(info.outputPath('guard-typing-timings.json'),JSON.stringify({initialLoadMs,taggedLoadMs,samples,maxMs:Math.max(...samples),medianMs:[...samples].sort((a,b)=>a-b)[Math.floor(samples.length/2)]}));
 expect(Math.max(...samples)).toBeLessThan(1000);await page.reload();await expect(page.locator('.pm-script:visible')).toContainText(sentence);await page.screenshot({path:info.outputPath('guarded-long-script.png')});
});
