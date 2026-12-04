import {test,expect,type Page} from '@playwright/test';
import {asAdmin,newUserContext} from './helpers';

const SCRIPT='INT. ROOM - DAY\n\nA radio crackles.\n';
async function setup(page:Page,browser:any,name:string,role='editor'){
 await asAdmin(page);
 const {project}=await page.request.post('/api/projects',{data:{name}}).then(r=>r.json());
 const {document}=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Access.fountain',mimeType:'text/plain',buffer:Buffer.from(SCRIPT)}}}).then(r=>r.json());
 const email=`qa22b-${Date.now()}-${Math.random().toString(36).slice(2,6)}@example.com`,u=await newUserContext(browser,'Writer 22b',email);
 const {user}=await u.page.request.get('/api/me').then(r=>r.json());
 expect((await page.request.post(`/api/projects/${project.id}/members`,{data:{email,role}})).ok()).toBe(true);
 const url=`/p/${project.id}/d/${document.id}`;
 for(const p of [page,u.page]){await p.goto(url);await expect(p.locator('.pm-script:visible')).toContainText('radio');if(!await p.getByLabel('Notes for this scene').isVisible())await p.keyboard.press('Control+Alt+k');}
 return {project,document,email,u,user,url,mine:page.getByLabel('Notes for this scene'),theirs:u.page.getByLabel('Notes for this scene')};
}
const states=(p:Page)=>p.evaluate(()=>[...(window as any).__inkConns.values()].map((c:any)=>`${c.name.split(':')[0]}=${c.state}/u${c.provider.unsyncedChanges}`).join(' '));

for(const route of ['removed','disabled','password'] as const){
 test(`a viewer who made no edits sees no "not saved" error when access is ${route}`,async({page,browser},info)=>{
  const s=await setup(page,browser,`QA22b viewer ${route}`,'viewer');
  try{
   await s.mine.fill('Visible to viewer');await expect(s.theirs).toHaveValue('Visible to viewer');
   await s.u.page.waitForTimeout(1500);
   const before=await states(s.u.page);
   if(route==='removed')expect((await page.request.delete(`/api/projects/${s.project.id}/members/${s.user.id}`)).ok()).toBe(true);
   if(route==='disabled')expect((await page.request.patch(`/api/admin/users/${s.user.id}`,{data:{disabled:true}})).ok()).toBe(true);
   if(route==='password')expect((await page.request.patch(`/api/projects/${s.project.id}`,{data:{password:'hunter22b'}})).ok()).toBe(true);
   await s.u.page.waitForTimeout(4000);
   await s.u.page.screenshot({path:info.outputPath(`viewer-${route}.png`)});
   const after=await states(s.u.page).catch(()=>'(navigated)');
   console.log(route,'before',before,'after',after);
   await expect(s.u.page.getByText(/not saved/i),`viewer ${route}: ${before}`).toHaveCount(0);
  }finally{if(route==='disabled')await page.request.patch(`/api/admin/users/${s.user.id}`,{data:{disabled:false}});await s.u.ctx.close();}
 });
}

test('an editor demoted to viewer (no edits) and then removed sees no "not saved" error',async({page,browser},info)=>{
 const s=await setup(page,browser,'QA22b demote then remove');
 try{
  await s.mine.fill('Base');await expect(s.theirs).toHaveValue('Base');
  await s.theirs.fill('Editor wrote this');await expect(s.mine).toHaveValue('Editor wrote this');
  await s.u.page.waitForTimeout(1500);
  expect((await page.request.patch(`/api/projects/${s.project.id}/members/${s.user.id}`,{data:{role:'viewer'}})).ok()).toBe(true);
  await s.u.page.waitForTimeout(2500);
  await expect(s.u.page.getByText(/not saved/i)).toHaveCount(0);
  await s.mine.fill('Owner after demotion');await expect(s.theirs).toHaveValue('Owner after demotion');
  expect((await page.request.delete(`/api/projects/${s.project.id}/members/${s.user.id}`)).ok()).toBe(true);
  await s.u.page.waitForTimeout(4000);
  await s.u.page.screenshot({path:info.outputPath('demoted-removed.png')});
  await expect(s.u.page.getByText(/not saved/i)).toHaveCount(0);
 }finally{await s.u.ctx.close();}
});

