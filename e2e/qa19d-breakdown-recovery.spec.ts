import {test,expect,type Page} from '@playwright/test';
import {writeFileSync} from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import {asAdmin} from './helpers';
test.use({serviceWorkers:'block'});
async function cmd(page:Page,name:string){await page.keyboard.press('Control+p');await page.getByRole('dialog').getByRole('combobox').or(page.getByRole('dialog').getByRole('textbox')).first().fill(name);await page.keyboard.press('Enter');}
for(const host of ['view','panel','status','action','modal'])test(`QA19d ${host} download boundary accessible across themes widths and retries`,async({page},info)=>{
 test.setTimeout(60000);
 await asAdmin(page);
 const {project}=await(await page.request.post('/api/projects',{data:{name:`QA19d ${host}`}})).json();
 const {document}=await(await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Production.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. STUDIO - DAY\n\nMaya lifts the brass telescope.')}}})).json();
 const chunk={view:'ViewEntry',panel:'PanelEntry',status:'StatusEntry',action:'ReportAction',modal:'ModalEntry'}[host]!;
 const pattern=`**/${chunk}-*.js*`;let aborted=0;
 await page.route(pattern,r=>{aborted++;return r.abort('failed');});
 await page.goto(`/p/${project.id}/d/${document.id}`);
 await expect(page.locator('.pm-script:visible')).toContainText('brass telescope');
 if(host==='view'){await cmd(page,'Split current tab to the right');await page.keyboard.press('Control+Alt+k');}
 if(host==='panel')await cmd(page,'Show links and backlinks');
 if(host==='action')await cmd(page,'Open reports');
 if(host==='modal'){await page.keyboard.press('Control+Alt+k');await page.getByLabel('Notes for this scene').fill('Keep continuity');await page.locator('.breakdown').getByRole('button',{name:'Share',exact:true}).click();}
 await expect(page.getByRole('alert')).toContainText('Check your connection');expect(aborted).toBeGreaterThan(0);
 for(const width of [1400,390])for(const theme of ['dark','light']){
  // Opening the palette replaces the modal. Close and reopen it around theme changes.
  if(host==='modal'){const close=page.getByRole('alert').getByRole('button',{name:'Close',exact:true});try{await close.click({timeout:1500});}catch(error){expect.soft(error,'Modal Close must accept pointer input').toBeUndefined();await close.focus();await page.keyboard.press('Enter');}}
  await page.setViewportSize({width,height:900});
  if(await page.locator('html').getAttribute('data-theme')!==theme)await cmd(page,'Toggle light/dark theme');
  await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
  // Entering mobile width closes sidebars. Reopen the panel under test.
  if(host==='panel')await cmd(page,'Show links and backlinks');
  if(host==='modal'){await page.locator('.breakdown').getByRole('button',{name:'Share',exact:true}).click();await expect(page.getByRole('alert')).toContainText('Check your connection');}
  await page.screenshot({path:info.outputPath(`${host}-${width}-${theme}.png`),fullPage:true});
  expect.soft((await new AxeBuilder({page}).analyze()).violations,`${host} ${width} ${theme}`).toEqual([]);
  const retry=page.getByRole('alert').getByRole('button',{name:'Retry',exact:true});
  await expect.soft(retry).toBeInViewport();
  if(host==='modal')expect.soft(await retry.evaluate(e=>{const r=e.getBoundingClientRect();const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return !!hit&&e.contains(hit);}),`Modal Retry receives pointer at ${width} ${theme}`).toBe(true);
 }
 await page.setViewportSize({width:1400,height:900});
 await page.unroute(pattern);
 await page.getByRole('alert').getByRole('button',{name:'Retry',exact:true}).click();
 await expect(page.getByRole('alert')).toHaveCount(0);
 if(host==='view')await expect(page.getByLabel('Notes for this scene')).toBeVisible();
 if(host==='panel')await expect(page.getByRole('tab',{name:'Links',exact:true})).toHaveAttribute('aria-selected','true');
 if(host==='action')await expect(page.getByRole('button',{name:'Production breakdown',exact:true})).toBeVisible();
 if(host==='modal'){await expect(page.getByRole('dialog')).toBeVisible();await expect(page.getByLabel('Notes for this scene')).toHaveValue('Keep continuity');}
});
test('QA19d failed breakdown command download explains failure and offers retry',async({page},info)=>{
 await asAdmin(page);
 const {project}=await(await page.request.post('/api/projects',{data:{name:'Command recovery'}})).json();
 const {document}=await(await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Command.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. ROOM - DAY\n\nA lamp waits.')}}})).json();
 await page.goto(`/p/${project.id}/d/${document.id}`);await expect(page.locator('.pm-script:visible')).toContainText('A lamp waits.');
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));let aborted=0;
 await page.route('**/commands-*.js*',r=>{aborted++;return r.abort('failed');});
 await cmd(page,'Open production breakdown');await page.waitForTimeout(500);expect(aborted).toBeGreaterThan(0);
 await page.screenshot({path:info.outputPath('command-failure.png')});
 writeFileSync(info.outputPath('uncaught-errors.json'),JSON.stringify(errors));
 await info.attach('uncaught-errors',{body:JSON.stringify(errors),contentType:'application/json'});
 await expect(page.locator('.pm-script:visible')).toContainText('A lamp waits.');
 await expect.soft(page.getByText(/could not load|failed to load|check your connection/i)).toBeVisible();
 await page.unroute('**/commands-*.js*');await cmd(page,'Open production breakdown');
 await expect(page.getByLabel('Notes for this scene')).toBeVisible();
});
test('QA19d breakdown history recovers after a failed provider download',async({page},info)=>{
 await asAdmin(page);
 const {project}=await(await page.request.post('/api/projects',{data:{name:'History recovery'}})).json();
 const {document}=await(await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'History.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. ROOM - DAY\n\nA lamp waits.')}}})).json();
 await page.goto(`/p/${project.id}/d/${document.id}`);await expect(page.locator('.pm-script:visible')).toContainText('A lamp waits.');
 await page.keyboard.press('Control+Alt+k');await page.getByLabel('Element to add to this scene').fill('Continuity lamp');await page.getByRole('button',{name:'Add',exact:true}).click();
 let aborted=0;await page.route('**/HistoryEntry-*.js*',r=>{aborted++;return r.abort('failed');});
 await page.getByRole('heading',{name:'INT. ROOM - DAY'}).click();await page.keyboard.press('Control+z');
 await expect(page.getByText('History could not load.',{exact:true})).toBeVisible();expect(aborted).toBeGreaterThan(0);
 await page.unroute('**/HistoryEntry-*.js*');await page.keyboard.press('Control+z');await page.waitForTimeout(500);
 await page.screenshot({path:info.outputPath('history-retry.png')});
 await expect(page.getByRole('article').getByRole('button',{name:'Continuity lamp',exact:true})).toHaveCount(0);
});
