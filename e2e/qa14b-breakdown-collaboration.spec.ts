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
test('B48 removed member can edit again in the same browser session after re-add',async({page,browser},info)=>{
 const {projectId,docId}=await fixture(page); const u=await member(page,browser,projectId,'editor');
 try {
 await u.page.goto(`/p/${projectId}/d/${docId}`);await expect(u.page.locator('.pm-script:visible')).toBeVisible();await openBreakdown(page);await openBreakdown(u.page);
 const notes=u.page.getByLabel('Notes for this scene');await notes.fill('before removal');await expect(page.getByLabel('Notes for this scene')).toHaveValue('before removal');
 const {user}=await(await u.page.request.get('/api/me')).json();expect((await page.request.delete(`/api/projects/${projectId}/members/${user.id}`)).ok()).toBe(true);
 await expect(u.page.getByText(/access.*removed|no longer.*access/i).first()).toBeVisible();
 expect((await page.request.post(`/api/projects/${projectId}/members`,{data:{email:user.email,role:'editor'}})).ok()).toBe(true);
 await u.page.goto(`/p/${projectId}/d/${docId}`);await expect(u.page.locator('.pm-script:visible')).toBeVisible();await openBreakdown(u.page);
 await u.page.getByLabel('Notes for this scene').fill('restored access');await expect(page.getByLabel('Notes for this scene')).toHaveValue('restored access');await u.page.screenshot({path:info.outputPath('restored-member.png')});
 }finally{await u.ctx.close();}
});
test('B27 B33 two panes preserve a selection during remote deletion and independent undo redo',async({page,browser},info)=>{
 const {projectId,docId}=await fixture(page);const u=await member(page,browser,projectId,'editor');
 try{
 await u.page.goto(`/p/${projectId}/d/${docId}`);await expect(u.page.locator('.pm-script:visible')).toBeVisible();await openBreakdown(page);await openBreakdown(u.page);
 await page.getByLabel('Notes for this scene').fill('alpha beta gamma omega');await expect(u.page.getByLabel('Notes for this scene')).toHaveValue('alpha beta gamma omega');await page.getByRole('button',{name:'Split right',exact:true}).click();
 const a=page.getByLabel('Notes for this scene').nth(0),pane=page.getByLabel('Notes for this scene').nth(1),b=u.page.getByLabel('Notes for this scene');
 await a.evaluate((e:HTMLTextAreaElement)=>e.setSelectionRange(17,22));
 await b.focus();await b.evaluate((e:HTMLTextAreaElement)=>e.setSelectionRange(6,17));await b.press('Backspace');await expect(a).toHaveValue('alpha omega');
 expect(await a.evaluate((e:HTMLTextAreaElement)=>e.value.slice(e.selectionStart,e.selectionEnd))).toBe('omega');
 await a.focus();await page.keyboard.insertText('pasted');await expect(b).toHaveValue('alpha pasted');await expect(pane).toHaveValue('alpha pasted');
 await a.press('Control+z');await expect(b).toHaveValue('alpha omega');await a.press('Control+Shift+z');await expect(b).toHaveValue('alpha pasted');
 await b.press('Control+z');await expect(a).toHaveValue('alpha beta gamma pasted');await page.screenshot({path:info.outputPath('selection-delete-undo.png')});
 }finally{await u.ctx.close();}
});

test('B11 B43 B48 demotion and promotion over an open page switch breakdown and element page editing without reload',async({page,browser},info)=>{
 const {projectId,docId}=await fixture(page);const u=await member(page,browser,projectId,'editor');
 try{
 const {user}=await(await u.page.request.get('/api/me')).json();
 await openBreakdown(page);await page.getByLabel('Element to add to this scene').fill('Kettle');await page.getByRole('article').first().getByRole('button',{name:'Add',exact:true}).click();
 await u.page.goto(`/p/${projectId}/d/${docId}`);await expect(u.page.locator('.pm-script:visible')).toBeVisible();await openBreakdown(u.page);
 const notes=u.page.getByLabel('Notes for this scene');await expect(notes).toBeEditable();
 const setRole=async(role:string)=>expect((await page.request.patch(`/api/projects/${projectId}/members/${user.id}`,{data:{role}})).ok()).toBe(true);
 await setRole('viewer');
 await expect(notes).not.toBeEditable();await expect(u.page.getByLabel('Element to add to this scene')).toHaveCount(0);
 await expect(u.page.getByRole('button',{name:/Remove Kettle from this scene/})).toHaveCount(0);
 await u.page.screenshot({path:info.outputPath('demoted-breakdown.png')});
 await setRole('editor');
 await expect(notes).toBeEditable();await notes.fill('promoted again');await expect(page.getByLabel('Notes for this scene')).toHaveValue('promoted again');
 await u.page.getByRole('button',{name:'Kettle',exact:true}).first().click();const source=u.page.getByLabel('Source',{exact:true});await expect(source).toBeEnabled();
 await setRole('viewer');await expect(source).toBeDisabled();await u.page.screenshot({path:info.outputPath('demoted-element.png')});
 await setRole('editor');await expect(source).toBeEnabled();await source.fill('prop shop');await source.blur();
 await page.getByRole('button',{name:'Kettle',exact:true}).first().click();await expect(page.getByLabel('Source',{exact:true})).toHaveValue('prop shop');
 }finally{await u.ctx.close();}
});

