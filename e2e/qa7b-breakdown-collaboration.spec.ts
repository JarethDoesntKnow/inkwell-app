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
async function member(page:Page,browser:any,pid:string,role:string) { const email=`qa7b-${role}-${Date.now()}@example.com`; const u=await newUserContext(browser,role,email); expect((await page.request.post(`/api/projects/${pid}/members`,{data:{email,role}})).status()).toBe(200); return u; }

test('B18 remote prefix preserves collapsed caret and subsequent typing',async({page,browser})=>{
 const {projectId,docId}=await fixture(page);const u=await member(page,browser,projectId,'editor');await u.page.goto(`/p/${projectId}/d/${docId}`);await expect(u.page.locator('.pm-script:visible')).toBeVisible();await openBreakdown(page);await openBreakdown(u.page);
 const a=page.getByLabel('Notes for this scene'),b=u.page.getByLabel('Notes for this scene');await a.pressSequentially('alpha omega');await expect(b).toHaveValue('alpha omega');await a.focus();await a.evaluate((el:HTMLTextAreaElement)=>el.setSelectionRange(6,6));await b.focus();await b.press('Control+Home');await b.pressSequentially('Bob ');await expect(a).toHaveValue('Bob alpha omega');await page.waitForTimeout(100);
 await page.screenshot({path:`${process.env.E2E_OUT}/caret.png`});
 expect(await a.evaluate((el:HTMLTextAreaElement)=>[el.selectionStart,el.selectionEnd])).toEqual([10,10]);await a.pressSequentially('Alice ');await expect(b).toHaveValue('Bob alpha Alice omega');await u.ctx.close();
});
test('B20 Ctrl+Z inside notes undoes typing',async({page})=>{
 await fixture(page);await openBreakdown(page);const a=page.getByLabel('Notes for this scene');await a.click();await a.pressSequentially('Typing to undo');await expect(a).toHaveValue('Typing to undo');await a.press('Control+z');await expect(a).not.toHaveValue('Typing to undo');await a.press('Control+Shift+z');await expect(a).toHaveValue('Typing to undo');
});
test('B11 forged new bdnote and tag keys cannot be persisted by viewer',async({page,browser})=>{
 const {projectId,docId}=await fixture(page);const u=await member(page,browser,projectId,'viewer');const token=(await u.ctx.cookies()).find(x=>x.name.includes('session'))!.value;const ownerToken=(await page.context().cookies()).find(x=>x.name.includes('session'))!.value;
 for(const name of [`project:${projectId}`,`doc:${docId}`]) {
 const d=new Y.Doc();const p=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name,document:d,token,WebSocketPolyfill:WebSocket});
 try {await expect.poll(()=>p.isSynced).toBe(true);d.getText(`bdnote:${docId}|forged`).insert(0,'MALICIOUS');d.getMap('meta').set('tag:forged',{id:'forged',name:'MALICIOUS',category:'Props'});d.getMap('elements').set('props:forged',{name:'MALICIOUS'});await page.waitForTimeout(700);
 const clean=new Y.Doc();const observer=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name,document:clean,token:ownerToken,WebSocketPolyfill:WebSocket});try {await expect.poll(()=>observer.isSynced).toBe(true);expect(clean.getText(`bdnote:${docId}|forged`).toString()).toBe('');expect(clean.getMap('meta').has('tag:forged')).toBe(false);expect(clean.getMap('elements').has('props:forged')).toBe(false);}finally{observer.destroy();clean.destroy();}
 }finally{p.destroy();d.destroy();}
 }await u.ctx.close();
});
test('B19 locked line refuses text formatting and line type changes',async({page,browser})=>{
 const {projectId,docId}=await fixture(page);const u=await member(page,browser,projectId,'editor');await u.page.goto(`/p/${projectId}/d/${docId}`);await expect(u.page.locator('.pm-script:visible')).toBeVisible();await page.locator('.pm-script:visible .el-action').first().click();await cmd(page,'Lock / unlock line');const line=u.page.locator('.pm-script:visible .el-action.locked-other');await expect(line).toBeVisible();
 const before=await line.innerHTML();await select(u.page,'red umbrella');await u.page.keyboard.press('Control+b');await u.page.keyboard.type('DESTROY');await u.page.keyboard.press('Tab');expect(await line.innerHTML()).toBe(before);await u.ctx.close();
});
test('B18 three editors including offline notes converge through reload',async({page,browser})=>{
 const {projectId,docId}=await fixture(page);const b=await member(page,browser,projectId,'editor');const c=await member(page,browser,projectId,'editor');
 for(const p of [b.page,c.page]){await p.goto(`/p/${projectId}/d/${docId}`);await expect(p.locator('.pm-script:visible')).toBeVisible();}for(const p of [page,b.page,c.page])await openBreakdown(p);
 // builder: the shortcut starts a lazy load. Wait for the peer's notes view before disconnecting it.
 await expect(c.page.getByLabel('Notes for this scene')).toBeEditable();
 await c.ctx.setOffline(true);await Promise.all([page.getByLabel('Notes for this scene').pressSequentially('ALICE contribution\n'),b.page.getByLabel('Notes for this scene').pressSequentially('BOB contribution\n'),c.page.getByLabel('Notes for this scene').pressSequentially('CAROL contribution\n')]);await c.ctx.setOffline(false);
 await page.waitForTimeout(2000);await page.screenshot({path:`${process.env.E2E_OUT}/three-editors.png`});const merged=await page.getByLabel('Notes for this scene').inputValue();await page.reload();await openBreakdown(page);await expect(page.getByLabel('Notes for this scene')).toHaveValue(merged);expect([...merged].sort().join('')).toBe([...'ALICE contribution\nBOB contribution\nCAROL contribution\n'].sort().join(''));for(const p of [page,b.page,c.page])for(const word of ['ALICE','BOB','CAROL'])await expect(p.getByLabel('Notes for this scene')).toHaveValue(new RegExp(word));
 await page.reload();await openBreakdown(page);const value=await page.getByLabel('Notes for this scene').inputValue();for(const word of ['ALICE','BOB','CAROL'])expect(value.split(word)).toHaveLength(2);await page.screenshot({path:`${process.env.E2E_OUT}/three-editors.png`});await b.ctx.close();await c.ctx.close();
});
test('B7 review while disconnected does not hide concurrent scene edits',async({page,browser})=>{
 const {projectId,docId}=await fixture(page);const u=await member(page,browser,projectId,'editor');await u.page.goto(`/p/${projectId}/d/${docId}`);await expect(u.page.locator('.pm-script:visible')).toBeVisible();await openBreakdown(page);await page.getByLabel('Notes for this scene').fill('Continuity');await page.waitForTimeout(1300);
 const edit=async(text:string)=>u.page.locator('.pm-script:visible').evaluate((root,text)=>{const v=(root as any).inkView;let at=0;v.state.doc.forEach((n:any,pos:number)=>{if(!at&&n.attrs.type==='action')at=pos+n.nodeSize-1;});v.dispatch(v.state.tr.insertText(text,at));},text);
 await edit(' First.');const sheet=page.getByRole('article').first();await expect(sheet.getByRole('alert')).toBeVisible();await page.context().setOffline(true);await edit(' Concurrent.');await sheet.getByRole('button',{name:'Mark reviewed',exact:true}).click();await page.context().setOffline(false);await expect(sheet.getByRole('alert')).toBeVisible({timeout:15000});await page.reload();await openBreakdown(page);await expect(page.getByRole('article').first().getByRole('alert')).toBeVisible();await u.ctx.close();
});
