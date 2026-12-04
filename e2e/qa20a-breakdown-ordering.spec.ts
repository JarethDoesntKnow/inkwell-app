import {test,expect} from '@playwright/test';
import {asAdmin} from './helpers';
test('QA20a newer offline Source survives a shared one-hour-future legacy counter',async({page,browser},info)=>{
 await asAdmin(page);
 const {project}=await(await page.request.post('/api/projects',{data:{name:'QA20a clock lead'}})).json();
 const raw={meta:{template:'feature',production:{version:1,scenes:[{scene:0,notes:'Clock reproduction',items:[{name:'Lamp',category:'props'}]}]}},blocks:[{kind:'line',id:'scene',type:'scene',runs:[{text:'INT. ROOM - DAY'}]}]};
 const {document}=await(await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Clock.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(raw))}}})).json();
 const ctx=await browser.newContext({storageState:await page.context().storageState()});const other=await ctx.newPage();
 try {
 for(const p of [page,other]){
 await p.goto(`/p/${project.id}/d/${document.id}`);await expect(p.locator('.pm-script:visible')).toBeVisible();await p.keyboard.press('Control+Alt+k');
 await p.getByRole('article',{name:'Breakdown sheet for scene 1'}).getByRole('button',{name:'Lamp',exact:true}).click();await expect(p.getByLabel('Source',{exact:true})).toBeVisible();
 }
 const now=Date.now();
 await page.evaluate(({pid,now})=>{const d=(window as any).__inkConns.get(`project:${pid}`).ydoc;const id=[...d.getMap('elements').keys()][0];d.getMap('elementFields').set(`${id}|source|999`,{v:'Legacy',t:String(now+3600000)});},{pid:project.id,now});
 for(const p of [page,other])await expect(p.getByLabel('Source',{exact:true})).toHaveValue('Legacy');
 const ids=await Promise.all([page,other].map(p=>p.evaluate(pid=>(window as any).__inkConns.get(`project:${pid}`).ydoc.clientID,project.id)));
 const [early,late]=String(ids[0])>String(ids[1])?[page,other]:[other,page];
 for(const p of [page,other])await p.context().setOffline(true);
 for(const [p,time,value] of [[early,now,'EARLY'],[late,now+1000,'LATE']] as const){
 await p.evaluate(time=>{Date.now=()=>time;},time);await p.getByLabel('Source',{exact:true}).fill(value);await p.getByLabel('Source',{exact:true}).blur();await expect(p.getByLabel('Source',{exact:true})).toHaveValue(value);
 }
 for(const p of [page,other])await p.context().setOffline(false);
 const exported=async()=>Object.values((await(await page.request.get(`/api/docs/${document.id}/export/json`)).json()).document.meta.production.elements).find((r:any)=>r.name==='Lamp') as any;
 await expect.poll(()=>late.evaluate(pid=>{const fields=(window as any).__inkConns.get(`project:${pid}`).ydoc.getMap('elementFields');const values=[...fields.values()].map((v:any)=>v.v);return values.includes('EARLY')&&values.includes('LATE');},project.id)).toBe(true);
 await late.screenshot({path:info.outputPath('later-source-reverted.png'),fullPage:true});
 expect((await exported()).source).toBe('LATE');
 }finally{await ctx.close();}
});
