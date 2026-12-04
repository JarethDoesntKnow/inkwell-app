import {test,expect} from '@playwright/test';
import {asAdmin,newUserContext} from './helpers';

test('the owner can release a line lock whose holder can no longer edit (disabled account, or demoted to viewer)',async({page,browser})=>{
 await asAdmin(page);
 const owner=await newUserContext(browser,'Lock owner 21b',`qa21b-owner-${Date.now()}@example.com`);
 const holders=await Promise.all(['disabled','viewer','commenter'].map(k=>newUserContext(browser,`Holder ${k}`,`qa21b-${k}-${Date.now()}@example.com`)));
 try{
  const ids=await Promise.all(holders.map(h=>h.page.request.get('/api/me').then(r=>r.json()).then(j=>j.user)));
  const {project}=await owner.page.request.post('/api/projects',{data:{name:'QA21b stuck locks'}}).then(r=>r.json());
  for(const u of ids)expect((await owner.page.request.post(`/api/projects/${project.id}/members`,{data:{email:u.email,role:'editor'}})).ok()).toBe(true);
  const doc={format:'inkwell-screenplay',version:1,document:{meta:{template:'feature'},blocks:ids.map((u:any,i:number)=>({kind:'line',id:`held-${i}`,type:'action',lockedBy:u.id,runs:[{text:`Held ${i}`}]}))}};
  const {document}=await owner.page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'locks.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))}}}).then(r=>r.json());
  expect((await page.request.patch(`/api/admin/users/${ids[0].id}`,{data:{disabled:true}})).ok()).toBe(true);
  expect((await owner.page.request.patch(`/api/projects/${project.id}/members/${ids[1].id}`,{data:{role:'viewer'}})).ok()).toBe(true);
  expect((await owner.page.request.patch(`/api/projects/${project.id}/members/${ids[2].id}`,{data:{role:'commenter'}})).ok()).toBe(true);
  const route=`/api/docs/${document.id}/release-orphan-lock`;
  const statuses=[];for(let i=0;i<3;i++)statuses.push((await owner.page.request.post(route,{data:{lineId:`held-${i}`}})).status());
  // the holders themselves cannot unlock: disabled cannot sign in; viewer/commenter cannot write the script
  const viewerUnlock=await holders[1].page.request.post(route,{data:{lineId:'held-1'}});
  console.log('owner release statuses',statuses,'viewer self-release',viewerUnlock.status());
  expect(statuses,'owner should be able to release locks held by people who can no longer edit').toEqual([200,200,200]);
 }finally{await owner.ctx.close();for(const h of holders)await h.ctx.close();}
});
