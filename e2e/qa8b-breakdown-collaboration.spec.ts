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
async function member(page:Page,browser:any,pid:string,role:string) { const email=`qa8b-${role}-${Date.now()}@example.com`; const u=await newUserContext(browser,role,email); expect((await page.request.post(`/api/projects/${pid}/members`,{data:{email,role}})).status()).toBe(200); return u; }

test('B11 forged new bdnote and tag keys cannot be persisted by viewer',async({page,browser})=>{
 const {projectId,docId}=await fixture(page);const u=await member(page,browser,projectId,'viewer');const token=(await u.ctx.cookies()).find(x=>x.name.includes('session'))!.value;const ownerToken=(await page.context().cookies()).find(x=>x.name.includes('session'))!.value;
 for(const name of [`project:${projectId}`,`doc:${docId}`]) {
 const d=new Y.Doc();const p=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name,document:d,token,WebSocketPolyfill:WebSocket});
 try {await expect.poll(()=>p.isSynced).toBe(true);d.getText(`bdnote:${docId}|forged`).insert(0,'MALICIOUS');d.getMap('meta').set('tag:forged',{id:'forged',name:'MALICIOUS',category:'Props'});d.getMap('elementFields').set('props:forged|source','MALICIOUS');d.getMap('elementAliases').set('props:forged',{name:'MALICIOUS',category:'props'});d.getMap('meta').set('alias:props:forged',{name:'MALICIOUS',category:'props'});d.getMap('elements').set('props:forged',{name:'MALICIOUS'});await page.waitForTimeout(700);
 const clean=new Y.Doc();const observer=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name,document:clean,token:ownerToken,WebSocketPolyfill:WebSocket});try {await expect.poll(()=>observer.isSynced).toBe(true);expect(clean.getText(`bdnote:${docId}|forged`).toString()).toBe('');expect(clean.getMap('meta').has('tag:forged')).toBe(false);expect(clean.getMap('elementFields').size).toBe(0);expect(clean.getMap('elementAliases').size).toBe(0);expect(clean.getMap('meta').has('alias:props:forged')).toBe(false);expect(clean.getMap('elements').has('props:forged')).toBe(false);}finally{observer.destroy();clean.destroy();}
 }finally{p.destroy();d.destroy();}
 }await u.ctx.close();
});

