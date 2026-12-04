import {test,expect} from '@playwright/test';
import {asAdmin,newUserContext} from './helpers';

test('B18 B20 B27 B33 four users keep backward selections and replacement paste during reconnect',async({page,browser},info)=>{
 await asAdmin(page);
 const {project}=await page.request.post('/api/projects',{data:{name:'QA19b notes'}}).then(r=>r.json());
 const {document}=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Notes.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. ROOM - DAY\n\nA lamp shines.\n')}}}).then(r=>r.json());
 const members=[];
 try {
 for(const name of ['Bob','Carol','Dana']) {
 const email=`qa19b-${name}-${Date.now()}@example.com`,u=await newUserContext(browser,name,email);members.push(u);
 expect((await page.request.post(`/api/projects/${project.id}/members`,{data:{email,role:'editor'}})).ok()).toBe(true);
 }
 for(const p of [page,...members.map(m=>m.page)]){await p.goto(`/p/${project.id}/d/${document.id}`);await expect(p.locator('.pm-script:visible')).toContainText('A lamp');await p.keyboard.press('Control+Alt+k');}
 await page.getByLabel('Notes for this scene').fill('alpha TARGET omega');
 await page.getByRole('button',{name:'Split right',exact:true}).click();
 const panes=page.getByLabel('Notes for this scene'),bob=members[0].page.getByLabel('Notes for this scene'),carol=members[1].page.getByLabel('Notes for this scene');
 for(const box of [panes.nth(1),bob,carol])await expect(box).toHaveValue('alpha TARGET omega');
 await panes.nth(1).evaluate((e:HTMLTextAreaElement)=>e.setSelectionRange(6,12,'backward'));
 await bob.focus();await bob.press('Home');await bob.pressSequentially('PREFIX ');
 await expect(panes.nth(1)).toHaveValue('PREFIX alpha TARGET omega');
 expect(await panes.nth(1).evaluate((e:HTMLTextAreaElement)=>({text:e.value.slice(e.selectionStart,e.selectionEnd),direction:e.selectionDirection}))).toEqual({text:'TARGET',direction:'backward'});
 await members[1].ctx.setOffline(true);
 await carol.focus();await carol.press('End');await carol.pressSequentially(' CAROL');
 await bob.focus();await bob.press('End');await bob.pressSequentially(' BOB');
 await members[1].ctx.setOffline(false);
 for(const box of [panes.first(),panes.nth(1),bob,carol])await expect(box).toHaveValue(/CAROL/);
 const merged=await bob.inputValue();expect(merged).toContain('BOB');
 await carol.press('Control+z');
 for(const box of [panes.first(),bob,carol]) {await expect(box).not.toHaveValue(/CAROL/);await expect(box).toHaveValue(/BOB/);}
 await carol.press('Control+Shift+z');for(const box of [panes.first(),bob,carol])await expect(box).toHaveValue(merged);
 const dana=members[2].page.getByLabel('Notes for this scene');
 await expect(dana).toHaveValue(merged);
 await dana.focus();await dana.evaluate((e:HTMLTextAreaElement)=>e.setSelectionRange(0,6,'backward'));
 await members[2].page.keyboard.insertText('PASTED');
 for(const box of [panes.first(),bob,carol])await expect(box).toHaveValue('PASTED'+merged.slice(6));
 await dana.press('Control+z');for(const box of [panes.first(),bob,carol])await expect(box).toHaveValue(merged);
 await dana.press('Control+Shift+z');await expect(bob).toHaveValue('PASTED'+merged.slice(6));
 await members[2].page.reload();await expect(members[2].page.getByLabel('Notes for this scene')).toHaveValue('PASTED'+merged.slice(6));
 await page.screenshot({path:info.outputPath('four-user-selection-paste.png')});
 await page.reload();await expect(page.getByLabel('Notes for this scene').first()).toHaveValue('PASTED'+merged.slice(6));
 }finally{for(const m of members)await m.ctx.close();}
});

