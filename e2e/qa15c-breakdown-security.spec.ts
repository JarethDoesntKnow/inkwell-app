import {test,expect} from '@playwright/test';
import {asAdmin,newUserContext} from './helpers';
import * as Y from 'yjs';
import {HocuspocusProvider} from '@hocuspocus/provider';
import WebSocket from 'ws';
import http from 'node:http';
async function fixture(page:any){
 await asAdmin(page);
 const {project}=await(await page.request.post('/api/projects',{data:{name:'QA15c private'}})).json();
 const r=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'private.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. PRIVATE - DAY\n\nSECRETQA15CACTION\n')}}});
 expect(r.ok()).toBe(true);return {p:project.id,d:(await r.json()).document.id};
}
async function connect(page:any,name:string){
 const token=(await page.context().cookies()).find((c:any)=>c.name.includes('session'))!.value;
 const y=new Y.Doc();const provider=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name,document:y,token,WebSocketPolyfill:WebSocket});
 await expect.poll(()=>provider.isSynced).toBe(true);return {y,provider};
}
for(const kind of ['chat','comments'])test(`QA15c ${kind} malformed display metadata cannot poison panel after reload`,async({page,browser},info)=>{
 const errors:string[]=[];page.on('pageerror',e=>errors.push(String(e)));
 const {p,d}=await fixture(page);const role=kind==='chat'?'viewer':'commenter';
 const email=`qa15c-${kind}-${Date.now()}@example.com`;const user=await newUserContext(browser,role,email);
 await page.request.post(`/api/projects/${p}/members`,{data:{email,role}});
 const c=await connect(user.page,kind==='chat'?`chat:${p}`:`comments:${d}`);
 const tab=kind==='chat'?'Chat':'Comments';
 try{
  const m={id:'hostile',text:'MESSAGE_QA15C',author:'attacker',authorName:{bad:'object'},ts:1,mentions:[]};
  if(kind==='chat')c.y.getArray('messages').push([m]);else c.y.getMap('threads').set('hostile',{id:'hostile',quote:{bad:'object'},createdAt:1,messages:[m]});
  await page.waitForTimeout(700);
  for(const step of ['open','reload']){
   if(step==='open')await page.goto(`/p/${p}/d/${d}`);else await page.reload();
   await expect(page.locator('.pm-script:visible')).toBeVisible();
   await page.getByRole('tab',{name:tab,exact:true}).click();await page.waitForTimeout(500);
   await page.screenshot({path:info.outputPath(`${kind}-${step}.png`)});
   await expect.soft(page.getByRole('navigation',{name:'Ribbon'}),`${kind} ${step}: app still rendered`).toBeVisible();
   await expect.soft(page.getByText('MESSAGE_QA15C',{exact:true}),`${kind} ${step}: message shown`).toBeVisible();
  }
  expect.soft(errors.filter(e=>/React error #31|Objects are not valid/.test(e)),'no React render crash').toEqual([]);
  expect((await page.request.post('/api/admin/backups')).status()).toBe(200);
 }finally{c.provider.destroy();c.y.destroy();await user.ctx.close();}
});
test('QA15c exact Origin matrix and share scope token mutation',async({page,browser})=>{
 const {p,d}=await fixture(page);const origin=`http://localhost:${process.env.E2E_PORT}`;
 for(const o of ['https://localhost:'+process.env.E2E_PORT,'http://localhost:1','http://localhost.evil.test:'+process.env.E2E_PORT,'null','https://evil.test',origin+'.evil.test']){
  expect((await page.request.post(`/api/projects/${p}/share-links`,{headers:{Origin:o},data:{kind:'breakdown',docId:d}})).status(),o).toBe(403);
 }
 const r=await page.request.post(`/api/projects/${p}/share-links`,{headers:{Origin:origin},data:{kind:'breakdown',docId:d}});
 expect(r.status()).toBe(200);const {link}=await r.json();
 const anon=await browser.newContext();try{
 const publicPage=await anon.newPage();const result=await publicPage.request.get(`/api/public/share/${link.token}`);
 expect(result.status()).toBe(200);expect(await result.text()).not.toContain('SECRETQA15CACTION');expect(result.headers()['cache-control']).toBe('no-store');
 for(let i=0;i<32;i++){const token=link.token.slice(0,i)+(link.token[i]==='A'?'B':'A')+link.token.slice(i+1);expect((await publicPage.request.get(`/api/public/share/${token}`)).status()).toBe(404);}
 expect((await publicPage.request.get(`/api/docs/${d}/script`)).status()).toBe(401);
 await page.request.delete(`/api/docs/${d}`);
 expect((await publicPage.request.get(`/api/public/share/${link.token}`)).status()).toBe(404);
 }finally{await anon.close();}
});
test('QA15c unrelated user cannot read or mutate project routes',async({page,browser})=>{
 const {p,d}=await fixture(page);const outsider=await newUserContext(browser,'outsider',`qa15c-out-${Date.now()}@example.com`);
 try{
 for(const path of [`/api/projects/${p}`,`/api/projects/${p}/members`,`/api/projects/${p}/share-links`,`/api/docs/${d}/script`,`/api/docs/${d}/snapshots`,...['json','fdx','html','docx','csv','txt','fountain','rtf'].map(f=>`/api/docs/${d}/export/${f}`),...['scenes.csv','elements.csv','sheets.html'].map(f=>`/api/docs/${d}/breakdown/${f}`)]){
 const r=await outsider.page.request.get(path);expect(r.status(),path).toBeGreaterThanOrEqual(400);expect(r.status(),path).toBeLessThan(500);expect(await r.text()).not.toContain('SECRETQA15CACTION');
 }
 for(const [path,data] of [[`/api/projects/${p}/duplicate`,{}],[`/api/projects/${p}/docs`,{name:'intrusion'}],[`/api/projects/${p}/share-links`,{kind:'breakdown',docId:d}],[`/api/docs/${d}/snapshots`,{name:'intrusion'}]] as const){
 const r=await outsider.page.request.post(path,{data});expect(r.status(),path).toBeGreaterThanOrEqual(400);expect(r.status(),path).toBeLessThan(500);
 }
 }finally{await outsider.ctx.close();}
});

test('QA15c collaboration socket refuses a foreign Origin that carries the session cookie (CSWSH)',async({page,context})=>{
 const {p,d}=await fixture(page);
 // Another origin of the same site (another port on this host, as with other self-hosted services): cookies are not port-scoped and SameSite=Lax sends them.
 const evilPort=Number(process.env.E2E_PORT)+7;
 const srv=http.createServer((_q,r)=>{r.setHeader('content-type','text/html');r.end('<!doctype html><title>evil</title>');});
 await new Promise<void>(r=>srv.listen(evilPort,()=>r()));
 const probe=async(url:string,tag:string)=>{
  const y=new Y.Doc();y.getArray('messages').push([{id:tag,text:tag,author:'evil',authorName:'Evil',ts:Date.now(),mentions:[]}]);
  const pg=await context.newPage();await pg.goto(url);
  const r=await pg.evaluate(async({port,docName,chatName,update})=>{
   const enc=(parts:(number|string|number[])[])=>{const out:number[]=[];const uint=(n:number)=>{while(n>127){out.push(128|(n&127));n>>>=7;}out.push(n);};
    for(const x of parts){if(typeof x==='number')uint(x);else if(typeof x==='string'){const b=[...new TextEncoder().encode(x)];uint(b.length);out.push(...b);}else{uint(x.length);out.push(...x);}}return new Uint8Array(out);};
   const ws=new WebSocket(`ws://localhost:${port}/collab`);ws.binaryType='arraybuffer';const got:Uint8Array[]=[];ws.onmessage=e=>got.push(new Uint8Array(e.data as ArrayBuffer));
   const opened=await new Promise<boolean>(res=>{ws.onopen=()=>res(true);ws.onerror=()=>res(false);setTimeout(()=>res(false),5000);});
   if(opened){
    for(const name of [docName,chatName])ws.send(enc([name,2,0,'not-a-token']));
    await new Promise(r=>setTimeout(r,800));
    ws.send(enc([docName,0,0,[0]]));ws.send(enc([chatName,0,2,update]));
    await new Promise(r=>setTimeout(r,1500));ws.close();
   }
   const text=got.map(b=>new TextDecoder().decode(b)).join('\n');
   return {opened,frames:got.length,readSecret:text.includes('SECRETQA15CACTION')};
  },{port:process.env.E2E_PORT,docName:`doc:${d}`,chatName:`chat:${p}`,update:[...Y.encodeStateAsUpdate(y)]});
  await pg.close();return r;
 };
 try{
  const control=await probe(`http://localhost:${process.env.E2E_PORT}/`,'SAME_ORIGIN_QA15C');
  const evil=await probe(`http://localhost:${evilPort}/evil.html`,'CSWSH_QA15C');
  console.log('CSWSH control',JSON.stringify(control),'foreign',JSON.stringify(evil));
  expect(control.readSecret,'control: the probe speaks the protocol').toBe(true);
  const chat=await connect(page,`chat:${p}`);const all=JSON.stringify(chat.y.getArray('messages').toJSON());chat.provider.destroy();chat.y.destroy();
  expect(all,'control write landed').toContain('SAME_ORIGIN_QA15C');
  expect.soft(evil.readSecret,'a foreign origin read the script over the socket').toBe(false);
  expect.soft(all,'a foreign origin wrote into the project chat over the socket').not.toContain('CSWSH_QA15C');
 }finally{srv.close();}
});

test('QA15c share-link kinds and document kinds: only live scripts of this project, one answer for every bad link',async({page,browser})=>{
 const {p,d}=await fixture(page);
 const other=await(await page.request.post('/api/projects',{data:{name:'QA15c other'}})).json();
 const otherDoc=await(await page.request.post(`/api/projects/${other.project.id}/docs`,{data:{kind:'script',name:'Other script'}})).json();
 const mk=async(kind:string)=>(await(await page.request.post(`/api/projects/${p}/docs`,{data:{kind,name:`QA15c ${kind}`}})).json()).document?.id;
 const docs:Record<string,string>={notes:await mk('notes'),mindmap:await mk('mindmap'),folder:await mk('folder'),otherProject:otherDoc.document.id,missing:'nope',proto:'__proto__'};
 const trashed=await mk('script');await page.request.delete(`/api/docs/${trashed}`);docs.trashed=trashed;
 for(const [what,docId] of Object.entries(docs)){const r=await page.request.post(`/api/projects/${p}/share-links`,{data:{kind:'breakdown',docId}});expect(r.status(),what).toBe(404);}
 for(const kind of ['BREAKDOWN','__proto__','constructor','toString','hasOwnProperty','','script','project',' breakdown']){const r=await page.request.post(`/api/projects/${p}/share-links`,{data:{kind,docId:d}});expect(r.status(),`kind ${JSON.stringify(kind)}`).toBe(400);}
 for(const docId of [{},[],{toString:1},true]){const r=await page.request.post(`/api/projects/${p}/share-links`,{data:{kind:'breakdown',docId}});expect(r.status(),JSON.stringify(docId)).toBe(400);}
 for(const expiresDays of [0,-1,3651,'abc',{},[]]){const r=await page.request.post(`/api/projects/${p}/share-links`,{data:{kind:'breakdown',docId:d,expiresDays}});expect(r.status(),JSON.stringify(expiresDays)).toBe(400);}
 // what the public answer carries
 const {link}=await(await page.request.post(`/api/projects/${p}/share-links`,{data:{kind:'breakdown',docId:d,label:'<b>crew</b>'}})).json();
 const anon=await browser.newContext();const ap=await anon.newPage();
 try{
  const body=await(await ap.request.get(`/api/public/share/${link.token}`)).text();
  for(const secret of [p,d,'ada@example.com','SECRETQA15CACTION','created_by','password'])expect(body,secret).not.toContain(secret);
  const gone=await(await ap.request.get('/api/public/share/'+'A'.repeat(32))).text();
  await page.request.delete(`/api/projects/${p}/share-links/${link.token}`);
  const revoked=await ap.request.get(`/api/public/share/${link.token}`);expect(revoked.status()).toBe(404);expect(await revoked.text()).toBe(gone);
  for(const t of ['__proto__','constructor','..%2f..%2fapi%2fme','A'.repeat(65),'%00'.repeat(10)]){const r=await ap.request.get(`/api/public/share/${t}`);expect(r.status(),t).toBe(404);}
 }finally{await anon.close();}
});

test('QA15c every mutating route answers hostile bodies with 4xx, never 500',async({page})=>{
 const {p,d}=await fixture(page);
 const routes:[string,string][]=[['POST','/api/projects'],['PATCH',`/api/projects/${p}`],['POST',`/api/projects/${p}/unlock`],['POST',`/api/projects/${p}/members`],['PATCH',`/api/projects/${p}/members/nobody`],['POST',`/api/projects/${p}/invites`],['POST',`/api/projects/${p}/docs`],['PATCH',`/api/docs/${d}`],['POST',`/api/docs/${d}/release-orphan-lock`],['POST',`/api/docs/${d}/export/pdf-batch`],['POST',`/api/docs/${d}/restore`],['POST',`/api/docs/${d}/snapshots`],['PATCH',`/api/docs/${d}/snapshots/nope`],['POST',`/api/docs/${d}/revisions/decide`],['POST',`/api/docs/${d}/translate`],['POST','/api/tts'],['POST',`/api/projects/${p}/share-links`],['POST','/api/notifications/read'],['PUT','/api/goals'],['POST','/api/progress'],['POST','/api/groups'],['POST','/api/admin/users']];
 const keys=['name','kind','docId','parentId','template','content','role','email','password','label','expiresDays','resourceId','text','ids','lineId','lang','target','voice','format','scenes','decisions','snapshotId','goal','words','date','userId','title','color','description','accept','reject','all','locked','groupId'];
 const bad=(v:string)=>'{'+keys.map(k=>`"${k}":${v}`).join(',')+'}';
 const bodies=['null','[]','"x"','123','{"__proto__":{"admin":true}}',bad('{"toString":1,"valueOf":1}'),bad('[[{}]]'),bad('{"a":{"b":{"c":[1,{"d":null}]}}}'),bad('1e308'),bad('-1'),bad('true'),'{"name":"'+'x'.repeat(200000)+'"}','{bad json'];
 const fails:string[]=[];
 for(const [method,url] of routes)for(const body of bodies){
  const r=await page.request.fetch(url,{method,headers:{'content-type':'application/json'},data:body});
  if(r.status()===500)fails.push(`${method} ${url} ${body.slice(0,60)} -> ${r.status()} ${(await r.text()).slice(0,80)}`);
 }
 console.log(fails.join('\n'));
 expect(fails).toEqual([]);
 expect((await page.request.get('/api/projects')).status()).toBe(200);
});

test('QA15c hostile values from an editor in the project doc keep duplicate, backups, account export, exports and the share page working',async({page,browser})=>{
 const {p,d}=await fixture(page);
 const email=`qa15c-ed-${Date.now()}@example.com`;const ed=await newUserContext(browser,'editor15c',email);
 await page.request.post(`/api/projects/${p}/members`,{data:{email,role:'editor'}});
 const proj=await connect(ed.page,`project:${p}`);const chat=await connect(ed.page,`chat:${p}`);
 try{
  const sub=new Y.Doc();sub.getText('t').insert(0,'x');
  let deep:any='end';for(let i=0;i<300;i++)deep={n:deep};
  const meta=proj.y.getMap('meta');
  for(const [k,v] of [['__proto__',{polluted:true}],['constructor','x'],['toString','x'],['prototype',{a:1}],['tag:__proto__',{name:'<img src=x onerror=alert(1)>',category:'__proto__'}],['tag:toString',{name:'=HYPERLINK("x")',category:'constructor'}],['qa15c-big',2n as any],['qa15c-bin',new Uint8Array([1,2,3])],['qa15c-deep',deep],['qa15c-sub',sub],['qa15c-huge','y'.repeat(2_000_000)]] as [string,unknown][])meta.set(k,v as any);
  const recs=proj.y.getMap('elements');recs.set('__proto__',{name:{bad:1}} as any);recs.set('constructor',{name:'ctor',category:'props'} as any);
  chat.y.getArray('messages').push([{id:'imp',text:'IMPERSONATED_QA15C',author:'not-me',authorName:'Ada Admin',ts:Date.now(),mentions:[]}]);
  await page.waitForTimeout(1200);
  const checks:[string,string,number][]=[['POST',`/api/projects/${p}/duplicate`,0],['POST','/api/admin/backups',0],['GET','/api/me/export',0],...['json','fdx','html','docx','csv','txt','fountain','rtf','pdf'].map(f=>['GET',`/api/docs/${d}/export/${f}`,0] as [string,string,number]),...['scenes.csv','elements.csv','sheets.html'].map(f=>['GET',`/api/docs/${d}/breakdown/${f}`,0] as [string,string,number])];
  const bad:string[]=[];
  for(const [method,url] of checks){const r=await page.request.fetch(url,{method});if(r.status()!==200)bad.push(`${method} ${url} ${r.status()} ${(await r.text()).slice(0,100)}`);}
  const sl=await(await page.request.post(`/api/projects/${p}/share-links`,{data:{kind:'breakdown',docId:d}})).json();
  const anon=await browser.newContext();const ap=await anon.newPage();const errs:string[]=[];ap.on('pageerror',e=>errs.push(String(e)));
  expect((await ap.request.get(`/api/public/share/${sl.link.token}`)).status()).toBe(200);
  await ap.goto(`/share/${sl.link.token}`);await expect(ap.getByRole('heading',{level:1})).toBeVisible();await anon.close();
  // the project still opens for the owner
  const errors:string[]=[];page.on('pageerror',e=>errors.push(String(e)));
  await page.goto(`/p/${p}/d/${d}`);await expect(page.locator('.pm-script:visible')).toBeVisible();
  console.log('hostile project bad routes',bad,'share errs',errs,'app errs',errors);
  expect(bad).toEqual([]);expect(errs).toEqual([]);expect(errors).toEqual([]);
  const own=await connect(page,`chat:${p}`);const m=(own.y.getArray('messages').toJSON() as any[]).find(x=>x.id==='imp');own.provider.destroy();own.y.destroy();
  expect.soft(m?.authorName,'a member posted chat under another member\'s name').not.toBe('Ada Admin');
 }finally{proj.provider.destroy();chat.provider.destroy();await ed.ctx.close();}
});

test('QA15c malformed uploads in every format: 4xx naming the file, or a clean script every exporter handles',async({page})=>{
 test.setTimeout(240_000);
 const {p,d}=await fixture(page);
 const rnd=Buffer.from(Array.from({length:4096},(_,i)=>(i*7919+13)%256));
 const laughs='<?xml version="1.0"?><!DOCTYPE l [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;"><!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;"><!ENTITY e "&c;&c;&c;&c;&c;&c;&c;&c;&c;&c;"><!ENTITY f "&e;&e;&e;&e;&e;&e;&e;&e;&e;&e;"><!ENTITY g "&f;&f;&f;&f;&f;&f;&f;&f;&f;&f;">]><FinalDraft><Content><Paragraph Type="Action"><Text>&g;&g;&g;</Text></Paragraph></Content></FinalDraft>';
 const deepXml='<FinalDraft><Content>'+'<Paragraph Type="Action">'.repeat(20000)+'</Content></FinalDraft>';
 const hostileJson=JSON.stringify({inkwell:1,blocks:[{type:'__proto__',id:'__proto__',text:{a:1},marks:[{type:'tag',attrs:{__proto__:{x:1}}}]},{type:'scene',id:'constructor',text:'<script>alert(1)</script>',sceneNumber:{toString:1}},null,7],meta:{__proto__:{x:1},margins:{left:1e308,right:-1e308,top:'NaN'},format:{fontSize:1e9},titlePage:{title:{a:1}}},breakdown:{elements:{__proto__:{name:1}},sheets:'x'}});
 const deepJson='['.repeat(100000)+']'.repeat(100000);
 const payloads:Record<string,Buffer>={tiny:Buffer.from('x'),binary:rnd,laughs:Buffer.from(laughs),deepXml:Buffer.from(deepXml),hostileJson:Buffer.from(hostileJson),deepJson:Buffer.from(deepJson),rtfDeep:Buffer.from('{\\rtf1'+'{'.repeat(100000)+'x'+'}'.repeat(100000)+'}'),bom:Buffer.from('﻿\u0000\u0000INT. X - DAY\n\n‮evil\n')};
 const exts=['fountain','spmd','txt','fdx','json','html','htm','docx','rtf','celtx','pdf','exe',''];
 const fails:string[]=[];let imported=0,refused=0;
 for(const ext of exts)for(const [what,buf] of Object.entries(payloads)){
  const name=`qa15c-${what}${ext?'.'+ext:''}`;
  const r=await page.request.post(`/api/projects/${p}/import`,{multipart:{file:{name,mimeType:'application/octet-stream',buffer:buf}}});
  const text=await r.text();
  if(r.status()>=500){fails.push(`${name}: ${r.status()} ${text.slice(0,100)}`);continue;}
  if(r.status()>=400){refused++;if(!text.includes(name))fails.push(`${name}: error does not name the file: ${text.slice(0,120)}`);continue;}
  imported++;const doc=JSON.parse(text).document.id;
  for(const f of ['json','fdx','html','docx','csv','txt','fountain','rtf','pdf']){const e=await page.request.get(`/api/docs/${doc}/export/${f}`);if(e.status()!==200)fails.push(`${name} export ${f}: ${e.status()}`);}
  for(const f of ['scenes.csv','elements.csv','sheets.html']){const e=await page.request.get(`/api/docs/${doc}/breakdown/${f}`);if(e.status()!==200)fails.push(`${name} breakdown ${f}: ${e.status()}`);}
 }
 // replacing an existing script with each hostile JSON/FDX
 for(const [name,buf] of [['r.json',Buffer.from(hostileJson)],['r.fdx',Buffer.from(laughs)],['r.fdx',Buffer.from(deepXml)]] as [string,Buffer][]){const r=await page.request.post(`/api/docs/${d}/import`,{multipart:{file:{name,mimeType:'application/octet-stream',buffer:buf}}});if(r.status()>=500)fails.push(`replace ${name}: ${r.status()}`);}
 const errors:string[]=[];page.on('pageerror',e=>errors.push(String(e)));
 await page.goto(`/p/${p}/d/${d}`);await expect(page.locator('.pm-script:visible')).toBeVisible();
 console.log(`uploads imported ${imported} refused ${refused}\n`+fails.join('\n'));
 expect(fails).toEqual([]);expect(errors).toEqual([]);
 expect((await page.request.get('/api/health')).status()).toBe(200);
});
