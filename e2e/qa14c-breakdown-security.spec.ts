import {test,expect} from '@playwright/test';
import {asAdmin,newUserContext} from './helpers';
import * as Y from 'yjs';
import {HocuspocusProvider} from '@hocuspocus/provider';
import WebSocket from 'ws';
import AxeBuilder from '@axe-core/playwright';
async function fixture(page:any){await asAdmin(page);const {project}=await(await page.request.post('/api/projects',{data:{name:'QA14c'}})).json();return project.id;}
async function scriptFixture(page:any){const p=await fixture(page);const r=await page.request.post(`/api/projects/${p}/import`,{multipart:{file:{name:'private.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. ROOM - DAY\n\nPRIVATE14 waits.\n\nEXT. YARD - NIGHT\n\nSECOND14 runs.\n')}}});expect(r.ok()).toBe(true);return {p,d:(await r.json()).document.id as string};}
async function connect(page:any,name:string){const token=(await page.context().cookies()).find((c:any)=>c.name.includes('session'))!.value;const y=new Y.Doc();const provider=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name,document:y,token,WebSocketPolyfill:WebSocket});await expect.poll(()=>provider.isSynced,{timeout:10000}).toBe(true);return {y,provider};}
/** An update that sets map[key] to `depth` nested one-element arrays (built byte by byte, so the sender's own encoder is never the limit). */
function deepUpdate(map:string,key:string,depth:number){const t=new Y.Doc();t.getMap(map).set(key,'MARKERX');const u=Y.encodeStateAsUpdate(t);const m=new TextEncoder().encode('MARKERX');let at=-1;for(let i=0;i<u.length&&at<0;i++)if(u[i]===119&&u[i+1]===7&&m.every((c,j)=>u[i+2+j]===c))at=i;const nb=new Uint8Array(depth*2+1);for(let i=0;i<depth;i++){nb[2*i]=117;nb[2*i+1]=1;}nb[2*depth]=126;const out=new Uint8Array(u.length-9+nb.length);out.set(u.slice(0,at));out.set(nb,at);out.set(u.slice(at+9),at+nb.length);return out;}
const FORMATS=['json','fdx','html','rtf','txt','csv','docx','fountain'];
async function readersOk(page:any,p:string,d:string,token:string,label:string){
 for(const f of FORMATS)expect.soft((await page.request.get(`/api/docs/${d}/export/${f}`)).status(),`${label} export ${f}`).toBe(200);
 for(const k of ['scenes.csv','elements.csv','sheets.html'])expect.soft((await page.request.get(`/api/docs/${d}/breakdown/${k}`)).status(),`${label} breakdown ${k}`).toBe(200);
 expect.soft((await page.request.get(`/api/docs/${d}/script`)).status(),`${label} script`).toBe(200);
 expect.soft((await page.request.get(`/api/public/share/${token}`)).status(),`${label} public`).toBe(200);
 expect.soft((await page.request.get(`/api/projects/${p}`)).status(),`${label} project`).toBe(200);
 expect.soft((await page.request.get('/api/health')).status(),`${label} health`).toBe(200);
}
test('QA14c non-script hostile mind node cannot poison reload',async({page},info)=>{
 const p=await fixture(page);const {document:d}=await(await page.request.post(`/api/projects/${p}/docs`,{data:{name:'Hostile mind',kind:'mindmap'}})).json();
 const {y,provider}=await connect(page,`doc:${d.id}`);try{
 y.getMap('mind').set('nodes',{root:null});await page.waitForTimeout(600);await page.goto(`/p/${p}/d/${d.id}`);await page.waitForTimeout(1000);await page.screenshot({path:info.outputPath('hostile-mind.png')});await expect(page.getByRole('application',{name:'Mind map'})).toBeVisible();
 await page.reload();await expect(page.getByRole('application',{name:'Mind map'})).toBeVisible();
 }finally{provider.destroy();y.destroy();}
});
test('QA14c nested metadata and project maps keep public exports available',async({page})=>{
 const p=await fixture(page);const r=await page.request.post(`/api/projects/${p}/import`,{multipart:{file:{name:'private.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. ROOM - DAY\n\nPRIVATE14\n')}}});const d=(await r.json()).document.id;const {link}=await(await page.request.post(`/api/projects/${p}/share-links`,{data:{kind:'breakdown',docId:d}})).json();
 for(const name of [`doc:${d}`,`project:${p}`]){const {y,provider}=await connect(page,name);try{
 y.transact(()=>{for(const map of name.startsWith('doc:')?['meta','cards','bookmarks']:['elements','elementFields','elementOrigins','elementFormerNames','elementAllocations','breakdown','characters','locations'])for(const key of ['constructor','__proto__','toJSON','titlePage','tag:x','props:old']){const nested=new Y.Map();nested.set('toJSON',null);nested.set('value',new Y.Text('hostile'));y.getMap(map).set(key,nested);}});await page.waitForTimeout(500);
 for(const f of ['json','fdx','html','rtf','txt','csv','docx','fountain'])expect.soft((await page.request.get(`/api/docs/${d}/export/${f}`)).status(),`${name} ${f}`).toBe(200);expect.soft((await page.request.get(`/api/public/share/${link.token}`)).status()).toBe(200);
 }finally{provider.destroy();y.destroy();}}
});
async function member(browser:any,page:any,p:string,role:string){const email=`qa14c-${role}-${Date.now()}-${Math.random().toString(36).slice(2,7)}@example.com`;const u=await newUserContext(browser,`QA14c ${role}`,email);expect((await page.request.post(`/api/projects/${p}/members`,{data:{email,role}})).ok()).toBe(true);return u;}
test('QA14c a commenter cannot poison the comments document and lock everyone out of the script',async({page,browser},info)=>{
 const p=await fixture(page);const {document:d}=await(await page.request.post(`/api/projects/${p}/docs`,{data:{name:'Comments target'}})).json();await page.goto(`/p/${p}/d/${d.id}`);await expect(page.locator('.pm-script:visible')).toBeVisible();
 const commenter=await member(browser,page,p,'commenter');
 {const {y,provider}=await connect(commenter.page,`comments:${d.id}`);try{y.getMap('threads').set('hostile',{id:'hostile',lineId:'x',messages:'not-an-array'});await commenter.page.waitForTimeout(700);}finally{provider.destroy();y.destroy();}}
 await commenter.ctx.close();await page.goto('/');await page.waitForTimeout(4000); // every connection gone: the server stores and unloads comments
 await page.goto(`/p/${p}/d/${d.id}`);await page.waitForTimeout(1500);await page.screenshot({path:info.outputPath('hostile-comments.png')});
 await expect.soft(page.getByText('Your access to this project was removed')).toHaveCount(0);await expect.soft(page.locator('.pm-script:visible')).toBeVisible();expect((await page.request.get('/api/health')).status()).toBe(200);
 expect.soft((await page.request.get(`/api/docs/${d.id}/export/txt`)).status(),'txt export').toBe(200);
 // the comments document must still load for a fresh connection
 const {y,provider}=await connect(page,`comments:${d.id}`);try{expect(y.getMap('threads').size).toBeGreaterThanOrEqual(0);}finally{provider.destroy();y.destroy();}
});
test('QA14c __proto__ attribute and mark keys cannot smuggle values past the script guard or a line lock',async({page},info)=>{
 const {p,d}=await scriptFixture(page);const errors:string[]=[];page.on('pageerror',e=>errors.push(String(e)));
 {const {y,provider}=await connect(page,`doc:${d}`);try{const lines=()=>y.getXmlFragment('prosemirror').toArray() as Y.XmlElement[];
  y.transact(()=>lines()[0].setAttribute('lockedBy','some-other-user'));await page.waitForTimeout(600);
  y.transact(()=>{lines()[0].setAttribute('__proto__',{sceneNumber:'99X',omitted:true,color:'red'} as any);const nested=new Y.Map();nested.set('x',new Y.Text('nested'));lines()[2].setAttribute('__proto__',nested as any);lines()[1].setAttribute('__proto__',{lockedBy:{a:1},level:[2],revLine:{},revType:[]} as any);(lines()[3].get(0) as Y.XmlText).format(0,3,{['__proto__']:{nosuchmark:{},tag:{id:{deep:1}}}} as any);});
  await page.waitForTimeout(800);}finally{provider.destroy();y.destroy();}}
 const {y,provider}=await connect(page,`doc:${d}`);try{const lines=y.getXmlFragment('prosemirror').toArray() as Y.XmlElement[];
  const kept=lines.map(l=>(l as any)._map.has('__proto__')&&!(l as any)._map.get('__proto__').deleted);const marks=((lines[3].get(0) as Y.XmlText).toDelta() as any[]).map(r=>!!r.attributes&&Object.getPrototypeOf(r.attributes)!==Object.prototype);
  expect.soft(kept,'no line keeps a __proto__ attribute (line 0 is locked by another user)').not.toContain(true);expect.soft(marks,'no run keeps a __proto__ mark').not.toContain(true);
 }finally{provider.destroy();y.destroy();}
 await page.goto(`/p/${p}/d/${d}`);await expect(page.locator('.pm-script:visible')).toBeVisible();await page.waitForTimeout(1500);await page.screenshot({path:info.outputPath('proto-after.png')});
 await expect.soft(page.locator('.pm-script:visible'),'every line keeps its text').toContainText('SECOND14');
 await expect.soft(page.locator('.pm-script:visible .el').first(),'the locked heading is not shown as omitted').not.toHaveClass(/omitted/);
 await page.waitForTimeout(1500);expect.soft(await(await page.request.get(`/api/docs/${d}/export/txt`)).text(),'server text kept after a client opened the page').toContain('SECOND14');expect.soft(errors).toEqual([]);
});
test('QA14c a viewer and an editor cannot break the server backup or mind map export with bigint, subdoc or deep values',async({page,browser})=>{
 const p=await fixture(page);const {document:m}=await(await page.request.post(`/api/projects/${p}/docs`,{data:{name:'Mind',kind:'mindmap'}})).json();
 expect((await page.request.post('/api/admin/backups')).status(),'backup works before').toBe(200);
 const viewer=await member(browser,page,p,'viewer');
 {const {y,provider}=await connect(viewer.page,`chat:${p}`);try{y.getArray('messages').push([{id:'x',author:'x',text:'hi',ts:1,big:12n} as any]);await viewer.page.waitForTimeout(700);}finally{provider.destroy();y.destroy();}}
 expect.soft((await page.request.post('/api/admin/backups')).status(),'backup after a viewer wrote a bigint into chat').toBe(200);
 {const {y,provider}=await connect(viewer.page,`chat:${p}`);try{y.getArray('messages').delete(0,y.getArray('messages').length);await viewer.page.waitForTimeout(500);}finally{provider.destroy();y.destroy();}}
 for(const [label,write] of [['subdoc in characters',(y:Y.Doc)=>y.getMap('characters').set('c1',{id:'c1',name:'A',sub:new Y.Doc()} as any)],['bigint in locations',(y:Y.Doc)=>y.getMap('locations').set('l1',{id:'l1',name:'B',big:7n} as any)]] as const){
  const {y,provider}=await connect(page,`project:${p}`);try{write(y);await page.waitForTimeout(700);}finally{provider.destroy();y.destroy();}
  expect.soft((await page.request.post('/api/admin/backups')).status(),`backup after ${label}`).toBe(200);
  {const c=await connect(page,`project:${p}`);c.y.transact(()=>{c.y.getMap('characters').delete('c1');c.y.getMap('locations').delete('l1');});await page.waitForTimeout(500);c.provider.destroy();c.y.destroy();}
 }
 {const {y,provider}=await connect(page,`doc:${m.id}`);try{y.getMap('mind').set('extra',{big:5n} as any);await page.waitForTimeout(700);}finally{provider.destroy();y.destroy();}}
 expect.soft((await page.request.get(`/api/docs/${m.id}/export/json`)).status(),'mind map export with a bigint').toBeLessThan(500);
 await viewer.ctx.close();
});
for(const kind of ['deep','bigint','binary','subdoc'] as const)test(`QA14c ${kind} values in script meta and project maps keep readers, exports and share available`,async({page},info)=>{
 const {p,d}=await scriptFixture(page);const {link}=await(await page.request.post(`/api/projects/${p}/share-links`,{data:{kind:'breakdown',docId:d}})).json();const errors:string[]=[];page.on('pageerror',e=>errors.push(String(e)));
 const value=()=>kind==='bigint'?(12n as any):kind==='binary'?new Uint8Array([1,2,3]):new Y.Doc();
 for(const name of [`doc:${d}`,`project:${p}`]){const {y,provider}=await connect(page,name);try{
  const maps=name.startsWith('doc:')?['meta']:['elements','elementFields','elementOrigins','elementFormerNames','elementAllocations','breakdown','characters','locations','removedSceneOrigins','elementAliases'];
  const keys=name.startsWith('doc:')?['titlePage','settings','tag:x','alias:x','format']:['x',`${d}|s`,'x|name|1',d];
  for(const map of maps)for(const key of keys){if(kind==='deep')Y.applyUpdate(y,deepUpdate(map,key,4000));else y.getMap(map).set(key,{v:value(),t:1,name:value(),items:[value()],id:value()} as any);}
  await page.waitForTimeout(800);}finally{provider.destroy();y.destroy();}}
 await readersOk(page,p,d,link.token,kind);
 await page.goto(`/p/${p}/d/${d}`);await expect(page.locator('.pm-script:visible')).toContainText('PRIVATE14');await page.keyboard.press('Control+Alt+k');await page.waitForTimeout(1200);await page.screenshot({path:info.outputPath(`${kind}-breakdown.png`)});
 await page.goto(`/share/${link.token}`);await expect(page.getByRole('main')).toBeVisible();await expect(page.getByText('INT. ROOM - DAY').first()).toBeVisible();await page.screenshot({path:info.outputPath(`${kind}-share.png`)});
 expect(errors).toEqual([]);
 for(const name of [`doc:${d}`,`project:${p}`]){const c=await connect(page,name);c.provider.destroy();c.y.destroy();}
});

