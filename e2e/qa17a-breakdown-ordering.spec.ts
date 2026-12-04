import {test,expect} from '@playwright/test';
import {asAdmin} from './helpers';

for(const scenario of ['reversed arrival','equal counters'] as const)test(`QA17a live server preserves winner for ${scenario}`,async({page},info)=>{
 await asAdmin(page);
 const {project}=await(await page.request.post('/api/projects',{data:{name:'QA17a '+scenario}})).json();
 const raw={meta:{template:'feature',production:{version:1,scenes:[{scene:0,notes:'Counter ordering evidence',items:[{name:'Lamp',category:'props'}]}]}},blocks:[{kind:'line',id:'scene',type:'scene',runs:[{text:'INT. ROOM - DAY'}]}]};
 const {document}=await(await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Counter.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(raw))}}})).json();
 await page.goto(`/p/${project.id}/d/${document.id}`);await expect(page.locator('.pm-script:visible')).toBeVisible();
 await page.keyboard.press('Control+Alt+k');await expect(page.getByLabel('Notes for this scene')).toHaveValue('Counter ordering evidence');
 await page.evaluate(({pid,scenario})=>{
  const doc=(window as any).__inkConns.get(`project:${pid}`).ydoc;const id=[...doc.getMap('elements').keys()][0];const fields=doc.getMap('elementFields');
  // builder: the observed predecessor's identity survives reversed delivery; oversized counters are inert.
  if(scenario==='reversed arrival') fields.set(`${id}|source|1`,{v:'EXPECTED SUCCESSOR',t:'1'+'0'.repeat(50),sup:{w:`${id}|source|9000`,t:'9'.repeat(50)}});
  else doc.transact(()=>{
   fields.set(`${id}|source|9000`,{v:'EXPECTED HIGH WRITER',t:'9'.repeat(50)});
   fields.set(`${id}|source|1`,{v:'INCORRECT LOWER WRITER',t:'9'.repeat(50)});
  });
 },{pid:project.id,scenario});
 // builder: B65 — the server stores counters unchanged (never shortens them); wait until the write reaches it.
 const serverSource=async()=>((Object.values((await(await page.request.get(`/api/docs/${document.id}/export/json`)).json()).document.meta.production.elements||{}) as any[]).find(r=>r.name==='Lamp')||{}).source;
 const unchanged=()=>page.evaluate(pid=>[...(window as any).__inkConns.get(`project:${pid}`).ydoc.getMap('elementFields').values()].every((v:any)=>!v?.t||String(v.t).length<20||String(v.t).length>=50),project.id);
 await expect.poll(serverSource).toBe(scenario==='reversed arrival'?'EXPECTED SUCCESSOR':'EXPECTED HIGH WRITER');expect(await unchanged()).toBe(true);
 if(scenario==='reversed arrival'){
  await page.evaluate(pid=>{const doc=(window as any).__inkConns.get(`project:${pid}`).ydoc;const id=[...doc.getMap('elements').keys()][0];doc.getMap('elementFields').set(`${id}|source|9000`,{v:'INCORRECT OLDER WRITE',t:'9'.repeat(50)});},project.id);
  await page.waitForTimeout(700);expect(await unchanged()).toBe(true); // builder: B65, as above
 }
 await page.getByRole('article',{name:'Breakdown sheet for scene 1'}).getByRole('button',{name:'Lamp',exact:true}).click();
 await expect(page.getByLabel('Source',{exact:true})).toBeVisible();
 await page.screenshot({path:info.outputPath('normalized-field.png'),fullPage:true});
 const exported=(await(await page.request.get(`/api/docs/${document.id}/export/json`)).json()).document;
 const record=(Object.values(exported.meta.production.elements) as any[]).find(r=>r.name==='Lamp');
 expect(record.source).toBe(scenario==='reversed arrival'?'EXPECTED SUCCESSOR':'EXPECTED HIGH WRITER');
});
