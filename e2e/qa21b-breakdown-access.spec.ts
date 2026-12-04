import {test,expect,type Page} from '@playwright/test';
import {asAdmin,newUserContext} from './helpers';

async function setup(page:Page,browser:any,name:string,role='editor'){
 await asAdmin(page);
 const {project}=await page.request.post('/api/projects',{data:{name}}).then(r=>r.json());
 const {document}=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Access.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. ROOM - DAY\n\nA radio crackles.\n')}}}).then(r=>r.json());
 const email=`qa21b-${Date.now()}-${Math.random().toString(36).slice(2,6)}@example.com`,u=await newUserContext(browser,'Writer 21b',email);
 const {user}=await u.page.request.get('/api/me').then(r=>r.json());
 expect((await page.request.post(`/api/projects/${project.id}/members`,{data:{email,role}})).ok()).toBe(true);
 const url=`/p/${project.id}/d/${document.id}`;
 for(const p of [page,u.page]){await p.goto(url);await expect(p.locator('.pm-script:visible')).toContainText('radio');if(!await p.getByLabel('Notes for this scene').isVisible())await p.keyboard.press('Control+Alt+k');}
 return {project,document,email,u,user,url,mine:page.getByLabel('Notes for this scene'),theirs:u.page.getByLabel('Notes for this scene')};
}
const synced=(p:Page)=>expect.poll(()=>p.evaluate(()=>[...(window as any).__inkConns.values()].filter((c:any)=>c.refs>0).every((c:any)=>c.provider.isSynced)),{timeout:15000}).toBe(true);

test('offline edits refused after demotion to viewer stay refused after editor role is restored and the page reloads',async({page,browser},info)=>{
 const s=await setup(page,browser,'QA21b demote restore');
 try{
 await s.mine.fill('Baseline');await expect(s.theirs).toHaveValue('Baseline');
 await s.u.ctx.setOffline(true);await s.theirs.focus();await s.theirs.press('End');await s.theirs.pressSequentially(' REFUSED');
 expect((await page.request.patch(`/api/projects/${s.project.id}/members/${s.user.id}`,{data:{role:'viewer'}})).ok()).toBe(true);
 await s.mine.fill('Owner after demotion');await s.u.ctx.setOffline(false);
 await expect(s.u.page.getByText(/not saved/i).first()).toBeVisible({timeout:15000});
 await s.u.page.screenshot({path:info.outputPath('demoted-refused.png')});
 expect((await page.request.patch(`/api/projects/${s.project.id}/members/${s.user.id}`,{data:{role:'editor'}})).ok()).toBe(true);
 await page.waitForTimeout(1500);
 expect(await s.mine.inputValue(),'promotion alone must not publish refused edits').toBe('Owner after demotion');
 await s.u.page.goto(s.url);await expect(s.u.page.locator('.pm-script:visible')).toContainText('radio');
 if(!await s.u.page.getByLabel('Notes for this scene').isVisible())await s.u.page.keyboard.press('Control+Alt+k');
 await synced(s.u.page);await page.waitForTimeout(1500);
 expect(await s.mine.inputValue(),'reload after restoring editor must not publish edits refused during demotion').toBe('Owner after demotion');
 }finally{await s.u.ctx.setOffline(false);await s.u.ctx.close();}
});

test('offline edits refused after demotion are not resent when editor role returns and the socket reconnects',async({page,browser})=>{
 const s=await setup(page,browser,'QA21b demote reconnect');
 try{
 await s.mine.fill('Baseline');await expect(s.theirs).toHaveValue('Baseline');
 await s.u.ctx.setOffline(true);await s.theirs.focus();await s.theirs.press('End');await s.theirs.pressSequentially(' REFUSED');
 expect((await page.request.patch(`/api/projects/${s.project.id}/members/${s.user.id}`,{data:{role:'viewer'}})).ok()).toBe(true);
 await s.u.ctx.setOffline(false);
 await expect(s.u.page.getByText(/not saved/i).first()).toBeVisible({timeout:15000});
 expect((await page.request.patch(`/api/projects/${s.project.id}/members/${s.user.id}`,{data:{role:'editor'}})).ok()).toBe(true);
 await page.waitForTimeout(1000);
 await s.u.ctx.setOffline(true);await s.u.page.waitForTimeout(1500);await s.u.ctx.setOffline(false);
 await s.u.page.waitForTimeout(4000);
 expect(await s.mine.inputValue(),'a reconnect after promotion must not publish edits refused during demotion').toBe('Baseline');
 }finally{await s.u.ctx.setOffline(false);await s.u.ctx.close();}
});

