import { createElement, patchElement, addManualItem, setSceneNotes } from '@inkwell/shared/modules/breakdown';
import { setTagDef } from '@inkwell/shared/modules/tagging-filters';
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
async function member(page:Page,browser:any,pid:string,role:string) { const email=`qa19b-${role}-${Date.now()}@example.com`; const u=await newUserContext(browser,role,email); expect((await page.request.post(`/api/projects/${pid}/members`,{data:{email,role}})).status()).toBe(200); return u; }
async function appendAction(p:Page,text:string) {await p.locator('.pm-script:visible').evaluate((root,text)=>{const v=(root as any).inkView; let at=0;v.state.doc.forEach((n:any,pos:number)=>{if(!at&&n.attrs.type==='action')at=pos+n.nodeSize-1;});if(!at)throw new Error('No action');v.dispatch(v.state.tr.insertText(text,at));},text);}
test('B7 remote edits flag reviewed sheets and a later edit survives review',async({page,browser})=>{
 const {projectId,docId}=await fixture(page); const u=await member(page,browser,projectId,'editor');await u.page.goto(`/p/${projectId}/d/${docId}`);await expect(u.page.locator('.pm-script:visible')).toBeVisible();await openBreakdown(page);await page.getByLabel('Notes for this scene').fill('Continuity');await page.getByLabel('Notes for this scene').blur();await page.waitForTimeout(1500);
 await appendAction(u.page,' First remote edit.'); const sheet=page.getByRole('article').first();await expect(sheet.getByRole('alert')).toBeVisible();await sheet.getByRole('button',{name:'Mark reviewed',exact:true}).click();await appendAction(u.page,' Second remote edit.');await expect(sheet.getByRole('alert')).toBeVisible();await page.reload();await openBreakdown(page);await expect(page.getByRole('article').first().getByRole('alert')).toBeVisible();await u.ctx.close();
});
for(const role of ['viewer','commenter'])test(`B11 ${role} cannot mutate any breakdown storage family`,async({page,browser},info)=>{
 const {projectId,docId}=await fixture(page);await openBreakdown(page);
 const u=await member(page,browser,projectId,role);
 const connect=async(p:Page,name:string)=>{
 const cookies=await p.context().cookies(),token=cookies.find(c=>c.name.includes('session'))!.value;
 const doc=new Y.Doc();let scope='';const provider=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name,document:doc,token,WebSocketPolyfill:WebSocket,onAuthenticated:({scope:s})=>{scope=s;}});
 await expect.poll(()=>provider.isSynced).toBe(true);return {doc,provider,scope};};
 const clients:Awaited<ReturnType<typeof connect>>[]=[];
 try{
 await u.page.goto(`/p/${projectId}/d/${docId}`);await expect(u.page.locator('.pm-script:visible')).toContainText('umbrella');await openBreakdown(u.page);
 await expect(u.page.getByLabel('Notes for this scene')).not.toBeEditable();
 await expect(u.page.getByRole('button',{name:'Share',exact:true})).toHaveCount(0);
 await expect(u.page.getByLabel('Element to add to this scene')).toHaveCount(0);
 for(const name of [`project:${projectId}`,`doc:${docId}`]){
 const owner=await connect(page,name),reader=await connect(u.page,name);clients.push(owner,reader);expect(reader.scope).toBe('readonly');
 for(const family of ['breakdown','elements','elementFields','elementFormerNames','elementAllocations','elementOrigins','meta'])owner.doc.getMap(family);owner.doc.getText('bdnote:qa19b|scene');
 const before=JSON.stringify(owner.doc.toJSON());
 const families=name.startsWith('project')?['breakdown','elements','elementFields','elementFormerNames','elementAllocations','elementOrigins']:['meta'];
 reader.doc.transact(()=>{for(const family of families)reader.doc.getMap(family).set('qa19b-forged',{v:'FORGED',t:'999'});reader.doc.getText('bdnote:qa19b|scene').insert(0,'FORGED');});
 if(name.startsWith('project')){
 const id=createElement(reader.doc,'props','Forged radio');patchElement(reader.doc,id,{name:'Forged radio',category:'props'},{source:'Forged supplier'});
 addManualItem(reader.doc,docId,'scene',{name:'Forged radio',category:'props',elementId:id});setSceneNotes(reader.doc,docId,'scene','Forged note');
 }else{
 setTagDef(reader.doc,{id:'qa19b-tag',name:'Forged tag',category:'props',color:'#ffffff',element:true});
 const root=reader.doc.getXmlFragment('prosemirror'),node=root.get(0) as Y.XmlElement;(node.get(0) as Y.XmlText).insert(0,'FORGED');
 }
 await page.waitForTimeout(750);
 expect(JSON.stringify(owner.doc.toJSON())).toBe(before);
 for(const family of families)expect(owner.doc.getMap(family).has('qa19b-forged'),family).toBe(false);
 expect(owner.doc.getText('bdnote:qa19b|scene').toString()).toBe('');
 }
 expect((await u.page.request.post(`/api/projects/${projectId}/share-links`,{data:{kind:'breakdown',docId}})).status()).toBe(403);
 await u.page.screenshot({path:info.outputPath(`${role}-read-only.png`)});
 }finally{clients.forEach(c=>{c.provider.destroy();c.doc.destroy();});await u.ctx.close();}
});
