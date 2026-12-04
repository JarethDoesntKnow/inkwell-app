import {test,expect} from '@playwright/test';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { type Line } from '@inkwell/shared/kernel';
import {asAdmin} from './helpers';

test('QA3 revision-cut scene is excluded consistently from public and printable sheets', async ({page,browser},info) => {
  await asAdmin(page);
  const {project} = await (await page.request.post('/api/projects',{data:{name:`QA3 revisions ${Date.now()}`}})).json();
  const script = parseFountain('INT. ROOM - DAY\n\nA lamp waits.\n\nEXT. ROAD - NIGHT\n\nA car waits.\n');
  const heading = (script.blocks as Line[]).find(l=>l.type==='scene')!;
  heading.runs = heading.runs.map(r=>({...r,del:true}));
  const {document} = await (await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'QA3.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(script))}}})).json();
  await page.goto(`/p/${project.id}/d/${document.id}`);
  await expect(page.locator('.pm-script:visible')).toBeVisible();
  await page.keyboard.press('Control+Alt+k');
  await expect(page.locator('.breakdown:visible')).toBeVisible();
  await page.screenshot({path:info.outputPath('revision-cut-sheet.png'),fullPage:true});
  const {link} = await (await page.request.post(`/api/projects/${project.id}/share-links`,{data:{kind:'breakdown',docId:document.id}})).json();
  const guest = await browser.newContext();
  try {
    const publicData = await (await guest.request.get(`/api/public/share/${link.token}`)).json();
    expect(JSON.stringify(publicData)).not.toContain('INT. ROOM');
    expect(JSON.stringify(publicData)).toContain('EXT. ROAD');
  } finally {await guest.close();}
  const printable = await (await page.request.get(`/api/docs/${document.id}/breakdown/sheets.html`)).text();
  expect(printable.match(/<article class="sheet">/g)).toHaveLength(1);
});

test('QA3 one entity joins two scripts, renames both sheets, and keeps graph backlinks', async ({page},info) => {
  await asAdmin(page);
  const {project} = await (await page.request.post('/api/projects',{data:{name:`QA3 multi ${Date.now()}`}})).json();
  const docs:string[] = [];
  for (const name of ['First','Second']) {
    const {document} = await (await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:`${name}.fountain`,mimeType:'text/plain',buffer:Buffer.from('INT. ROOM - DAY\n\nA lamp waits.\n')}}})).json();
    docs.push(document.id);
    await page.goto(`/p/${project.id}/d/${document.id}`);
    await expect(page.locator('.pm-script:visible')).toBeVisible();
    await page.keyboard.press('Control+Alt+k');
    const sheet = page.getByRole('article',{name:'Breakdown sheet for scene 1'});
    await sheet.getByLabel('Element to add to this scene').fill('Shared lamp');
    await sheet.getByRole('button',{name:'Add',exact:true}).click();
    await expect.poll(async()=>(await page.request.get(`/api/docs/${document.id}/breakdown/scenes.csv`)).text()).toContain('Shared lamp');
  }
  await page.getByRole('article').getByRole('button',{name:/^Shared lamp/}).first().click();
  const entity = page.locator('.entity-page:visible');
  await expect(entity.getByRole('region',{name:'Scenes in First'})).toBeVisible();
  await expect(entity.getByRole('region',{name:'Scenes in Second'})).toBeVisible();
  await entity.getByLabel('Element name').fill('Renamed lamp');
  await entity.getByLabel('Element name').blur();
  for (const id of docs) {
    await expect.poll(async()=>(await page.request.get(`/api/docs/${id}/breakdown/scenes.csv`)).text()).toContain('Renamed lamp');
  }
  await entity.getByRole('button',{name:'Show in graph'}).click();
  await expect(page.locator('svg:visible text',{hasText:'Renamed lamp'})).toHaveCount(1);
  await page.screenshot({path:info.outputPath('graph-dark.png'),fullPage:true});
  await page.evaluate(()=>document.documentElement.setAttribute('data-theme','light'));
  await page.screenshot({path:info.outputPath('graph-light.png'),fullPage:true});
  await page.setViewportSize({width:390,height:844});
  await page.screenshot({path:info.outputPath('graph-mobile.png'),fullPage:true});
});

test('QA3 imported unknown category remains visible as miscellaneous', async ({page},info) => {
  await asAdmin(page);
  const {project} = await (await page.request.post('/api/projects',{data:{name:`QA3 category ${Date.now()}`}})).json();
  const script = parseFountain('INT. ROOM - DAY\n\nA lamp waits.\n');
  script.meta.tags = [{id:'lamp',name:'Hero lamp',category:'constructor',color:'#a371f7',element:true}];
  const action = (script.blocks as Line[]).find(l=>l.type==='action')!;
  action.runs = [{text:'A '},{text:'lamp',tags:['lamp']},{text:' waits.'}];
  const {document} = await (await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'QA3.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(script))}}})).json();
  await page.goto(`/p/${project.id}/d/${document.id}`);
  await expect(page.locator('.pm-script:visible')).toBeVisible();
  await page.keyboard.press('Control+Alt+k');
  await expect(page.locator('.breakdown:visible')).toBeVisible();
  await page.screenshot({path:info.outputPath('unknown-category.png'),fullPage:true});
  await expect(page.getByRole('article',{name:'Breakdown sheet for scene 1'})).toContainText('Hero lamp');
});