test('B27 selected words stay selected through remote prefix and deletion',async({page,browser})=>{
 const {projectId,docId}=await fixture(page);const u=await member(page,browser,projectId,'editor');await u.page.goto(`/p/${projectId}/d/${docId}`);await expect(u.page.locator('.pm-script:visible')).toBeVisible();await openBreakdown(page);await openBreakdown(u.page);
 const a=page.getByLabel('Notes for this scene'),b=u.page.getByLabel('Notes for this scene');await a.pressSequentially('alpha beta gamma');await expect(b).toHaveValue('alpha beta gamma');await a.focus();await a.evaluate((e:HTMLTextAreaElement)=>e.setSelectionRange(6,10));await b.press('Control+Home');await b.pressSequentially('prefix ');await expect(a).toHaveValue('prefix alpha beta gamma');expect(await a.evaluate((e:HTMLTextAreaElement)=>e.value.slice(e.selectionStart,e.selectionEnd))).toBe('beta');
 await b.evaluate((e:HTMLTextAreaElement)=>e.setSelectionRange(0,7));await b.press('Backspace');await expect(a).toHaveValue('alpha beta gamma');expect(await a.evaluate((e:HTMLTextAreaElement)=>e.value.slice(e.selectionStart,e.selectionEnd))).toBe('beta');await page.screenshot({path:`${process.env.E2E_OUT}/qa8b-selection.png`});await u.ctx.close();
});
test('B20 notes undo after remote insertion preserves remote work',async({page,browser})=>{
 const {projectId,docId}=await fixture(page);const u=await member(page,browser,projectId,'editor');await u.page.goto(`/p/${projectId}/d/${docId}`);await expect(u.page.locator('.pm-script:visible')).toBeVisible();await openBreakdown(page);await openBreakdown(u.page);const a=page.getByLabel('Notes for this scene'),b=u.page.getByLabel('Notes for this scene');await a.pressSequentially('Alice');await expect(b).toHaveValue('Alice');await b.press('Control+End');await b.pressSequentially(' Bob');await expect(a).toHaveValue('Alice Bob');await a.press('Control+End');await page.keyboard.insertText(' Carol');await expect(b).toHaveValue('Alice Bob Carol');await a.press('Control+z');await expect(a).toHaveValue('Alice Bob');await expect(b).toHaveValue('Alice Bob');await a.press('Control+Shift+z');await expect(a).toHaveValue('Alice Bob Carol');await page.screenshot({path:`${process.env.E2E_OUT}/qa8b-undo.png`});await u.ctx.close();
});
test('B18 replacing selection across remote words converges and survives reload',async({page,browser})=>{
 const {projectId,docId}=await fixture(page);const u=await member(page,browser,projectId,'editor');await u.page.goto(`/p/${projectId}/d/${docId}`);await expect(u.page.locator('.pm-script:visible')).toBeVisible();await openBreakdown(page);await openBreakdown(u.page);const a=page.getByLabel('Notes for this scene'),b=u.page.getByLabel('Notes for this scene');await a.pressSequentially('alpha omega');await expect(b).toHaveValue('alpha omega');await b.evaluate((e:HTMLTextAreaElement)=>e.setSelectionRange(6,6));await b.pressSequentially('BOB ');await expect(a).toHaveValue('alpha BOB omega');await a.focus();await a.evaluate((e:HTMLTextAreaElement)=>e.setSelectionRange(3,12));await page.keyboard.insertText('📋 pasted\n');await expect(b).toHaveValue('alp📋 pasted\nega');await page.reload();await openBreakdown(page);await expect(page.getByLabel('Notes for this scene')).toHaveValue('alp📋 pasted\nega');await page.screenshot({path:`${process.env.E2E_OUT}/qa8b-paste.png`});await u.ctx.close();
});
test('B24 offline field edit during rename reaches renamed element',async({page,browser})=>{
 const {projectId,docId}=await fixture(page);await breakdownMode(page);await tag(page,'red umbrella','Props');await openBreakdown(page);await page.getByRole('button',{name:'Red umbrella',exact:true}).click();await page.getByLabel('Source',{exact:true}).fill('original');await page.getByLabel('Source',{exact:true}).blur();
 const u=await member(page,browser,projectId,'editor');await u.page.goto(`/p/${projectId}/d/${docId}`);await expect(u.page.locator('.pm-script:visible')).toBeVisible();await openBreakdown(u.page);await u.page.getByRole('button',{name:'Red umbrella',exact:true}).click();await expect(u.page.getByLabel('Source',{exact:true})).toHaveValue('original');await u.ctx.setOffline(true);
 await page.getByLabel('Element name',{exact:true}).fill('Copper umbrella');await page.getByLabel('Element name',{exact:true}).blur();await u.page.getByLabel('Source',{exact:true}).fill('new supplier');await u.page.getByLabel('Source',{exact:true}).blur();await u.ctx.setOffline(false);await page.waitForTimeout(2500);await page.screenshot({path:`${process.env.E2E_OUT}/qa8b-rename-field.png`});try{await expect(page.getByLabel('Source',{exact:true})).toHaveValue('new supplier');}finally{await u.ctx.close();}
});
test('B18 same words tagged concurrently retain both occurrences',async({page,browser})=>{
 const {projectId,docId}=await fixture(page);const u=await member(page,browser,projectId,'editor');await u.page.goto(`/p/${projectId}/d/${docId}`);await expect(u.page.locator('.pm-script:visible')).toBeVisible();await breakdownMode(page);await breakdownMode(u.page);await u.ctx.setOffline(true);await tag(page,'red umbrella','Props','Rain prop');await tag(u.page,'red umbrella','Wardrobe','Rain costume');await u.ctx.setOffline(false);await page.waitForTimeout(3000);
 const script=(await(await page.request.get(`/api/docs/${docId}/script`)).json()).script;const ids=script.meta.tags.filter((t:any)=>['Rain prop','Rain costume'].includes(t.name)).map((t:any)=>t.id);expect(ids).toHaveLength(2);const used=(script.blocks as any[]).flatMap(b=>(b.runs||[]).flatMap((r:any)=>r.tags||[]));await page.screenshot({path:`${process.env.E2E_OUT}/qa8b-same-words.png`});try{expect(used).toEqual(expect.arrayContaining(ids));}finally{await u.ctx.close();}
});
