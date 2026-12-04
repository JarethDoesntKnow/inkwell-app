import {test,expect} from '@playwright/test';
import {asAdmin} from './helpers';
import * as Y from 'yjs';
import {HocuspocusProvider} from '@hocuspocus/provider';
import WebSocket from 'ws';
async function fixture(page:any){await asAdmin(page);const {project}=await(await page.request.post('/api/projects',{data:{name:'QA8c security'}})).json();const raw={format:'inkwell-screenplay',version:1,document:{meta:{template:'feature',tags:[{id:'x',name:'Umbrella',category:'props',element:true,color:'#fff'}]},blocks:[{kind:'line',id:'s',type:'scene',runs:[{text:'INT. ROOM - DAY'}]},{kind:'line',id:'a',type:'action',runs:[{text:'PRIVATE QA8C',tags:['x']}]}]}};const {document}=await(await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'socket.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(raw))}}})).json();return {p:project.id,d:document.id};}
for(const target of ['tag category','element notes'])test(`QA8c legitimate editor socket malformed ${target} keeps exports and public page usable`,async({page},info)=>{
 const {p,d}=await fixture(page);await page.goto(`/p/${p}/d/${d}`);await expect(page.locator('.pm-script:visible')).toBeVisible();const {link}=await(await page.request.post(`/api/projects/${p}/share-links`,{data:{kind:'breakdown',docId:d}})).json();
 const token=(await page.context().cookies()).find(c=>c.name.includes('session'))!.value;const y=new Y.Doc();const provider=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name:target==='tag category'?`doc:${d}`:`project:${p}`,document:y,token,WebSocketPolyfill:WebSocket});
 try{await expect.poll(()=>provider.isSynced).toBe(true);if(target==='tag category')y.getMap('meta').set('tag:x',{id:'x',name:'Umbrella',category:{bad:true},element:true,color:'#fff'});else y.getMap('elements').set('props:umbrella',{name:'Umbrella',category:'props',notes:{bad:true}});
 await page.waitForTimeout(1000);
 for(const kind of ['scenes.csv','elements.csv','sheets.html']){const r=await page.request.get(`/api/docs/${d}/breakdown/${kind}`);expect.soft(r.status(),kind).toBe(200);}
 const r=await page.request.get(`/api/public/share/${link.token}`);expect.soft(r.status(),'public API').toBe(200);await page.goto(`/share/${link.token}`);await page.screenshot({path:info.outputPath('malformed-socket-public.png'),fullPage:true});await expect.soft(page.getByRole('article')).toHaveCount(1);expect((await page.request.get('/api/health')).ok()).toBe(true);
 }finally{provider.destroy();y.destroy();}
});

test('QA8c foreign origin POST and DELETE rejected with session cookie',async({page})=>{const {p,d}=await fixture(page);const {link}=await(await page.request.post(`/api/projects/${p}/share-links`,{data:{kind:'breakdown',docId:d}})).json();for(const method of ['POST','DELETE']){const r=await page.request.fetch(`/api/projects/${p}/share-links${method==='DELETE'?'/'+link.token:''}`,{method,headers:{origin:'https://attacker.example'},data:{kind:'breakdown',docId:d}});expect(r.status()).toBe(403);}});
