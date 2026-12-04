import {test,expect} from '@playwright/test';
import {asAdmin} from './helpers';
test.use({serviceWorkers:'block'});
for(const chunk of ['StatusEntry','ModalEntry']) test(`registry retries a failed ${chunk} download`,async({page})=>{
 await asAdmin(page);
 const {project}=await(await page.request.post('/api/projects',{data:{name:'Retry module'}})).json();
 const {document}=await(await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Retry.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. ROOM - DAY\n\nA lamp waits.')}}})).json();
 await page.route(`**/${chunk}-*.js`,r=>r.abort('failed'));
 await page.goto(`/p/${project.id}/d/${document.id}`);
 await expect(page.locator('.pm-script:visible')).toContainText('A lamp waits.');
 if(chunk==='ModalEntry'){
  await page.keyboard.press('Control+Alt+k');
  await page.getByLabel('Notes for this scene').fill('Keep this note');
  await page.locator('.breakdown').getByRole('button',{name:'Share',exact:true}).click();
 }
 await expect(page.getByRole('alert')).toContainText('try again');
 await page.unroute(`**/${chunk}-*.js`);
 await page.getByRole('alert').getByRole('button',{name:'Retry',exact:true}).click();
 await expect(page.getByRole('alert')).toHaveCount(0);
 if(chunk==='ModalEntry'){
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByLabel('Notes for this scene')).toHaveValue('Keep this note');
 }else await expect(page.locator('.pm-script:visible')).toContainText('A lamp waits.');
});
