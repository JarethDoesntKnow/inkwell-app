import {test,expect,type Request} from '@playwright/test';
import {asAdmin,newUserContext} from './helpers';
async function fixture(page:any){await asAdmin(page);const {project}=await(await page.request.post('/api/projects',{data:{name:'QA7c security'}})).json();const r=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'private.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. ROOM - DAY\n\nPRIVATEBODY7C\n')}}});expect(r.ok()).toBe(true);return {p:project.id,d:(await r.json()).document.id};}

test('QA7c public page omits credentials and other private API calls; project deletion invalidates links',async({page,context,browser},info)=>{
 const {p,d}=await fixture(page);const {link}=await(await page.request.post(`/api/projects/${p}/share-links`,{data:{kind:'breakdown',docId:d,label:'Crew <script>alert(7)</script>'}})).json();
 // builder: keep the signed-in cookie jar, but observe only the tab that loads the public page.
 const publicPage=await context.newPage();
 const calls:Request[]=[];publicPage.on('request',r=>{if(new URL(r.url()).pathname.startsWith('/api/'))calls.push(r);});
 await publicPage.goto(`/share/${link.token}`);await expect(publicPage.getByRole('article')).toHaveCount(1);expect(calls.map(r=>new URL(r.url()).pathname)).toEqual([`/api/public/share/${link.token}`]);expect((await calls[0].allHeaders()).cookie).toBeUndefined();await expect(publicPage.getByRole('textbox')).toHaveCount(0);
 await publicPage.screenshot({path:info.outputPath('shared-signed-in.png'),fullPage:true});
 const anon=await browser.newContext();const a=await anon.request.get(`/api/public/share/${link.token}`);const b=await page.request.get(`/api/public/share/${link.token}`);expect(await a.json()).toEqual(await b.json());expect(await a.text()).not.toContain('PRIVATEBODY7C');expect(a.headers()['cache-control']).toBe('no-store');
 await page.request.delete(`/api/projects/${p}`);expect((await anon.request.get(`/api/public/share/${link.token}`)).status()).toBe(404);await anon.close();
});

test('QA7c import IDOR rejected for outsiders on both routes',async({page,browser})=>{
 const {p,d}=await fixture(page);const {ctx,page:outsider}=await newUserContext(browser,'QA7c outsider',`qa7c-${Date.now()}@example.com`);
 for(const route of [`/api/projects/${p}/import`,`/api/docs/${d}/import`])expect((await outsider.request.post(route,{multipart:{file:{name:'evil.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. REPLACED - DAY')}}})).status()).toBe(403);
 expect(await(await page.request.get(`/api/docs/${d}/script`)).text()).toContain('PRIVATEBODY7C');await ctx.close();
});