test('B48 a member viewing the breakdown is told within 20 seconds that a group deletion removed access',async({page,browser},info)=>{
 test.setTimeout(60_000);
 const {projectId,docId}=await fixture(page);const email=`qa14b-g-${Date.now()}@example.com`;const u=await newUserContext(browser,'Grouped',email);
 try{
 const {group}=await(await page.request.post('/api/groups',{data:{name:`QA14b ${Date.now()}`}})).json();
 expect((await page.request.post(`/api/groups/${group.id}/members`,{data:{email}})).ok()).toBe(true);
 expect((await page.request.patch(`/api/projects/${projectId}`,{data:{groupId:group.id,groupRole:'editor'}})).ok()).toBe(true);
 await u.page.goto(`/p/${projectId}/d/${docId}`);await expect(u.page.locator('.pm-script:visible')).toBeVisible();await openBreakdown(u.page);await openBreakdown(page);
 expect((await page.request.delete(`/api/groups/${group.id}`)).ok()).toBe(true);
 await page.getByLabel('Notes for this scene').fill('after the group was deleted');
 await page.waitForTimeout(3000);
 // builder: revocation removes this field; bound the read so its intended '(gone)' fallback runs before the test timeout.
 const leaked=await u.page.getByLabel('Notes for this scene').inputValue({timeout:500}).catch(()=>'(gone)');
 await u.page.screenshot({path:info.outputPath('group-deleted.png')});
 expect(leaked,'removed member still sees notes typed after the group was deleted').not.toContain('after the group was deleted');
 await expect(u.page.getByText(/access.*removed/i).first()).toBeVisible({timeout:20_000});
 }finally{await u.ctx.close();}
});

for (const change of ['demoted to viewer','removed'] as const) test(`B43 B48 offline breakdown edits do not land after the member was ${change} while offline`,async({page,browser},info)=>{
 const {projectId,docId}=await fixture(page);const u=await member(page,browser,projectId,'editor');
 try{
 const {user}=await(await u.page.request.get('/api/me')).json();
 await u.page.goto(`/p/${projectId}/d/${docId}`);await expect(u.page.locator('.pm-script:visible')).toBeVisible();await openBreakdown(u.page);await openBreakdown(page);
 await u.page.getByLabel('Notes for this scene').fill('online words');await expect(page.getByLabel('Notes for this scene')).toHaveValue('online words');
 await u.ctx.setOffline(true);
 await u.page.getByLabel('Notes for this scene').fill('online words OFFLINE EDIT');
 await u.page.getByLabel('Element to add to this scene').fill('Smuggled crate');await u.page.getByRole('article').first().getByRole('button',{name:'Add',exact:true}).click();
 if(change==='removed')expect((await page.request.delete(`/api/projects/${projectId}/members/${user.id}`)).ok()).toBe(true);
 else expect((await page.request.patch(`/api/projects/${projectId}/members/${user.id}`,{data:{role:'viewer'}})).ok()).toBe(true);
 await u.ctx.setOffline(false);await page.waitForTimeout(4000);
 await u.page.screenshot({path:info.outputPath('after-reconnect.png')});
 await page.reload();await openBreakdown(page);
 await expect(page.getByLabel('Notes for this scene')).toHaveValue('online words');
 await expect(page.getByText('Smuggled crate',{exact:false})).toHaveCount(0);
 }finally{await u.ctx.close();}
});

test('B11 UX a member demoted while offline is not left looking at rejected edits as if saved',async({page,browser},info)=>{
 const {projectId,docId}=await fixture(page);const u=await member(page,browser,projectId,'editor');
 try{
 const {user}=await(await u.page.request.get('/api/me')).json();
 await u.page.goto(`/p/${projectId}/d/${docId}`);await expect(u.page.locator('.pm-script:visible')).toBeVisible();await openBreakdown(u.page);
 // builder: openBreakdown only dispatches the shortcut. Load the editable sheet before cutting the network.
 const notesField=u.page.getByLabel('Notes for this scene');
 await expect(notesField).toBeEditable();
 await u.ctx.setOffline(true);await notesField.fill('OFFLINE EDIT');
 await expect(notesField).toHaveValue('OFFLINE EDIT');
 expect((await page.request.patch(`/api/projects/${projectId}/members/${user.id}`,{data:{role:'viewer'}})).ok()).toBe(true);
 await u.ctx.setOffline(false);await page.waitForTimeout(5000);
 const notes=await u.page.getByLabel('Notes for this scene').inputValue();
 const told=await u.page.getByText(/not saved|were not saved|discarded|could not be saved|rejected/i).count();
 await u.page.screenshot({path:info.outputPath('demoted-offline.png')});
 expect(notes==='' || told>0,'rejected offline notes still shown as the sheet\'s notes, with no message').toBe(true);
 await expect(u.page.getByText(/Syncing/)).toHaveCount(0);
 }finally{await u.ctx.close();}
});
