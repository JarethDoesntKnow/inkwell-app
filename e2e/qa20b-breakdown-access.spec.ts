import {test,expect} from '@playwright/test';
import {asAdmin,newUserContext} from './helpers';

test('offline note edits refused after removal stay refused after access is restored',async({page,browser},info)=>{
 await asAdmin(page);
 const {project}=await page.request.post('/api/projects',{data:{name:'QA20b restore access'}}).then(r=>r.json());
 const {document}=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Access.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. ROOM - DAY\n\nA radio crackles.\n')}}}).then(r=>r.json());
 const email=`qa20b-${Date.now()}@example.com`,u=await newUserContext(browser,'Offline editor',email);
 try{
 const {user}=await u.page.request.get('/api/me').then(r=>r.json());
 expect((await page.request.post(`/api/projects/${project.id}/members`,{data:{email,role:'editor'}})).ok()).toBe(true);
 for(const p of [page,u.page]){await p.goto(`/p/${project.id}/d/${document.id}`);await expect(p.locator('.pm-script:visible')).toContainText('radio');await p.keyboard.press('Control+Alt+k');}
 const mine=page.getByLabel('Notes for this scene'),theirs=u.page.getByLabel('Notes for this scene');
 await mine.fill('Shared baseline');await expect(theirs).toHaveValue('Shared baseline');
 await u.ctx.setOffline(true);await theirs.focus();await theirs.press('End');await theirs.pressSequentially(' REFUSED');
 expect((await page.request.delete(`/api/projects/${project.id}/members/${user.id}`)).ok()).toBe(true);
 await mine.fill('Owner after removal');await u.ctx.setOffline(false);
 await expect(u.page.getByText(/not saved|access.*removed|no longer.*access/i).first()).toBeVisible({timeout:15000});
 await expect(mine).toHaveValue('Owner after removal');
 await u.page.screenshot({path:info.outputPath('refused-offline-notes.png')});
 expect((await page.request.post(`/api/projects/${project.id}/members`,{data:{email,role:'editor'}})).ok()).toBe(true);
 await u.page.goto(`/p/${project.id}/d/${document.id}`);await expect(u.page.locator('.pm-script:visible')).toContainText('radio');
 if(!await u.page.getByLabel('Notes for this scene').isVisible())await u.page.keyboard.press('Control+Alt+k');
 const restored=u.page.getByLabel('Notes for this scene');
 await expect.poll(()=>u.page.evaluate(()=>[...(window as any).__inkConns.values()].filter((c:any)=>c.refs>0).every((c:any)=>c.provider.isSynced))).toBe(true);
 await page.waitForTimeout(1000);
 await page.screenshot({path:info.outputPath('owner-after-access-restored.png')});
 expect(await mine.inputValue(), 'restoring access must not silently publish edits previously refused').toBe('Owner after removal');
 await expect(restored).toHaveValue('Owner after removal');
 await restored.focus();await restored.press('End');await restored.pressSequentially(' RESTORED');
 await expect(mine).toHaveValue('Owner after removal RESTORED');
 await page.reload();await expect(page.getByLabel('Notes for this scene')).toHaveValue('Owner after removal RESTORED');
 }finally{await u.ctx.setOffline(false);await u.ctx.close();}
});