test('offline edits refused while access was removed stay refused when the page is reloaded before access returns',async({page,browser},info)=>{
 const s=await setup(page,browser,'QA21b reload while removed');
 try{
 await s.mine.fill('Baseline');await expect(s.theirs).toHaveValue('Baseline');
 await s.u.ctx.setOffline(true);await s.theirs.focus();await s.theirs.press('End');await s.theirs.pressSequentially(' REFUSED');
 await s.u.page.waitForTimeout(500);
 expect((await page.request.delete(`/api/projects/${s.project.id}/members/${s.user.id}`)).ok()).toBe(true);
 await s.mine.fill('Owner after removal');
 await s.u.ctx.setOffline(false);
 await s.u.page.reload().catch(()=>{});await s.u.page.waitForTimeout(3000);
 await s.u.page.screenshot({path:info.outputPath('reloaded-without-access.png')});
 expect((await page.request.post(`/api/projects/${s.project.id}/members`,{data:{email:s.email,role:'editor'}})).ok()).toBe(true);
 await s.u.page.goto(s.url);await expect(s.u.page.locator('.pm-script:visible')).toContainText('radio');
 if(!await s.u.page.getByLabel('Notes for this scene').isVisible())await s.u.page.keyboard.press('Control+Alt+k');
 await synced(s.u.page);await page.waitForTimeout(1500);
 expect(await s.mine.inputValue(),'edits made before removal must not appear after restore').toBe('Owner after removal');
 }finally{await s.u.ctx.setOffline(false);await s.u.ctx.close();}
});

test('a viewer keeps working through another member losing access, own demotion/promotion and reloads',async({page,browser},info)=>{
 const s=await setup(page,browser,'QA21b viewer normal','viewer');
 try{
 await s.mine.fill('First note');await expect(s.theirs).toHaveValue('First note');
 await expect(s.theirs).not.toBeEditable();
 const email2=`qa21b-x-${Date.now()}@example.com`,o=await newUserContext(browser,'Other 21b',email2);
 const {user:o2}=await o.page.request.get('/api/me').then(r=>r.json());
 await page.request.post(`/api/projects/${s.project.id}/members`,{data:{email:email2,role:'editor'}});
 await page.request.delete(`/api/projects/${s.project.id}/members/${o2.id}`);await o.ctx.close();
 await page.request.patch(`/api/projects/${s.project.id}/members/${s.user.id}`,{data:{role:'commenter'}});
 await s.mine.fill('Second note');await expect(s.theirs).toHaveValue('Second note');
 await page.request.patch(`/api/projects/${s.project.id}/members/${s.user.id}`,{data:{role:'viewer'}});
 await s.u.ctx.setOffline(true);await s.u.page.waitForTimeout(800);await s.u.ctx.setOffline(false);
 await s.mine.fill('Third note');await expect(s.theirs).toHaveValue('Third note',{timeout:15000});
 await s.u.page.reload();
 if(!await s.u.page.getByLabel('Notes for this scene').isVisible({timeout:5000}).catch(()=>false))await s.u.page.keyboard.press('Control+Alt+k');
 await expect(s.u.page.getByLabel('Notes for this scene')).toHaveValue('Third note');
 await s.mine.fill('Fourth note');await expect(s.u.page.getByLabel('Notes for this scene')).toHaveValue('Fourth note');
 await expect(s.u.page.getByText(/not saved|access.*(removed|changed)/i)).toHaveCount(0);
 await s.u.page.screenshot({path:info.outputPath('viewer-normal.png')});
 }finally{await s.u.ctx.close();}
});

test('a viewer opening a script sees no "not saved" error and its connections are read-only, not failed',async({page,browser},info)=>{
 await asAdmin(page);
 const {project}=await page.request.post('/api/projects',{data:{name:'QA21b viewer first open'}}).then(r=>r.json());
 const {document}=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Access.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. ROOM - DAY\n\nA radio crackles.\n')}}}).then(r=>r.json());
 const email=`qa21b-v-${Date.now()}@example.com`,u=await newUserContext(browser,'Viewer 21b',email);
 try{
 await page.request.post(`/api/projects/${project.id}/members`,{data:{email,role:'viewer'}});
 await u.page.goto(`/p/${project.id}/d/${document.id}`);await expect(u.page.locator('.pm-script:visible')).toContainText('radio');await u.page.waitForTimeout(2500);
 await u.page.screenshot({path:info.outputPath('viewer-first-open.png')});
 const st=await u.page.evaluate(()=>[...(window as any).__inkConns.values()].map((c:any)=>c.name.split(':')[0]+'='+c.state));
 expect(st.every((x:string)=>x.endsWith('=readonly')),st.join(' ')).toBe(true);
 await expect(u.page.getByText(/not saved/i)).toHaveCount(0);
 }finally{await u.ctx.close();}
});

