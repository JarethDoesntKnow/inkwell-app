import {test,expect} from '@playwright/test';
import {asAdmin} from './helpers';

test('module routes answer malformed bodies, content types and parameters with 4xx, never 500',async({page})=>{
 await asAdmin(page);
 const {project}=await page.request.post('/api/projects',{data:{name:'QA21b bodies'}}).then(r=>r.json());
 const {document}=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'A.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. ROOM - DAY\n\nA lamp.\n')}}}).then(r=>r.json());
 const deep='['.repeat(5000)+']'.repeat(5000);
 const bodies:[string,string][]=[['application/json','null'],['application/json','[]'],['application/json','"x"'],['application/json','{"kind":{"__proto__":{"x":1}}}'],['application/json','{"__proto__":{"kind":"breakdown"},"docId":"x"}'],['application/json',deep],['application/json','{"kind":"breakdown","docId":["a"],"expiresDays":"1e400"}'],['application/json','{"kind":"breakdown","docId":"'+document.id+'","expiresDays":1e-9}'],['application/json','{"kind":"breakdown","docId":"'+document.id+'","label":'+JSON.stringify('x'.repeat(200000))+'}'],['application/json','{bad json'],['text/plain','kind=breakdown'],['application/x-www-form-urlencoded','kind=breakdown&docId='+document.id],['multipart/form-data; boundary=zz','--zz\r\nContent-Disposition: form-data; name="kind"\r\n\r\nbreakdown\r\n--zz--'],['application/json','{"lineId":{"toString":1}}'],['application/json','{"lineId":"'+'a'.repeat(100000)+'"}'],['application/json','﻿{"kind":"breakdown"}'],['application/json; charset=utf-16','{"kind":"breakdown"}']];
 const routes=[`/api/projects/${project.id}/share-links`,`/api/docs/${document.id}/release-orphan-lock`,`/api/docs/${document.id}/snapshots`,`/api/docs/${document.id}/restore`];
 const bad:string[]=[];
 for(const r of routes)for(const [ct,b] of bodies){const res=await page.request.post(r,{headers:{'content-type':ct},data:Buffer.from(b)});if(res.status()>=500)bad.push(`${res.status()} POST ${r.replace(/\/[\w-]{10,}/g,'/:id')} ${ct} ${b.slice(0,40)}`);}
 for(const kind of ['sheets','elements','csv','%00','__proto__','constructor','..%2f..%2fetc','x'.repeat(3000)]){const res=await page.request.get(`/api/docs/${document.id}/breakdown/${kind}`);if(res.status()>=500)bad.push(`${res.status()} GET breakdown/${kind.slice(0,20)}`);}
 for(const t of ['%00'.repeat(10),'a'.repeat(64),'a'.repeat(65),'__proto__','..%2F..','x%20y'.repeat(10)]){const res=await page.request.get(`/api/share/${t}`);if(res.status()>=500)bad.push(`${res.status()} share ${t.slice(0,20)}`);}
 for(const t of ['%E0%A4%A','%','a'.repeat(5000)]){const res=await page.request.delete(`/api/projects/${project.id}/share-links/${t}`);if(res.status()>=500)bad.push(`${res.status()} delete share ${t.slice(0,20)}`);}
 expect(bad).toEqual([]);
});
