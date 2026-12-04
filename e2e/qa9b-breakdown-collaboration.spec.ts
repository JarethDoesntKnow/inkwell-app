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
async function member(page:Page,browser:any,pid:string,role:string) { const email=`qa9b-${role}-${Date.now()}@example.com`; const u=await newUserContext(browser,role,email); expect((await page.request.post(`/api/projects/${pid}/members`,{data:{email,role}})).status()).toBe(200); return u; }

test('B20 rename is undone and redone by its author',async({page},info)=>{
 await fixture(page);await breakdownMode(page);await tag(page,'red umbrella','Props');await openBreakdown(page);await page.getByRole('button',{name:'Red umbrella',exact:true}).click();
 await page.getByLabel('Element name',{exact:true}).fill('Copper umbrella');await page.getByLabel('Element name',{exact:true}).blur();await expect(page.getByLabel('Element name',{exact:true})).toHaveValue('Copper umbrella');
 await cmd(page,'Undo');await openBreakdown(page);await page.screenshot({path:info.outputPath('qa9b-rename-undo.png')});await expect(page.getByRole('button',{name:'Red umbrella',exact:true})).toBeVisible();
 await cmd(page,'Redo');await expect(page.getByRole('button',{name:'Copper umbrella',exact:true})).toBeVisible();
});
test('B33 split notes paste delete and undo preserve the other pane',async({page},info)=>{
 await fixture(page);await openBreakdown(page);await page.getByLabel('Notes for this scene').pressSequentially('alpha omega');await page.getByRole('button',{name:'Split right',exact:true}).click();const n=page.getByLabel('Notes for this scene');await expect(n).toHaveCount(2);await expect(n.nth(1)).toHaveValue('alpha omega');
 await n.nth(0).focus();await n.nth(0).evaluate((e:HTMLTextAreaElement)=>e.setSelectionRange(6,11));await n.nth(1).press('Control+Home');await page.keyboard.insertText('prefix ');await expect(n.nth(0)).toHaveValue('prefix alpha omega');await n.nth(0).focus();await page.screenshot({path:info.outputPath('qa9b-split-selection.png')});expect(await n.nth(0).evaluate((e:HTMLTextAreaElement)=>e.value.slice(e.selectionStart,e.selectionEnd))).toBe('omega');await n.nth(0).focus();await page.keyboard.insertText('pasted');await expect(n.nth(1)).toHaveValue('prefix alpha pasted');await n.nth(0).press('Control+z');await expect(n.nth(1)).toHaveValue('prefix alpha omega');await page.screenshot({path:info.outputPath('qa9b-split.png')});
});
test('B11 commenter cannot forge notes tags aliases records or fields',async({page,browser})=>{
 const {projectId,docId}=await fixture(page);const u=await member(page,browser,projectId,'commenter');const token=(await u.ctx.cookies()).find(x=>x.name.includes('session'))!.value;const ownerToken=(await page.context().cookies()).find(x=>x.name.includes('session'))!.value;
 for(const name of [`project:${projectId}`,`doc:${docId}`]) {
 const d=new Y.Doc();const p=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name,document:d,token,WebSocketPolyfill:WebSocket});
 try {await expect.poll(()=>p.isSynced).toBe(true);d.getText(`bdnote:${docId}|forged`).insert(0,'MALICIOUS');d.getMap('meta').set('tag:forged',{id:'forged',name:'MALICIOUS',category:'Props'});d.getMap('elementFields').set('props:forged|source','MALICIOUS');d.getMap('elementAliases').set('props:forged',{name:'MALICIOUS',category:'props'});d.getMap('meta').set('alias:props:forged',{name:'MALICIOUS',category:'props'});d.getMap('elements').set('props:forged',{name:'MALICIOUS'});await page.waitForTimeout(700);
 const clean=new Y.Doc();const observer=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name,document:clean,token:ownerToken,WebSocketPolyfill:WebSocket});try {await expect.poll(()=>observer.isSynced).toBe(true);expect(clean.getText(`bdnote:${docId}|forged`).toString()).toBe('');expect(clean.getMap('meta').has('tag:forged')).toBe(false);expect(clean.getMap('elementFields').size).toBe(0);expect(clean.getMap('elementAliases').size).toBe(0);expect(clean.getMap('meta').has('alias:props:forged')).toBe(false);expect(clean.getMap('elements').has('props:forged')).toBe(false);}finally{observer.destroy();clean.destroy();}
 }finally{p.destroy();d.destroy();}
 }await u.ctx.close();
});

test('B19 offline stale editor cannot change a line locked before their edit',async({page,browser},info)=>{
 const {projectId,docId}=await fixture(page);const u=await member(page,browser,projectId,'editor');try{
 await u.page.goto(`/p/${projectId}/d/${docId}`);await expect(u.page.locator('.pm-script:visible')).toBeVisible();await u.ctx.setOffline(true);
 await page.locator('.pm-script:visible .el-action').first().click();await cmd(page,'Lock / unlock line');await expect(page.locator('.pm-script:visible .el-action.locked-me')).toBeVisible();
 await select(u.page,'red umbrella');await u.page.keyboard.insertText('STOLEN WORDS');await u.ctx.setOffline(false);await expect(u.page.getByText('Saved & synced')).toBeVisible({timeout:15000});await page.waitForTimeout(1000);await page.screenshot({path:info.outputPath('qa9b-offline-lock.png')});await expect(page.locator('.pm-script:visible .el-action').first()).toContainText('red umbrella');
 }finally{await u.ctx.close();}
});