test('lowering access through the group (group role, member demoted from lead, group unlinked) stops note writes over the open socket, and refused offline edits stay refused when the group role returns',async({page,browser},info)=>{
 await asAdmin(page);
 const {project}=await page.request.post('/api/projects',{data:{name:'QA21b group access'}}).then(r=>r.json());
 const {document}=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Access.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. ROOM - DAY\n\nA radio crackles.\n')}}}).then(r=>r.json());
 const email=`qa21b-g-${Date.now()}@example.com`,u=await newUserContext(browser,'Group writer',email);
 const {group}=await page.request.post('/api/groups',{data:{name:'QA21b crew'}}).then(r=>r.json());
 expect((await page.request.post(`/api/groups/${group.id}/members`,{data:{email,role:'lead'}})).ok()).toBe(true);
 expect((await page.request.patch(`/api/projects/${project.id}`,{data:{groupId:group.id,groupRole:'viewer'}})).ok()).toBe(true);
 const url=`/p/${project.id}/d/${document.id}`;
 try{
 for(const p of [page,u.page]){await p.goto(url);await expect(p.locator('.pm-script:visible')).toContainText('radio');if(!await p.getByLabel('Notes for this scene').isVisible())await p.keyboard.press('Control+Alt+k');}
 const mine=page.getByLabel('Notes for this scene'),theirs=u.page.getByLabel('Notes for this scene');
 await mine.fill('Base');await expect(theirs).toHaveValue('Base');
 const probe=async(label:string)=>{ // a write after the change must not reach the owner
  // builder: focus/press get the same 3 s bound as typing: once access is removed the page leaves the script, and an unbounded wait for the gone field hung the test
  await theirs.focus({timeout:3000}).catch(()=>{});await theirs.press('End',{timeout:3000}).catch(()=>{});await theirs.pressSequentially(` ${label}`,{timeout:3000}).catch(()=>{});
  await page.waitForTimeout(2000);expect(await mine.inputValue(),`${label} reached the owner`).not.toContain(label);};
 // lead -> member: role falls to the project's group role (viewer)
 expect((await page.request.post(`/api/groups/${group.id}/members`,{data:{email,role:'member'}})).ok()).toBe(true);
 await page.waitForTimeout(800);await probe('AFTER_MEMBER');
 // raise the project's group role to editor, then lower it again while the writer is offline
 expect((await page.request.post(`/api/groups/${group.id}/members`,{data:{email,role:'member'}})).ok()).toBe(true);
 expect((await page.request.patch(`/api/projects/${project.id}`,{data:{groupId:group.id,groupRole:'editor'}})).ok()).toBe(true);
 await u.page.reload();if(!await theirs.isVisible({timeout:5000}).catch(()=>false))await u.page.keyboard.press('Control+Alt+k');
 await mine.fill('Base2');await expect(theirs).toHaveValue('Base2',{timeout:15000});
 await u.ctx.setOffline(true);await theirs.focus();await theirs.press('End');await theirs.pressSequentially(' OFFLINE_GROUP');
 expect((await page.request.patch(`/api/projects/${project.id}`,{data:{groupId:group.id,groupRole:'viewer'}})).ok()).toBe(true);
 await u.ctx.setOffline(false);await u.page.waitForTimeout(3000);
 expect(await mine.inputValue()).toBe('Base2');
 expect((await page.request.patch(`/api/projects/${project.id}`,{data:{groupId:group.id,groupRole:'editor'}})).ok()).toBe(true);
 await u.page.reload();if(!await theirs.isVisible({timeout:5000}).catch(()=>false))await u.page.keyboard.press('Control+Alt+k');
 await page.waitForTimeout(3000);await u.page.screenshot({path:info.outputPath('group-restored.png')});
 expect(await mine.inputValue(),'offline edit refused while the group role was viewer must stay refused').toBe('Base2');
 // unlink the group entirely: access removed
 await probe('BEFORE_UNLINK_OK').catch(()=>{});
 expect((await page.request.patch(`/api/projects/${project.id}`,{data:{groupId:null}})).ok()).toBe(true);
 await page.waitForTimeout(800);await probe('AFTER_UNLINK');
 }finally{await u.ctx.setOffline(false);await u.ctx.close();}
});
