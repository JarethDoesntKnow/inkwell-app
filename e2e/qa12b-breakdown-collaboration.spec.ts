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
test('B19 B37 replacement socket update cannot duplicate a locked identity',async({page,browser},info)=>{
 const {projectId,docId}=await fixture(page);const u=await member(page,browser,projectId,'editor');
 const d=new Y.Doc();const token=(await u.ctx.cookies()).find(x=>x.name.includes('session'))!.value;
 const p=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name:`doc:${docId}`,document:d,token,WebSocketPolyfill:WebSocket});
 try {await expect.poll(()=>p.isSynced).toBe(true);const old=ydocToScript(d);const target=old.blocks.find((b:any)=>b.runs?.some((r:any)=>r.text.includes('Maya grabs')))!;
 await page.locator('.pm-script:visible .el-action').filter({hasText:'Maya grabs'}).click();await cmd(page,'Lock / unlock line');await expect(page.locator('.locked-me')).toBeVisible();
 await select(page,'red umbrella');await page.keyboard.insertText('BOB FINAL umbrella');await expect(page.locator('.pm-script:visible')).toContainText('BOB FINAL');await page.waitForTimeout(500);
 replaceScriptInYdoc(d,old);await page.waitForTimeout(1200);await page.screenshot({path:info.outputPath('duplicate-locked-identity.png')});
 const script=(await(await page.request.get(`/api/docs/${docId}/script`)).json()).script;
 expect.soft(script.blocks.filter((b:any)=>b.id===target.id)).toHaveLength(1);
 expect(script.blocks.filter((b:any)=>b.runs?.some((r:any)=>r.text.includes('Maya grabs')))).toHaveLength(1);
 expect(JSON.stringify(script)).toContain('BOB FINAL');
 } finally {p.destroy();d.destroy();await u.ctx.close();}
});
test('B43 changing and removing password rechecks already unlocked sockets',async({page,browser},info)=>{
 const {projectId,docId}=await fixture(page);const u=await member(page,browser,projectId,'editor');
 const ownerToken=(await page.context().cookies()).find(x=>x.name.includes('session'))!.value;
 const token=(await u.ctx.cookies()).find(x=>x.name.includes('session'))!.value;
 const docs:Y.Doc[]=[],providers:HocuspocusProvider[]=[];
 async function connect(t:string){const d=new Y.Doc();docs.push(d);const p=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name:`project:${projectId}`,document:d,token:t,WebSocketPolyfill:WebSocket});providers.push(p);await expect.poll(()=>p.isSynced).toBe(true);return d;}
 try {
 expect((await page.request.patch(`/api/projects/${projectId}`,{data:{password:'first'}})).status()).toBe(200);
 expect((await u.page.request.post(`/api/projects/${projectId}/unlock`,{data:{password:'first'}})).status()).toBe(200);
 const owner=await connect(ownerToken),client=await connect(token);const text=client.getText('qa12b-live');text.insert(0,'allowed');await expect.poll(()=>owner.getText('qa12b-live').toString()).toBe('allowed');
 expect((await page.request.patch(`/api/projects/${projectId}`,{data:{password:'second'}})).status()).toBe(200);
 text.insert(text.length,' FORBIDDEN');await page.waitForTimeout(700);expect(owner.getText('qa12b-live').toString()).toBe('allowed');
 expect((await u.page.request.get(`/api/docs/${docId}/script`)).status()).toBe(423);
 expect((await u.page.request.post(`/api/projects/${projectId}/unlock`,{data:{password:'first'}})).status()).toBe(401);
 expect((await u.page.request.post(`/api/projects/${projectId}/unlock`,{data:{password:'second'}})).status()).toBe(200);
 const unlocked=await connect(token);unlocked.getText('qa12b-live').insert(0,'again ');await expect.poll(()=>owner.getText('qa12b-live').toString()).toBe('again allowed');
 expect((await page.request.patch(`/api/projects/${projectId}`,{data:{password:null}})).status()).toBe(200);
 unlocked.getText('qa12b-live').insert(0,'removed ');await expect.poll(()=>owner.getText('qa12b-live').toString()).toBe('removed again allowed');
 await page.screenshot({path:info.outputPath('password-lifecycle.png')});
 }finally{providers.forEach(p=>p.destroy());docs.forEach(d=>d.destroy());await u.ctx.close();}
});
test('B19 B37 editor restoring snapshot preserves locked line without unlocked duplicate',async({page,browser},info)=>{
 const {projectId,docId}=await fixture(page);const u=await member(page,browser,projectId,'editor');
 try {
 const old=(await(await page.request.get(`/api/docs/${docId}/script`)).json()).script;
 const target=old.blocks.find((b:any)=>b.runs?.some((r:any)=>r.text.includes('Maya grabs')));
 const response=await page.request.post(`/api/docs/${docId}/snapshots`,{data:{name:'Before lock'}});expect(response.status()).toBe(200);const {snapshot}=await response.json();
 await page.locator('.pm-script:visible .el-action').filter({hasText:'Maya grabs'}).click();await cmd(page,'Lock / unlock line');await expect(page.locator('.locked-me')).toBeVisible();
 await select(page,'red umbrella');await page.keyboard.insertText('BOB FINAL umbrella');await expect(page.locator('.pm-script:visible')).toContainText('BOB FINAL');await page.waitForTimeout(500);
 expect((await u.page.request.post(`/api/docs/${docId}/restore`,{data:{ref:`s${snapshot.id}`}})).status()).toBe(200);
 await page.waitForTimeout(700);await page.screenshot({path:info.outputPath('snapshot-locked-duplicate.png')});
 const script=(await(await page.request.get(`/api/docs/${docId}/script`)).json()).script;
 expect.soft(script.blocks.filter((b:any)=>b.id===target.id)).toHaveLength(1);
 expect(script.blocks.filter((b:any)=>b.runs?.some((r:any)=>r.text.includes('Maya grabs')))).toHaveLength(1);
 expect(JSON.stringify(script)).toContain('BOB FINAL');
 }finally{await u.ctx.close();}
});
