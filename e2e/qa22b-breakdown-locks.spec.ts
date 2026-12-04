import {test,expect} from '@playwright/test';
import {asAdmin,newUserContext} from './helpers';

test('lock release: group-lowered and commenter holders can be released with nothing else changed; active editors (incl. re-promoted) cannot be released',async({page,browser})=>{
 await asAdmin(page);
 const owner=await newUserContext(browser,'Lock owner 22b',`qa22b-owner-${Date.now()}@example.com`);
 const names=['group','commenter','active','repromoted'];
 const holders=await Promise.all(names.map(k=>newUserContext(browser,`Holder ${k}`,`qa22b-${k}-${Date.now()}@example.com`)));
 try{
  const ids=await Promise.all(holders.map(h=>h.page.request.get('/api/me').then(r=>r.json()).then(j=>j.user)));
  const {project}=await owner.page.request.post('/api/projects',{data:{name:'QA22b locks'}}).then(r=>r.json());
  const {group}=await page.request.post('/api/groups',{data:{name:`QA22b lock crew ${Date.now()}`}}).then(r=>r.json());
  expect((await page.request.post(`/api/groups/${group.id}/members`,{data:{email:ids[0].email,role:'member'}})).ok()).toBe(true);
  const link=await owner.page.request.patch(`/api/projects/${project.id}`,{data:{groupId:group.id,groupRole:'editor'}});
  if(!link.ok()){ // only admins may link groups
   expect((await page.request.patch(`/api/projects/${project.id}`,{data:{groupId:group.id,groupRole:'editor'}})).ok()).toBe(true);
  }
  for(const u of ids.slice(1))expect((await owner.page.request.post(`/api/projects/${project.id}/members`,{data:{email:u.email,role:'editor'}})).ok()).toBe(true);
  const blocks=ids.map((u:any,i:number)=>({kind:'line',id:`held-${i}`,type:'action',lockedBy:u.id,runs:[{text:`Held ${i} `},{text:'bold',bold:true}]}));
  const doc={format:'inkwell-screenplay',version:1,document:{meta:{template:'feature'},blocks}};
  const {document}=await owner.page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'locks.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))}}}).then(r=>r.json());
  const read=async()=>(await owner.page.request.get(`/api/docs/${document.id}/export/json`).then(r=>r.json()));
  const before=await read();
  // lower the group's role, make one a commenter, demote and re-promote another
  const lower=await owner.page.request.patch(`/api/projects/${project.id}`,{data:{groupId:group.id,groupRole:'viewer'}});
  if(!lower.ok())expect((await page.request.patch(`/api/projects/${project.id}`,{data:{groupId:group.id,groupRole:'viewer'}})).ok()).toBe(true);
  expect((await owner.page.request.patch(`/api/projects/${project.id}/members/${ids[1].id}`,{data:{role:'commenter'}})).ok()).toBe(true);
  expect((await owner.page.request.patch(`/api/projects/${project.id}/members/${ids[3].id}`,{data:{role:'viewer'}})).ok()).toBe(true);
  expect((await owner.page.request.patch(`/api/projects/${project.id}/members/${ids[3].id}`,{data:{role:'editor'}})).ok()).toBe(true);
  const route=`/api/docs/${document.id}/release-orphan-lock`;
  const st:number[]=[];for(let i=0;i<4;i++)st.push((await owner.page.request.post(route,{data:{lineId:`held-${i}`}})).status());
  console.log('release statuses',st);
  const after=await read();
  const lines=(j:any)=>JSON.stringify(j).match(/"id":"held-\d"[^}]*}/g);
  const find=(j:any,id:string)=>{let hit:any;JSON.stringify(j,(k,v)=>{if(v&&v.id===id)hit=v;return v;});return hit;};
  for(let i=0;i<4;i++){
   const b=find(before,`held-${i}`),a=find(after,`held-${i}`);
   expect(a,`line ${i} still present`).toBeTruthy();
   const {lockedBy:_l1,...restB}=b;const {lockedBy:_l2,...restA}=a;
   expect(restA,`line ${i}: nothing but the lock may change`).toEqual(restB);
   if(i<2)expect(a.lockedBy,`holder ${names[i]} can no longer edit: lock released`).toBeFalsy();
   else expect(a.lockedBy,`holder ${names[i]} can still edit: lock must stay`).toBe(ids[i].id);
  }
  expect(st.slice(0,2)).toEqual([200,200]);
  expect(st[2]).toBeGreaterThanOrEqual(400);expect(st[3]).toBeGreaterThanOrEqual(400);
  void lines;
 }finally{await owner.ctx.close();for(const h of holders)await h.ctx.close();}
});
