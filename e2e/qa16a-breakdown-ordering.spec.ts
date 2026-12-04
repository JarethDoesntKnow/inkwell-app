import {test,expect} from '@playwright/test';
import {asAdmin} from './helpers';

test('QA16a server keeps an observed field write after bounding an offline batch',async({page},info)=>{
 await asAdmin(page);
 const {project}=await(await page.request.post('/api/projects',{data:{name:'QA16a offline ordering'}})).json();
 const raw={meta:{template:'feature',production:{version:1,scenes:[{scene:0,notes:'Continuity stays intact',items:[{name:'Lamp',category:'props'}]}]}},blocks:[{kind:'line',id:'scene',type:'scene',runs:[{text:'INT. ROOM - DAY'}]}]};
 const response=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Source.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(raw))}}});
 expect(response.ok()).toBe(true);const {document}=await response.json();
 await page.goto(`/p/${project.id}/d/${document.id}`);await expect(page.locator('.pm-script:visible')).toBeVisible();
 await page.keyboard.press('Control+Alt+k');await expect(page.getByLabel('Notes for this scene')).toHaveValue('Continuity stays intact');
 await page.evaluate(pid=>{
  const doc=(window as any).__inkConns.get(`project:${pid}`).ydoc;
  const id=[...doc.getMap('elements').keys()][0];
  doc.transact(()=>{
   doc.getMap('elementFields').set(`${id}|source|9999999999`,{v:'HOSTILE EARLIER',t:'9'.repeat(25)});
   // builder: observed successors carry causal identity; oversized numbers alone are inert.
   doc.getMap('elementFields').set(`${id}|source|${doc.clientID}`,{v:'HONEST OBSERVED LATER',t:'1'+'0'.repeat(25),sup:{w:`${id}|source|9999999999`,t:'9'.repeat(25)}});
  });
 },project.id);
 // builder: B65 — the server stores counters unchanged (never shortens them); wait until the batch reaches it.
 await expect.poll(async()=>((Object.values((await(await page.request.get(`/api/docs/${document.id}/export/json`)).json()).document.meta.production.elements||{}) as any[]).find(r=>r.name==='Lamp')||{}).source).toBe('HONEST OBSERVED LATER');
 expect(await page.evaluate(pid=>{
  const doc=(window as any).__inkConns.get(`project:${pid}`).ydoc;
  return [...doc.getMap('elementFields').values()].every((v:any)=>!v?.t || String(v.t).length<20 || String(v.t).length>=25);
 },project.id)).toBe(true);
 await page.screenshot({path:info.outputPath('offline-batch-normalized.png'),fullPage:true});
 const result=(await(await page.request.get(`/api/docs/${document.id}/export/json`)).json()).document;
 const records=Object.values(result.meta.production.elements) as any[];
 expect(records.find(r=>r.name==='Lamp')?.source).toBe('HONEST OBSERVED LATER');
});
