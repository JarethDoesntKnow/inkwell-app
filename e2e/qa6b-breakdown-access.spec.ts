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

import * as Y from 'yjs';
import { HocuspocusProvider } from '@hocuspocus/provider';
import WebSocket from 'ws';
async function member(page:Page,browser:any,pid:string,role:string) { const email=`qa6b-${role}-${Date.now()}@example.com`; const u=await newUserContext(browser,role,email); expect((await page.request.post(`/api/projects/${pid}/members`,{data:{email,role}})).status()).toBe(200); return u; }
test('B13 two editors saving notes on the same sheet retain both contributions',async({page,browser})=>{
 const {projectId,docId}=await fixture(page); const u=await member(page,browser,projectId,'editor');
 await u.page.goto(`/p/${projectId}/d/${docId}`); await expect(u.page.locator('.pm-script:visible')).toBeVisible(); await openBreakdown(page); await openBreakdown(u.page);
 const a=page.getByLabel('Notes for this scene'), b=u.page.getByLabel('Notes for this scene');
 // both are typing at once: Alice starts, Bob adds his line at the end while Alice's box is still open, then Alice goes on
 // (builder: was fill(), which selects all and replaces; with live notes that deletes the other person's words on purpose)
 await a.click(); await a.pressSequentially('Alice: bring kettle');
 await expect(b).toHaveValue('Alice: bring kettle');
 await b.click(); await b.press('Control+End'); await b.pressSequentially('\nBob: bring cups');
 await a.press('Control+End'); await a.pressSequentially(' and tea');
 await a.blur(); await b.blur();
 await page.waitForTimeout(1500); await page.reload(); await openBreakdown(page);
 await page.screenshot({path:'test-results/qa6b-artifacts/concurrent-notes.png'});
 await expect(page.getByLabel('Notes for this scene')).toHaveValue(/Alice: bring kettle[\s\S]*Bob: bring cups[\s\S]*and tea|Alice: bring kettle and tea[\s\S]*Bob: bring cups/); await u.ctx.close();
});
test('B11 viewer UI and forged project/script Yjs writes are blocked',async({page,browser})=>{
 const {projectId,docId}=await fixture(page); await openBreakdown(page); const add=page.getByLabel('Element to add to this scene'); await add.fill('Kettle'); await page.getByRole('article').first().getByRole('button',{name:'Add',exact:true}).click();
 const u=await member(page,browser,projectId,'viewer'); await u.page.goto(`/p/${projectId}/d/${docId}`); await expect(u.page.locator('.pm-script:visible')).toBeVisible(); await openBreakdown(u.page);
 await expect(u.page.getByLabel('Element to add to this scene')).toHaveCount(0); await expect(u.page.getByLabel('Notes for this scene')).not.toBeEditable(); await expect(u.page.getByRole('button',{name:'Share',exact:true})).toHaveCount(0);
 expect((await u.page.request.post(`/api/projects/${projectId}/share-links`,{data:{kind:'breakdown',docId}})).status()).toBe(403);
 const cookies=await u.ctx.cookies(); const token=cookies.find((x:any)=>x.name.includes('session'))?.value || cookies[0].value;
 for(const name of [`project:${projectId}`,`doc:${docId}`]) {
 const doc=new Y.Doc(); let scope=''; const p=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT || 8795}/collab`,name,document:doc,token,WebSocketPolyfill:WebSocket,onAuthenticated:({scope:s})=>{scope=s;}});
 try { await expect.poll(()=>p.isSynced).toBe(true); expect(scope).toBe('readonly'); doc.getMap(name.startsWith('project')?'breakdown':'meta').set('qa6b-forged','MALICIOUS'); await page.waitForTimeout(500); }
 finally {p.destroy();doc.destroy();}
 const clean=new Y.Doc(); const ownerCookies=await page.context().cookies(); const ownerToken=ownerCookies.find(x=>x.name.includes('session'))?.value || ownerCookies[0].value;
 const observer=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT || 8795}/collab`,name,document:clean,token:ownerToken,WebSocketPolyfill:WebSocket});
 try {await expect.poll(()=>observer.isSynced).toBe(true); expect(clean.getMap(name.startsWith('project')?'breakdown':'meta').has('qa6b-forged')).toBe(false);} finally {observer.destroy();clean.destroy();}
 }
 await page.reload(); await openBreakdown(page); await expect(page.getByLabel('Notes for this scene')).toHaveValue('');
 await u.page.screenshot({path:'test-results/qa6b-artifacts/viewer.png'}); await u.ctx.close();
});
test('B13 offline editor additions survive reconnect and reload',async({page,browser})=>{
 const {projectId,docId}=await fixture(page); const u=await member(page,browser,projectId,'editor'); await u.page.goto(`/p/${projectId}/d/${docId}`); await expect(u.page.locator('.pm-script:visible')).toBeVisible(); await openBreakdown(page); await openBreakdown(u.page);
 // builder: the shortcut starts an async chunk load. Disconnect once the offline editor can add elements.
 await expect(u.page.getByLabel('Element to add to this scene')).toBeEditable();
 await u.ctx.setOffline(true);
 for(const [p,name] of [[page,'Kettle'],[u.page,'Cup']] as [Page,string][]) {await p.getByLabel('Element to add to this scene').fill(name); await p.getByRole('article').first().getByRole('button',{name:'Add',exact:true}).click();}
 await u.ctx.setOffline(false); await expect(page.getByRole('article').first()).toContainText('Cup',{timeout:15000}); await expect(u.page.getByRole('article').first()).toContainText('Kettle'); await u.page.reload(); await openBreakdown(u.page); await expect(u.page.getByRole('article').first()).toContainText('Cup'); await u.ctx.close();
});
test('B13 simultaneous tagging from disconnected editors preserves both named tags',async({page,browser})=>{
 const {projectId,docId}=await fixture(page); const u=await member(page,browser,projectId,'editor'); await u.page.goto(`/p/${projectId}/d/${docId}`); await expect(u.page.locator('.pm-script:visible')).toBeVisible(); await breakdownMode(page); await breakdownMode(u.page); await u.ctx.setOffline(true);
 await tag(page,'red umbrella','Props'); await tag(u.page,'leather jacket','Wardrobe'); await u.ctx.setOffline(false); await page.waitForTimeout(3000);
 const script=(await (await page.request.get(`/api/docs/${docId}/script`)).json()).script;
 expect(script.meta.tags.map((t:any)=>t.name)).toEqual(expect.arrayContaining(['Red umbrella','Leather jacket'])); await u.ctx.close();
});
test('B11 group viewer and project password gate breakdown access',async({page,browser})=>{
 const {projectId,docId}=await fixture(page); const email=`qa6b-group-${Date.now()}@example.com`; const u=await newUserContext(browser,'Group viewer',email);
 const {group}=await (await page.request.post('/api/groups',{data:{name:'QA6b crew'}})).json(); expect((await page.request.post(`/api/groups/${group.id}/members`,{data:{email,role:'member'}})).status()).toBe(200);
 expect((await page.request.patch(`/api/projects/${projectId}`,{data:{groupId:group.id,groupRole:'viewer',password:'crew-secret'}})).status()).toBe(200);
 expect((await u.page.request.get(`/api/docs/${docId}/breakdown/scenes.csv`)).status()).toBe(423);
 expect((await u.page.request.post(`/api/projects/${projectId}/unlock`,{data:{password:'wrong'}})).status()).toBe(401);
 expect((await u.page.request.post(`/api/projects/${projectId}/unlock`,{data:{password:'crew-secret'}})).status()).toBe(200);
 expect((await u.page.request.get(`/api/docs/${docId}/breakdown/scenes.csv`)).status()).toBe(200);
 expect((await u.page.request.post(`/api/projects/${projectId}/share-links`,{data:{kind:'breakdown',docId}})).status()).toBe(403);
 await u.page.goto(`/p/${projectId}/d/${docId}`); await expect(u.page.locator('.pm-script:visible')).toBeVisible(); await openBreakdown(u.page); await expect(u.page.getByLabel('Element to add to this scene')).toHaveCount(0); await u.ctx.close();
});
async function appendAction(p:Page,text:string) {await p.locator('.pm-script:visible').evaluate((root,text)=>{const v=(root as any).inkView; let at=0;v.state.doc.forEach((n:any,pos:number)=>{if(!at&&n.attrs.type==='action')at=pos+n.nodeSize-1;});if(!at)throw new Error('No action');v.dispatch(v.state.tr.insertText(text,at));},text);}
test('B7 remote edits flag reviewed sheets and a later edit survives review',async({page,browser})=>{
 const {projectId,docId}=await fixture(page); const u=await member(page,browser,projectId,'editor');await u.page.goto(`/p/${projectId}/d/${docId}`);await expect(u.page.locator('.pm-script:visible')).toBeVisible();await openBreakdown(page);await page.getByLabel('Notes for this scene').fill('Continuity');await page.getByLabel('Notes for this scene').blur();await page.waitForTimeout(1500);
 await appendAction(u.page,' First remote edit.'); const sheet=page.getByRole('article').first();await expect(sheet.getByRole('alert')).toBeVisible();await sheet.getByRole('button',{name:'Mark reviewed',exact:true}).click();await appendAction(u.page,' Second remote edit.');await expect(sheet.getByRole('alert')).toBeVisible();await page.reload();await openBreakdown(page);await expect(page.getByRole('article').first().getByRole('alert')).toBeVisible();await u.ctx.close();
});
test('locked lines reject collaborator tagging',async({page,browser})=>{
 const {projectId,docId}=await fixture(page);const u=await member(page,browser,projectId,'editor');await u.page.goto(`/p/${projectId}/d/${docId}`);await expect(u.page.locator('.pm-script:visible')).toBeVisible();await breakdownMode(page);await breakdownMode(u.page);
 await page.locator('.pm-script:visible .el-action').first().click();await cmd(page,'Lock / unlock line');await expect(u.page.locator('.pm-script:visible .el-action.locked-other')).toBeVisible();await select(u.page,'red umbrella');const bubble=u.page.getByRole('dialog',{name:'Breakdown tagger'});await expect(bubble).toBeVisible();await bubble.getByRole('button',{name:'Tag as Props',exact:true}).click();await expect(u.page.locator('.pm-script:visible .tag')).toHaveCount(0);
 await u.ctx.close();
});
test('breakdown manual addition can be undone and redone by its author',async({page})=>{
 await fixture(page);await openBreakdown(page);await page.getByLabel('Element to add to this scene').fill('Undo kettle');await page.getByRole('article').first().getByRole('button',{name:'Add',exact:true}).click();await expect(page.getByRole('article').first()).toContainText('Undo kettle');await cmd(page,'Undo');await expect(page.getByRole('article').first()).not.toContainText('Undo kettle');await cmd(page,'Redo');await expect(page.getByRole('article').first()).toContainText('Undo kettle');
});

