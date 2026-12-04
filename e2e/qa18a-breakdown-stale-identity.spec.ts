import {test,expect} from '@playwright/test';
import {asAdmin} from './helpers';
test('QA18a deleted tag identity cannot acquire the replacement record after name reuse',async({page},info)=>{
 await asAdmin(page);
 const {project}=await(await page.request.post('/api/projects',{data:{name:'QA18a stale tag'}})).json();
 const raw={meta:{template:'feature',tags:[{id:'t',name:'Alpha',category:'props',elementId:'props:alpha',element:true,color:'#fff'}],production:{version:1,scenes:[],elements:{alpha:{id:'props:alpha',name:'Alpha',category:'props',notes:'ORIGINAL'}}}},blocks:[{kind:'line',id:'s',type:'scene',runs:[{text:'INT. ROOM - DAY'}]},{kind:'line',id:'a',type:'action',runs:[{text:'Alpha',tags:['t']}]}]};
 const {document}=await(await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Stale.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(raw))}}})).json();
 await page.goto(`/p/${project.id}/d/${document.id}`);await expect(page.locator('.pm-script:visible')).toBeVisible();
 // Simulate a deleted record while a stale/offline script still references its identity.
 await page.evaluate(pid=>{const p=(window as any).__inkConns.get(`project:${pid}`).ydoc;p.transact(()=>{p.getMap('elementAllocations').set('props:alpha',true);p.getMap('elements').delete('props:alpha');const fields=p.getMap('elementFields');for(const key of [...fields.keys()])if(key.startsWith('props:alpha|'))fields.delete(key);});},project.id);
 await page.keyboard.press('Control+Alt+k');
 const sheet=page.getByRole('article',{name:'Breakdown sheet for scene 1'});
 await sheet.getByLabel('Element to add to this scene').fill('Alpha');await sheet.getByRole('button',{name:'Add',exact:true}).click();
 // builder: stale and replacement identities remain separate; open the newly added manual item.
 await sheet.locator('button.element-open[data-tooltip="Added by hand"]').filter({hasText:'Alpha'}).click();
 await page.getByLabel('Element name',{exact:true}).fill('Replacement');await page.getByLabel('Element name',{exact:true}).blur();
 await expect(page.getByLabel('Element name',{exact:true})).toHaveValue('Replacement');
 await page.keyboard.press('Control+Alt+k');await page.screenshot({path:info.outputPath('stale-tag-reattribution.png'),fullPage:true});
 const exported=(await(await page.request.get(`/api/docs/${document.id}/export/json`)).json()).document;
 expect(exported.meta.tags.find((t:any)=>t.id==='t').name).toBe('Alpha');
});
