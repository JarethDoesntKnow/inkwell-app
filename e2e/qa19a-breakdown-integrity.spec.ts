import {test,expect} from '@playwright/test';
import {asAdmin} from './helpers';
test('QA19a UI field successor of legacy maximum persists with causal identity through export and reload',async({page},info)=>{
 await asAdmin(page);
 const {project}=await(await page.request.post('/api/projects',{data:{name:'QA19a maximum legacy stamp'}})).json();
 const raw={meta:{template:'feature',production:{version:1,scenes:[{scene:0,notes:'Saved continuity note',items:[{name:'Lamp',category:'props'}]}]}},blocks:[{kind:'line',id:'scene',type:'scene',runs:[{text:'INT. ROOM - DAY'}]}]};
 const {document}=await(await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Legacy.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(raw))}}})).json();
 await page.goto(`/p/${project.id}/d/${document.id}`);await expect(page.locator('.pm-script:visible')).toBeVisible();
 await page.keyboard.press('Control+Alt+k');await expect(page.getByLabel('Notes for this scene')).toHaveValue('Saved continuity note');
 await page.evaluate(pid=>{const d=(window as any).__inkConns.get(`project:${pid}`).ydoc;const id=[...d.getMap('elements').keys()][0];d.getMap('elementFields').set(`${id}|source|999`,{v:'Legacy rental',t:'99999999999999999999'});},project.id);
 await page.getByRole('article',{name:'Breakdown sheet for scene 1'}).getByRole('button',{name:'Lamp',exact:true}).click();
 await expect(page.getByLabel('Source',{exact:true})).toHaveValue('Legacy rental');
 await page.getByLabel('Source',{exact:true}).fill('New rental');await page.getByLabel('Source',{exact:true}).blur();
 const exported=async()=>((Object.values((await(await page.request.get(`/api/docs/${document.id}/export/json`)).json()).document.meta.production.elements) as any[]).find(r=>r.name==='Lamp'));
 await expect.poll(async()=>(await exported()).source).toBe('New rental');
 await page.screenshot({path:info.outputPath('causal-source-preserved.png'),fullPage:true});
 await page.reload();await expect(page.getByLabel('Source',{exact:true})).toHaveValue('New rental');
});