test('own tagging supports undo and redo',async({page})=>{
 await fixture(page);await breakdownMode(page);await tag(page,'red umbrella','Props');await expect(page.locator('.pm-script:visible .tag')).toHaveCount(1);await page.locator('.pm-script:visible').focus();await page.keyboard.press('Control+z');await expect(page.locator('.pm-script:visible .tag')).toHaveCount(0);await page.keyboard.press('Control+Shift+z');await expect(page.locator('.pm-script:visible .tag')).toHaveCount(1);
});
for (const decision of ['Reject','Accept']) test(`revision ${decision.toLowerCase()} keeps sheet notes and handles tagged words`,async({page})=>{
 await fixture(page);await breakdownMode(page);await tag(page,'red umbrella','Props');await openBreakdown(page);await page.getByLabel('Notes for this scene').fill('Keep continuity notes');await page.getByLabel('Notes for this scene').blur();await page.getByRole('tab',{name:'Feature',exact:true}).click();await cmd(page,'Start next revision color');
 // builder: Starting a revision awaits its backup request. Wait for tracking to be active before deleting words.
 await expect(page.getByRole('button',{name:'Blue Rev.',exact:true})).toBeVisible();await select(page,'red umbrella');await page.keyboard.press('Backspace');await expect(page.locator('.pm-script:visible .del')).toContainText('red umbrella');await cmd(page,`${decision} all revisions`);await page.getByRole('dialog').getByRole('button',{name:decision,exact:true}).click();
 if(decision==='Reject')await expect(page.locator('.pm-script:visible .tag')).toHaveText('red umbrella');else await expect(page.locator('.pm-script:visible .tag')).toHaveCount(0);
 await openBreakdown(page);await expect(page.getByLabel('Notes for this scene')).toHaveValue('Keep continuity notes');
});