// builder: fixed by waiting for the replacement script document to load before binding ProseMirror.
test('after a demotion reloaded the document, promotion lets the writer save new notes and script text again',async({page,browser},info)=>{
 test.setTimeout(150000);let step=0;const mark=(m:string)=>console.log('step',++step,m);
 const s=await setup(page,browser,'QA22b demote reload promote');
 try{
  await s.mine.fill('Baseline');await expect(s.theirs).toHaveValue('Baseline');
  await s.u.ctx.setOffline(true);await s.theirs.focus();await s.theirs.press('End');await s.theirs.pressSequentially(' REFUSED');
  const ed=s.u.page.locator('.pm-script:visible');const tab=(p:Page,n:string)=>p.getByRole('tab',{name:n,exact:true}).click();
  await tab(s.u.page,'Access');await ed.focus();await s.u.page.keyboard.press('Control+End');await s.u.page.keyboard.type(' OFFLINESCRIPT');await tab(s.u.page,'Breakdown: Access');
  expect((await page.request.patch(`/api/projects/${s.project.id}/members/${s.user.id}`,{data:{role:'viewer'}})).ok()).toBe(true);
  await s.u.ctx.setOffline(false);
  mark('demoted');await expect(s.u.page.getByText(/not saved/i).first()).toBeVisible({timeout:15000});
  mark('notice');await expect(s.theirs).toHaveValue('Baseline',{timeout:10000});
  await tab(s.u.page,'Access');await expect(ed).not.toContainText('OFFLINESCRIPT',{timeout:10000});await tab(s.u.page,'Breakdown: Access');
  mark('reloaded');await s.mine.fill('Owner while viewer');await expect(s.theirs).toHaveValue('Owner while viewer',{timeout:10000});
  expect((await page.request.patch(`/api/projects/${s.project.id}/members/${s.user.id}`,{data:{role:'editor'}})).ok()).toBe(true);
  mark('promoted');console.log(await states(s.u.page));await expect(s.theirs).toBeEditable({timeout:10000});mark('editable');
  await s.theirs.focus();await s.theirs.press('End');await s.theirs.pressSequentially(' PROMOTED');
  await expect(s.mine,'note typed after promotion must reach the owner').toHaveValue('Owner while viewer PROMOTED',{timeout:10000});
  mark('note saved');await tab(s.u.page,'Access');await ed.focus();await s.u.page.keyboard.press('Control+End');await s.u.page.keyboard.type(' AFTERPROMO');mark('typed script');await s.u.page.waitForTimeout(2000);console.log('user editor:',await ed.textContent());console.log(await s.u.page.evaluate(()=>JSON.stringify([...(window as any).__inkConns.entries()].map(([k,c]:any)=>[k,c.state,c.readOnly,c.provider.unsyncedChanges,c.provider.isSynced,!!c.replacedBy,c.refs,c.ydoc.clientID]))));
  await tab(page,'Access');await expect(page.locator('.pm-script:visible'),'script typed after promotion must reach the owner').toContainText('AFTERPROMO',{timeout:10000});
  await s.u.page.waitForTimeout(1000);
  console.log('states after promotion',await states(s.u.page));
  await s.u.page.screenshot({path:info.outputPath('promoted.png')});
  await expect(s.u.page.getByText(/not saved/i)).toHaveCount(0,{timeout:12000});
  expect(await page.locator('.pm-script:visible').textContent()).not.toContain('OFFLINESCRIPT');
 }finally{await s.u.ctx.setOffline(false);await s.u.ctx.close();}
});
