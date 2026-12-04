import {test,expect} from '@playwright/test';
import {asAdmin,newUserContext} from './helpers';
import {zipSync,strToU8} from 'fflate';
test('QA8c adversarial upload matrix and all exports stay usable',async({page},info)=>{
 await asAdmin(page);const {project}=await(await page.request.post('/api/projects',{data:{name:'QA8c uploads'}})).json();
 const cases:[string,Buffer][]=[...['fdx','html','rtf','fountain','txt','json','docx','celtx','pdf'].map(ext=>[`broken.${ext}`,Buffer.from('<broken\u0000>\\{\\rtf1 {"constructor":null}') ] as [string,Buffer]),['deep.json',Buffer.from('{"format":"inkwell-screenplay","version":1,"document":{"meta":{},"blocks":[],"unused":'+'['.repeat(12000)+'0'+']'.repeat(12000)+'}}')],['zip.docx',Buffer.from(zipSync({'word/document.xml':strToU8('<w:document><w:body><w:p><w:r><w:t>&lt;img src=x onerror=alert(1)&gt;</w:t></w:r></w:p></w:body></w:document>')}))],['large.txt',Buffer.from('X'.repeat(2*1024*1024))]];
 for(const [name,buffer] of cases){const r=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name,mimeType:'application/octet-stream',buffer}}});expect.soft(r.status(),name).toBeLessThan(500);if(!r.ok()){expect.soft((await r.json()).error,name).toBeTruthy();continue;}const {document}=await r.json();for(const format of ['fountain','fdx','html','rtf','txt','csv','json','docx']){const out=await page.request.get(`/api/docs/${document.id}/export/${format}`);expect.soft(out.status(),`${name} => ${format}`).toBe(200);}if(name!=='large.txt'){await page.goto(`/p/${project.id}/d/${document.id}`);await expect.soft(page.locator('.pm-script:visible'),name).toBeVisible();}}
 await page.screenshot({path:info.outputPath('hostile-upload-editor.png'),fullPage:true});
});

test('QA8c anonymous and outsider cannot export any format or mutate public resources',async({page,browser})=>{
 await asAdmin(page);const {project}=await(await page.request.post('/api/projects',{data:{name:'QA8c export permissions'}})).json();const {document}=await(await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'private.txt',mimeType:'text/plain',buffer:Buffer.from('PRIVATE')}}})).json();const anon=await browser.newContext();const other=await newUserContext(browser,'QA8c outsider',`qa8c-${Date.now()}@example.com`);
 for(const [client,status] of [[anon.request,401],[other.page.request,403]] as const)for(const f of ['json','fdx','html','rtf','docx','txt','fountain','csv'])expect((await client.get(`/api/docs/${document.id}/export/${f}`)).status(),f).toBe(status);
 const {link}=await(await page.request.post(`/api/projects/${project.id}/share-links`,{data:{kind:'breakdown',docId:document.id}})).json();for(const method of ['POST','PUT','PATCH','DELETE'])expect([401,403,404,405]).toContain((await anon.request.fetch(`/api/public/share/${link.token}`,{method,data:{notes:'changed'}})).status());
 await anon.close();await other.ctx.close();
});

test('QA8c browser same-site foreign-origin simple request cannot create a share',async({page,context})=>{
 await asAdmin(page);const {project}=await(await page.request.post('/api/projects',{data:{name:'QA8c browser CSRF'}})).json();const {document}=await(await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'private.txt',mimeType:'text/plain',buffer:Buffer.from('PRIVATE')}}})).json();const before=(await(await page.request.get(`/api/projects/${project.id}/share-links`)).json()).links.length;
 const attacker=await context.newPage();const origin=`http://localhost:${Number(process.env.E2E_PORT)+1}`;await attacker.route(`${origin}/**`,r=>r.fulfill({contentType:'text/html',body:'<html>attacker</html>'}));await attacker.goto(origin);
 await attacker.evaluate(async({port,p,d})=>{try{await fetch(`http://localhost:${port}/api/projects/${p}/share-links`,{method:'POST',mode:'no-cors',credentials:'include',headers:{'Content-Type':'text/plain'},body:JSON.stringify({kind:'breakdown',docId:d,label:'CSRF8C'})});}catch{}},{port:process.env.E2E_PORT,p:project.id,d:document.id});
 const after=(await(await page.request.get(`/api/projects/${project.id}/share-links`)).json()).links;expect(after.length).toBe(before);
});
