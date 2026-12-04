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


test('B11 adding a project password stops existing sockets without an unlock writing',async({page,browser},info)=>{
 const {projectId,docId}=await fixture(page);const u=await member(page,browser,projectId,'editor');
 await u.page.goto(`/p/${projectId}/d/${docId}`);await expect(u.page.locator('.pm-script:visible')).toBeVisible();await openBreakdown(page);await openBreakdown(u.page);
 const token=(await u.ctx.cookies()).find(x=>x.name.includes('session'))!.value;const d=new Y.Doc();const p=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name:`project:${projectId}`,document:d,token,WebSocketPolyfill:WebSocket});
 try{await expect.poll(()=>p.isSynced).toBe(true);expect((await page.request.patch(`/api/projects/${projectId}`,{data:{password:'new-secret'}})).status()).toBe(200);
 expect((await u.page.request.get(`/api/docs/${docId}/breakdown/scenes.csv`)).status()).toBe(423);
 const scene=(await(await page.request.get(`/api/docs/${docId}/script`)).json()).script.blocks.find((b:any)=>b.type==='scene').id;
 d.getText(`bdnote:${docId}|${scene}`).insert(0,'PASSWORD BYPASS');
 await page.waitForTimeout(1200);await page.screenshot({path:info.outputPath('password-live-socket.png')});await expect(page.getByLabel('Notes for this scene')).toHaveValue('');
 }finally{p.destroy();d.destroy();await u.ctx.close();}
});
test('B11 demoting a live editor blocks identity fields and historical-name socket writes',async({page,browser},info)=>{
 const {projectId,docId}=await fixture(page);const u=await member(page,browser,projectId,'editor');const token=(await u.ctx.cookies()).find(x=>x.name.includes('session'))!.value;
 const d=new Y.Doc();const p=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name:`project:${projectId}`,document:d,token,WebSocketPolyfill:WebSocket});
 const owner=new Y.Doc();const ot=(await page.context().cookies()).find(x=>x.name.includes('session'))!.value;const observer=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name:`project:${projectId}`,document:owner,token:ot,WebSocketPolyfill:WebSocket});
 try{await expect.poll(()=>p.isSynced&&observer.isSynced).toBe(true);const me=await(await u.page.request.get('/api/me')).json();
 // Find membership by email from the authenticated user response.
 const user=me.user;expect(user.id).toBeTruthy();expect((await page.request.patch(`/api/projects/${projectId}/members/${user.id}`,{data:{role:'viewer'}})).status()).toBe(200);
 await page.waitForTimeout(300);d.transact(()=>{d.getMap('elements').set('props:forged',{name:'Forged',category:'props'});d.getMap('elementFields').set(`props:forged|name|${d.clientID}`,{v:'Forbidden',t:Date.now()});d.getMap('elementFormerNames').set('forged',{id:'props:forged',key:'props:old',t:Date.now()});});await page.waitForTimeout(700);
 expect(owner.getMap('elements').has('props:forged')).toBe(false);expect(owner.getMap('elementFormerNames').size).toBe(0);expect(owner.getMap('elementFields').size).toBe(0);await openBreakdown(page);await page.screenshot({path:info.outputPath('live-demotion.png')});
 }finally{observer.destroy();owner.destroy();p.destroy();d.destroy();await u.ctx.close();}
});
