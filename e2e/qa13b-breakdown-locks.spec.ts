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
async function member(page:Page,browser:any,pid:string,role:string) { const email=`qa11b-${role}-${Date.now()}@example.com`; const u=await newUserContext(browser,role,email); expect((await page.request.post(`/api/projects/${pid}/members`,{data:{email,role}})).status()).toBe(200); return u; }


import { replaceScriptInYdoc, ydocToScript } from '@inkwell/shared/kernel';
test('B46 stale duplicate inserted beside reachable locked node is rejected',async({page,browser},info)=>{
 const {projectId,docId}=await fixture(page);const u=await member(page,browser,projectId,'editor');
 const d=new Y.Doc();const token=(await u.ctx.cookies()).find(x=>x.name.includes('session'))!.value;
 const p=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name:`doc:${docId}`,document:d,token,WebSocketPolyfill:WebSocket});
 try {
 await expect.poll(()=>p.isSynced).toBe(true);
 const root=d.getXmlFragment('prosemirror');
 const target=root.toArray().find(n=>n instanceof Y.XmlElement&&n.toString().includes('Maya grabs')) as Y.XmlElement;
 const stale=target.clone();
 await page.locator('.pm-script:visible .el-action').filter({hasText:'Maya grabs'}).click();await cmd(page,'Lock / unlock line');await expect(page.locator('.locked-me')).toBeVisible();
 await select(page,'red umbrella');await page.keyboard.insertText('OWNER FINAL umbrella');await expect(page.locator('.pm-script:visible')).toContainText('OWNER FINAL');
 await expect.poll(()=>target.getAttribute('lockedBy')).toBeTruthy();
 root.insert(root.length,[stale]);
 await page.waitForTimeout(1200);
 await page.screenshot({path:info.outputPath('reachable-locked-duplicate.png')});
 const script=(await(await page.request.get(`/api/docs/${docId}/script`)).json()).script;
 const copies=script.blocks.filter((b:any)=>b.runs?.some((r:any)=>r.text.includes('Maya grabs')));
 expect(copies).toHaveLength(1);
 expect(JSON.stringify(copies)).toContain('OWNER FINAL');
 }finally{p.destroy();d.destroy();await u.ctx.close();}
});
for (const action of ['delete','demote','remove'] as const) test(`B11 B43 group ${action} revokes writes on already open sockets`,async({page,browser},info)=>{
 const {projectId,docId}=await fixture(page);
 const email=`qa13b-group-${Date.now()}@example.com`;const u=await newUserContext(browser,'Group editor',email);
 const {group}=await(await page.request.post('/api/groups',{data:{name:'Temporary crew'}})).json();
 expect((await page.request.post(`/api/groups/${group.id}/members`,{data:{email}})).status()).toBe(200);
 expect((await page.request.patch(`/api/projects/${projectId}`,{data:{groupId:group.id,groupRole:'editor'}})).status()).toBe(200);
 await u.page.goto(`/p/${projectId}/d/${docId}`);await expect(u.page.locator('.pm-script:visible')).toBeVisible();
 const docs:Y.Doc[]=[],ps:HocuspocusProvider[]=[];
 async function connect(token:string){const d=new Y.Doc();docs.push(d);const p=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name:`project:${projectId}`,document:d,token,WebSocketPolyfill:WebSocket});ps.push(p);await expect.poll(()=>p.isSynced).toBe(true);return d;}
 try {
 const editor=await connect((await u.ctx.cookies()).find(x=>x.name.includes('session'))!.value);
 const owner=await connect((await page.context().cookies()).find(x=>x.name.includes('session'))!.value);
 const scene=(await(await page.request.get(`/api/docs/${docId}/script`)).json()).script.blocks.find((b:any)=>b.type==='scene').id;
 const key=`bdnote:${docId}|${scene}`;editor.getText(key).insert(0,'authorized');await expect.poll(()=>owner.getText(key).toString()).toBe('authorized');
 if(action==='delete') expect((await page.request.delete(`/api/groups/${group.id}`)).status()).toBe(200);
 if(action==='demote') expect((await page.request.patch(`/api/projects/${projectId}`,{data:{groupId:group.id,groupRole:'viewer'}})).status()).toBe(200);
 if(action==='remove') {const me=await(await u.page.request.get('/api/me')).json();expect((await page.request.delete(`/api/groups/${group.id}/members/${me.user.id}`)).status()).toBe(200);}
 expect((await u.page.request.get(`/api/docs/${docId}/script`)).status()).toBe(action==='demote'?200:403);
 editor.getText(key).insert(0,'REVOKED WRITE ');await page.waitForTimeout(1000);
 await openBreakdown(page);await expect(page.getByLabel('Notes for this scene')).toBeVisible();await page.screenshot({path:info.outputPath(`group-${action}-socket.png`)});
 expect(owner.getText(key).toString()).toBe('authorized');
 }finally{ps.forEach(p=>p.destroy());docs.forEach(d=>d.destroy());await u.ctx.close();}
});
