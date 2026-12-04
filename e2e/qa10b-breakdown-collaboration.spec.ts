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
async function member(page:Page,browser:any,pid:string,role:string) { const email=`qa10b-${role}-${Date.now()}@example.com`; const u=await newUserContext(browser,role,email); expect((await page.request.post(`/api/projects/${pid}/members`,{data:{email,role}})).status()).toBe(200); return u; }


test('B19 forged socket attributes cannot change a locked line',async({page,browser},info)=>{
 const {projectId,docId}=await fixture(page);const u=await member(page,browser,projectId,'editor');
 await page.locator('.pm-script:visible .el-action').first().click();await cmd(page,'Lock / unlock line');await expect(page.locator('.pm-script:visible .el-action.locked-me')).toBeVisible();
 const d=new Y.Doc();const token=(await u.ctx.cookies()).find(x=>x.name.includes('session'))!.value;
 const p=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name:`doc:${docId}`,document:d,token,WebSocketPolyfill:WebSocket});
 try{await expect.poll(()=>p.isSynced).toBe(true);const root=d.getXmlFragment('prosemirror');const line=root.toArray().find((x:any)=>x.getAttribute?.('lockedBy')) as Y.XmlElement;expect(line).toBeTruthy();
 line.setAttribute('type','scene');await page.waitForTimeout(1000);await page.screenshot({path:info.outputPath('forged-locked-line.png')});
 const script=(await(await page.request.get(`/api/docs/${docId}/script`)).json()).script;expect(script.blocks.find((b:any)=>b.runs?.some((r:any)=>r.text.includes('Maya grabs'))).type).toBe('action');
 }finally{p.destroy();d.destroy();await u.ctx.close();}
});
test('B20 notes undo immediately after remote insertion keeps remote text',async({page,browser},info)=>{
 const {projectId,docId}=await fixture(page);const u=await member(page,browser,projectId,'editor');try{
 await u.page.goto(`/p/${projectId}/d/${docId}`);await expect(u.page.locator('.pm-script:visible')).toBeVisible();await openBreakdown(page);await openBreakdown(u.page);
 const a=page.getByLabel('Notes for this scene'),b=u.page.getByLabel('Notes for this scene');await a.pressSequentially('ALICE');await expect(b).toHaveValue('ALICE');await b.press('Control+End');await b.pressSequentially(' BOB');await expect(a).toHaveValue('ALICE BOB');await a.press('Control+z');await page.screenshot({path:info.outputPath('undo-after-remote.png')});await expect(a).toHaveValue(' BOB');await expect(b).toHaveValue(' BOB');
 }finally{await u.ctx.close();}
});
test('B13 B18 three users type offline at same and distinct positions then reload',async({page,browser},info)=>{
 const {projectId,docId}=await fixture(page);const b=await member(page,browser,projectId,'editor'),c=await member(page,browser,projectId,'editor');try{
 for(const p of [b.page,c.page]){await p.goto(`/p/${projectId}/d/${docId}`);await expect(p.locator('.pm-script:visible')).toBeVisible();}for(const p of [page,b.page,c.page])await openBreakdown(p);
 const a=page.getByLabel('Notes for this scene'),bn=b.page.getByLabel('Notes for this scene'),cn=c.page.getByLabel('Notes for this scene');await a.pressSequentially('alpha omega');await expect(bn).toHaveValue('alpha omega');await expect(cn).toHaveValue('alpha omega');
 await b.ctx.setOffline(true);await c.ctx.setOffline(true);await a.evaluate((e:HTMLTextAreaElement)=>e.setSelectionRange(6,6));await bn.evaluate((e:HTMLTextAreaElement)=>e.setSelectionRange(6,6));await cn.press('Control+End');await Promise.all([a.pressSequentially('ALICE '),bn.pressSequentially('BOB '),cn.pressSequentially(' CAROL')]);await b.ctx.setOffline(false);await c.ctx.setOffline(false);
 await expect(a).toHaveValue(/CAROL/,{timeout:15000});const merged=await a.inputValue();for(const word of ['alpha','omega','ALICE','BOB','CAROL'])expect(merged).toContain(word);await expect(bn).toHaveValue(merged);await expect(cn).toHaveValue(merged);await page.screenshot({path:info.outputPath('three-users.png')});await page.reload();await openBreakdown(page);await expect(page.getByLabel('Notes for this scene')).toHaveValue(merged);
 }finally{await b.ctx.close();await c.ctx.close();}
});
