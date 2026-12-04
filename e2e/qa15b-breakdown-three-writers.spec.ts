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


test('B13 B18 B27 B33 three writers with split panes paste selection and reload converge',async({page,browser},info)=>{
 const {projectId,docId}=await fixture(page);const b=await member(page,browser,projectId,'editor');
 // member() emails depend on milliseconds, so keep creation sequential.
 const c=await member(page,browser,projectId,'editor');
 try {
 for(const p of [b.page,c.page]) {await p.goto(`/p/${projectId}/d/${docId}`);await expect(p.locator('.pm-script:visible')).toBeVisible();}
 for(const p of [page,b.page,c.page]) await openBreakdown(p);
 await page.getByLabel('Notes for this scene').fill('anchor omega');
 for(const p of [b.page,c.page]) await expect(p.getByLabel('Notes for this scene')).toHaveValue('anchor omega');
 await page.getByRole('button',{name:'Split right',exact:true}).click();
 const a=page.getByLabel('Notes for this scene').first(),bn=b.page.getByLabel('Notes for this scene'),cn=c.page.getByLabel('Notes for this scene');
 await Promise.all([a,bn,cn].map(async(n,i)=>{await n.focus();await n.press('End');await n.pressSequentially([' ALICE',' BOB',' CAROL'][i],{delay:40});}));
 const chars=(s:string)=>[...s].sort().join('');
 for(const n of [a,bn,cn])await expect.poll(async()=>chars(await n.inputValue())).toBe(chars('anchor omega ALICE BOB CAROL'));
 const merged=await a.inputValue();await expect(page.getByLabel('Notes for this scene').nth(1)).toHaveValue(merged);
 await c.page.reload();await expect(c.page.getByLabel('Notes for this scene')).toHaveValue(merged);
 // Let the typing undo capture window close before starting a separate paste step.
 await page.waitForTimeout(650);await a.focus();await a.evaluate((e:HTMLTextAreaElement)=>e.setSelectionRange(0,6));await page.keyboard.insertText('PASTED');
 await expect(bn).toHaveValue(/^PASTED/);await a.press('Control+z');await expect(bn).toHaveValue(merged);
 await a.press('Control+Shift+z');await expect(bn).toHaveValue(/^PASTED/);
 await page.screenshot({path:info.outputPath('three-writers-split.png')});
 }finally{await b.ctx.close();await c.ctx.close();}
});