test('QA14c B50 B12 hostile shared sheet and revoked link: text only, zero axe in both themes and at mobile width',async({page,browser},info)=>{
 const p=await fixture(page);const X='<img src=x onerror="window.__qa14c=1">';
 const r=await page.request.post(`/api/projects/${p}/import`,{multipart:{file:{name:'xss.fountain',mimeType:'text/plain',buffer:Buffer.from(`INT. ${X.toUpperCase()} - DAY\n\n${X.toUpperCase()}\nHello.\n\nAction ${X}.\n`)}}});expect(r.ok()).toBe(true);const d=(await r.json()).document.id;
 const {link}=await(await page.request.post(`/api/projects/${p}/share-links`,{data:{kind:'breakdown',docId:d,label:X}})).json();
 const pub=await(await page.request.get(`/api/public/share/${link.token}`)).json();const sceneId=pub.data.scenes[0].id;
 {const {y,provider}=await connect(page,`project:${p}`);try{y.getText(`bdnote:${d}|${sceneId}`).insert(0,`${X} </textarea><script>window.__qa14c=2</script> ${'long '.repeat(400)}`);await page.waitForTimeout(800);}finally{provider.destroy();y.destroy();}}
 const anon=await browser.newContext();const crew=await anon.newPage();const dialogs:string[]=[];crew.on('dialog',async dlg=>{dialogs.push(dlg.message());await dlg.dismiss();});
 for(const theme of ['dark','light'] as const){await crew.emulateMedia({colorScheme:theme});
  for(const width of [1400,390]){await crew.setViewportSize({width,height:900});await crew.goto(`/share/${link.token}`);await expect(crew.getByRole('main')).toContainText('Hello'.length?'IMG':'');
   await crew.waitForTimeout(500);await crew.screenshot({path:info.outputPath(`share-${theme}-${width}.png`),fullPage:false});
   expect.soft(await crew.evaluate(()=>(window as any).__qa14c)).toBeUndefined();expect.soft(await crew.locator('main img, main script').count()).toBe(0);
   expect.soft(await crew.locator('.pm-script, [contenteditable="true"]').count(),'no editor on the shared page').toBe(0);
   expect.soft(await crew.getByText('Action').count(),'no script action text on the shared page').toBe(0);
   const axe=await new AxeBuilder({page:crew}).analyze();expect.soft(axe.violations.map(v=>`${v.id}: ${v.nodes.length}`),`axe share ${theme} ${width}`).toEqual([]);}}
 expect((await page.request.delete(`/api/projects/${p}/share-links/${link.token}`)).ok()).toBe(true);
 for(const theme of ['dark','light'] as const){await crew.emulateMedia({colorScheme:theme});for(const width of [1400,390]){await crew.setViewportSize({width,height:900});await crew.goto(`/share/${link.token}`);await expect(crew.getByRole('heading',{name:'Link not available'})).toBeVisible();await crew.screenshot({path:info.outputPath(`revoked-${theme}-${width}.png`)});const axe=await new AxeBuilder({page:crew}).analyze();expect.soft(axe.violations.map(v=>v.id),`axe revoked ${theme} ${width}`).toEqual([]);}}
 const revoked=await crew.request.get(`/api/public/share/${link.token}`);const unknown=await crew.request.get(`/api/public/share/${'A'.repeat(32)}`);expect(revoked.status()).toBe(404);expect(await revoked.text()).toBe(await unknown.text());
 expect(dialogs).toEqual([]);await anon.close();
});
test('QA14c B10 share route bodies: hostile JSON shapes are 4xx, links only for live scripts of the same project',async({page})=>{
 const {p,d}=await scriptFixture(page);const {document:notes}=await(await page.request.post(`/api/projects/${p}/docs`,{data:{name:'Notes',kind:'notes'}})).json();const {document:folder}=await(await page.request.post(`/api/projects/${p}/docs`,{data:{name:'F',kind:'folder'}})).json();
 const other=(await(await page.request.post('/api/projects',{data:{name:'QA14c other'}})).json()).project.id;const url=`/api/projects/${p}/share-links`;
 const raw=['{"kind":"breakdown","docId":"'+d+'","__proto__":{"label":"x"}}','{"kind":"breakdown","docId":"'+d+'","expiresDays":1e309}','{"kind":"breakdown","docId":"'+d+'","label":{"toString":null}}','{"kind":["breakdown"]}','{"kind":"constructor","docId":"'+d+'"}','{"kind":"__proto__","docId":"'+d+'"}','{"kind":"breakdown","docId":{"$ne":null}}','[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]',JSON.stringify({kind:'breakdown',docId:d,label:'x'.repeat(5_000_000)}),'"breakdown"','null','{"kind":"breakdown","docId":"'+d+'","expiresDays":"Infinity"}','{"kind":"breakdown","docId":"'+d+'","expiresDays":-0}'];
 for(const body of raw){const r=await page.request.post(url,{headers:{'content-type':'application/json'},data:body});expect.soft(r.status(),body.slice(0,80)).toBeLessThan(500);}
 for(const [label,docId] of [['notes document',notes.id],['folder',folder.id],['other project script',(await(await page.request.post(`/api/projects/${other}/docs`,{data:{name:'theirs'}})).json()).document.id]] as const){
  const r=await page.request.post(url,{data:{kind:'breakdown',docId}});expect.soft(r.status(),`share link for a ${label}`).toBeGreaterThanOrEqual(400);expect.soft(r.status()).toBeLessThan(500);}
 const {link}=await(await page.request.post(url,{data:{kind:'breakdown',docId:d}})).json();
 expect.soft((await page.request.delete(`/api/projects/${other}/share-links/${link.token}`)).status(),'revoking through another project').toBe(404);
 expect.soft((await page.request.get(`/api/public/share/${link.token}`)).status()).toBe(200);
});
test('QA14c B8 B22 B26 hostile uploads: deep nesting, overflowing numbers, prototype identities; 4xx naming the file or a clean import with working exports',async({page})=>{
 const p=await fixture(page);const deep='['.repeat(200000)+']'.repeat(200000);
 const blocks=[{kind:'line',id:'__proto__',type:'scene',runs:[{text:'INT. A - DAY',tags:['__proto__']}]},{kind:'line',id:'constructor',type:'action',runs:[{text:'Lamp',tags:['constructor']}]}];
 const json=(meta:object)=>JSON.stringify({app:'inkwell',version:1,meta,blocks});
 const files:[string,string][]=[
  ['deep.json',`{"app":"inkwell","version":1,"meta":{"titlePage":${deep}},"blocks":[]}`],
  ['deepblocks.json',`{"app":"inkwell","version":1,"meta":{},"blocks":${deep}}`],
  ['numbers.json',json({format:{marginLeft:1e400,marginRight:-1e400,fontSize:1e400,pageHeight:'1e400'},sceneNumbers:{start:1e400},lang:'__proto__'}).replace(/"1e400"/,'1e400')],
  ['proto.json',json({tags:[{id:'__proto__',name:'__proto__',category:'__proto__',elementId:'__proto__'},{id:'constructor',name:'toString',category:'constructor',elementId:'constructor'}],production:{version:1,scenes:[{scene:0,items:[{elementId:'__proto__',name:'__proto__',category:'props'}]}],elements:{'__proto__':{id:'__proto__',origin:'__proto__',name:'__proto__',category:'props'}},formerNames:[{id:'__proto__',key:'__proto__',t:1e400}]}})],
  ['proto.fdx',`<?xml version="1.0"?><FinalDraft DocumentType="Script"><Content><Paragraph Type="Scene Heading" __proto__="x"><Text>INT. A - DAY</Text></Paragraph><Paragraph Type="__proto__"><Text>Lamp</Text></Paragraph></Content><TagData><TagCategories><TagCategory Id="__proto__" Name="__proto__" Number="1e400"/></TagCategories></TagData></FinalDraft>`],
 ];
 for(const [name,body] of files){const r=await page.request.post(`/api/projects/${p}/import`,{multipart:{file:{name,mimeType:'application/octet-stream',buffer:Buffer.from(body)}}});const status=r.status();
  expect.soft(status,`${name} never 500`).toBeLessThan(500);
  if(status>=400){const msg=(await r.json()).error||'';expect.soft(msg,`${name} error names the file`).toContain(name);expect.soft(msg,`${name} error is plain words`).not.toMatch(/stack|RangeError|undefined/i);continue;}
  const d=(await r.json()).document.id;for(const f of FORMATS)expect.soft((await page.request.get(`/api/docs/${d}/export/${f}`)).status(),`${name} export ${f}`).toBe(200);
  for(const k of ['scenes.csv','elements.csv','sheets.html'])expect.soft((await page.request.get(`/api/docs/${d}/breakdown/${k}`)).status(),`${name} ${k}`).toBe(200);
 }
 expect(await page.evaluate(()=>({} as any).polluted)).toBeUndefined();expect((await page.request.get('/api/health')).status()).toBe(200);
});
test('QA14c socket flood and oversized values degrade gracefully: server answers, others keep syncing',async({page,playwright,baseURL})=>{
 const {p,d}=await scriptFixture(page);const {link}=await(await page.request.post(`/api/projects/${p}/share-links`,{data:{kind:'breakdown',docId:d}})).json();
 const {y,provider}=await connect(page,`project:${p}`);const watcher=await connect(page,`doc:${d}`);
 // builder: Use a fresh HTTP connection so the health probe does not race an idle pooled socket under load.
 const healthRequest=await playwright.request.newContext({baseURL,storageState:await page.context().storageState()});
 try{
  const started=Date.now();for(let i=0;i<1500;i++)y.getMap('elementFields').set(`x|notes|${i}`,{v:'n'+i,t:i});
  y.getMap('breakdown').set('huge',{notes:'x'.repeat(8_000_000)});
  const health=await healthRequest.get('/api/health',{timeout:15000});expect(health.status()).toBe(200);
  // a normal edit from another connection still reaches the server promptly
  const line=watcher.y.getXmlFragment('prosemirror').get(1) as Y.XmlElement;(line.get(0) as Y.XmlText).insert(0,'FLOODOK ');
  await expect.poll(async()=>(await(await page.request.get(`/api/docs/${d}/export/txt`)).text()),{timeout:15000}).toContain('FLOODOK');
  expect((await page.request.get(`/api/public/share/${link.token}`,{timeout:15000})).status()).toBe(200);
  console.log('flood handled in',Date.now()-started,'ms');
 }finally{provider.destroy();y.destroy();watcher.provider.destroy();watcher.y.destroy();await healthRequest.dispose();}
});
