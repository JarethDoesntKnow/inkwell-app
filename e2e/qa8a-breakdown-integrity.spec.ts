import {test,expect} from '@playwright/test';
import {asAdmin} from './helpers';
import {unzipSync} from 'fflate';

test('QA8a server backup restores recoverable deleted-scene notes and elements',async({page},info)=>{
 await asAdmin(page);
 const {project}=await(await page.request.post('/api/projects',{data:{name:`QA8a orphan ${Date.now()}`}})).json();
 const script={meta:{template:'feature',lang:'en',production:{version:1,scenes:[{scene:0,notes:'HEIRLOOM CONTINUITY',items:[{category:'props',name:'Heirloom'}]}]}},blocks:[{kind:'line',id:'first',type:'scene',runs:[{text:'INT. FIRST - DAY'}]},{kind:'line',id:'a',type:'action',runs:[{text:'Quiet.'}]},{kind:'line',id:'second',type:'scene',runs:[{text:'EXT. SECOND - NIGHT'}]}]};
 const upload=async(name:string,buffer:Buffer)=>(await(await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name,mimeType:'application/json',buffer}}})).json()).document;
 const doc=await upload('Orphan.json',Buffer.from(JSON.stringify(script)));
 await page.goto(`/p/${project.id}/d/${doc.id}`);
 // builder: The editor can be visible before lazy loading releases screenplay input.
 await expect(page.locator('.pm-script[contenteditable="true"]:not([inert]):visible')).toBeVisible();
 await page.locator('.pm-script:visible').evaluate(root=>{const v=(root as any).inkView;let end=0;v.state.doc.forEach((n:any,pos:number)=>{if(n.textContent.includes('EXT. SECOND'))end=pos;});if(!end)throw Error('missing scene');v.dispatch(v.state.tr.delete(0,end));});
 await page.keyboard.press('Control+Alt+k');
 const scenes=page.getByRole('navigation',{name:'Scenes'});
 await scenes.getByRole('button').filter({hasText:/INT. FIRST|Deleted scene/}).click();
 await expect(page.getByRole('article',{name:'Breakdown of a deleted scene'})).toContainText('HEIRLOOM CONTINUITY');
 await page.screenshot({path:info.outputPath('recoverable-before-backup.png'),fullPage:true});
 await expect.poll(async()=>(await(await page.request.get(`/api/docs/${doc.id}/export/json`)).json()).document.blocks.some((b:any)=>b.id==='first')).toBe(false);
 const backup=await(await page.request.post('/api/admin/backups')).json();
 const files=unzipSync(await(await page.request.get(`/api/admin/backups/${backup.file}`)).body());
 const key=Object.keys(files).find(k=>k.endsWith(`-${doc.id}.json`));expect(key).toBeTruthy();
 const restored=await upload('Restored.json',Buffer.from(files[key!]));
 await page.goto(`/p/${project.id}/d/${restored.id}`);await expect(page.locator('.pm-script:visible')).toBeVisible();await page.keyboard.press('Control+Alt+k');
 await page.screenshot({path:info.outputPath('after-backup-restore.png'),fullPage:true});
 await expect(page.getByRole('navigation',{name:'Scenes'})).toContainText('Removed from the script');
});