test('QA7c hostile upload geometry is rejected or every export remains usable',async({page})=>{
 const {p}=await fixture(page);const raw={format:'inkwell-screenplay',version:1,document:{meta:{template:'feature'},blocks:[{kind:'line',id:'s',type:'scene',runs:[{text:'INT. ROOM - DAY'}]},{kind:'line',id:'a',type:'action',ml:1e300,runs:[{text:'Hello'}]}]}};
 const r=await page.request.post(`/api/projects/${p}/import`,{multipart:{file:{name:'huge-margin.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(raw))}}});expect(r.status()).toBeLessThan(500);if(!r.ok())return;const {document}=await r.json();
 for(const format of ['fountain','fdx','html','txt','rtf','json','csv','docx']){const exported=await page.request.get(`/api/docs/${document.id}/export/${format}`);expect.soft(exported.status(),format).toBe(200);}
});

test('QA7c wrong import request bodies give actionable 4xx on both routes',async({page})=>{
 const {p,d}=await fixture(page);
 for(const path of [`/api/projects/${p}/import`,`/api/docs/${d}/import`])for(const data of [null,[],{file:{toString:null,valueOf:null}},1e300]){const r=await page.request.post(path,{data:JSON.stringify(data),headers:{'content-type':'application/json'}});expect(r.status()).toBe(400);expect((await r.json()).error).toContain('multipart');}
 const r=await page.request.post(`/api/projects/${p}/import`,{multipart:{file:{name:'empty.fdx',mimeType:'text/xml',buffer:Buffer.alloc(0)}}});expect(r.status()).toBe(400);const {error}=await r.json();expect(error).toContain('empty.fdx');expect(error).toMatch(/choose|save|export|try|select|complete/i);
});

test('QA7c share body boundaries and token guesses are 4xx with uniform errors',async({page})=>{
 const {p,d}=await fixture(page);
 for(const body of [{kind:'breakdown',docId:d,expiresDays:1e300},{kind:'breakdown',docId:d,label:[]},{kind:'breakdown',docId:d,resourceId:{toString:null,valueOf:null}},{kind:'breakdown',docId:d,expiresDays:[1]},null,[]]){const r=await page.request.post(`/api/projects/${p}/share-links`,{data:JSON.stringify(body),headers:{'content-type':'application/json'}});expect(r.status()).toBeGreaterThanOrEqual(400);expect(r.status()).toBeLessThan(500);}
 const responses=[];for(const token of ['short','constructor','a'.repeat(32),'a'.repeat(65)]){const r=await page.request.get(`/api/public/share/${token}`);expect(r.status()).toBe(404);responses.push(await r.text());}expect(new Set(responses).size).toBe(1);
});

test('QA7c imported formula scene number is neutralized in scene CSV',async({page})=>{
 const {p}=await fixture(page);const raw={format:'inkwell-screenplay',version:1,document:{meta:{template:'feature',sceneNumbers:{show:true,locked:true}},blocks:[{kind:'line',id:'s',type:'scene',sceneNumber:'=1+1',runs:[{text:'INT. ROOM - DAY'}]}]}};
 const r=await page.request.post(`/api/projects/${p}/import`,{multipart:{file:{name:'formula.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(raw))}}});expect(r.ok()).toBe(true);const {document}=await r.json();
 const csv=await page.request.get(`/api/docs/${document.id}/export/csv`);expect(csv.status()).toBe(200);expect(await csv.text()).toContain("'=1+1");
});

test('QA7c hostile title headings tags and category render as text in public and print',async({page,browser},info)=>{
 const {p}=await fixture(page);const evil='<img src=x onerror="window.qa7c=1">';const raw={format:'inkwell-screenplay',version:1,document:{meta:{template:'feature',titlePage:{title:evil,authors:evil,contact:evil},tags:[{id:'tag',name:evil,category:'constructor',element:true,color:evil}]},blocks:[{kind:'line',id:'s',type:'scene',runs:[{text:`INT. ${evil} - DAY`}]},{kind:'line',id:'a',type:'action',runs:[{text:'PRIVATEBODY7C',tags:['tag']}]}]}};
 const {document}=await(await page.request.post(`/api/projects/${p}/import`,{multipart:{file:{name:'xss.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(raw))}}})).json();
 const {link}=await(await page.request.post(`/api/projects/${p}/share-links`,{data:{kind:'breakdown',docId:document.id,label:evil}})).json();const anon=await browser.newContext();const guest=await anon.newPage();await guest.goto(`/share/${link.token}`);await expect(guest.getByRole('article')).toContainText(evil);expect(await guest.evaluate(()=>(window as any).qa7c)).toBeUndefined();expect(await guest.locator('img').count()).toBe(0);await guest.screenshot({path:info.outputPath('hostile-import-public.png'),fullPage:true});
 await page.goto(`/api/docs/${document.id}/breakdown/sheets.html`);await expect(page.locator('body')).toContainText(evil);expect(await page.evaluate(()=>(window as any).qa7c)).toBeUndefined();expect(await page.locator('img').count()).toBe(0);await anon.close();
});
