import {test,expect,type Page} from '@playwright/test';
import {asAdmin} from './helpers';
test.use({serviceWorkers:'block'});
async function cmd(page:Page,name:string){await page.keyboard.press('Control+p');await page.getByRole('dialog').getByRole('combobox').or(page.getByRole('dialog').getByRole('textbox')).first().fill(name);await page.keyboard.press('Enter');}

// B5/B68: a tag carrying a deleted identity must not be counted as a use of a new element that took its name, in any view
test('QA21a Elements table does not attribute a deleted element\'s tag to a new element with the same name',async({page},info)=>{
 await asAdmin(page);
 const {project}=await(await page.request.post('/api/projects',{data:{name:'QA21a stale usage'}})).json();
 const r=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Stale.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. STUDIO - DAY\n\nContinuity lamp')}}});expect(r.ok()).toBeTruthy();
 const {document}=await r.json();
 await page.goto(`/p/${project.id}/d/${document.id}`);await expect(page.locator('.pm-script:visible')).toContainText('Continuity');
 await page.waitForTimeout(400);
 if(!await page.getByRole('button',{name:/Breakdown mode/}).isVisible())await cmd(page,'Toggle breakdown mode');
 await page.locator('.pm-script:visible').focus();await page.keyboard.press('Control+End');await page.keyboard.press('Control+Shift+ArrowLeft');await page.keyboard.press('Control+Shift+g');
 const bubble=page.getByRole('dialog',{name:'Breakdown tagger'});await bubble.getByLabel('Element name').fill('Hero lamp');await bubble.getByRole('button',{name:'Tag as Props',exact:true}).click();
 await cmd(page,'Open characters & locations database');await page.getByRole('button',{name:'Props & elements',exact:true}).click();
 // give the tagged element a record, then delete it ("Clear details" removes the element)
 await page.getByLabel('Notes for Hero lamp').fill('old element notes');await page.getByLabel('Notes for Hero lamp').blur();
 await page.getByRole('button',{name:'Clear details for Hero lamp',exact:true}).click();
 await page.getByLabel('New element name').fill('Hero lamp');await page.getByRole('button',{name:'Add',exact:true}).click();
 const row=page.getByRole('row',{name:/Hero lamp/});
 await expect(row).toHaveCount(1);
 await page.screenshot({path:info.outputPath('database-after-reuse.png'),fullPage:true});
 const dbRow=(await row.innerText()).replace(/\s+/g,' ');
 // the breakdown view's own element list, which follows identities
 await page.keyboard.press('Control+Alt+k');await expect(page.getByText('Loading breakdown…')).toHaveCount(0);
 await page.getByRole('button',{name:/^Elements \(/}).click();
 await page.screenshot({path:info.outputPath('breakdown-elements.png'),fullPage:true});
 const csv=await(await page.request.get(`/api/docs/${document.id}/export/json`)).json();
 console.log('DB ROW',dbRow,'EXPORT ELEMENTS',JSON.stringify(csv.document.meta.production?.elements||{}));
 // the new element is not tagged anywhere: the Database must say so
 expect(dbRow).toContain('Not tagged in any script yet');
});

// B1/B36: after "Clear details" deletes an element, its old values must not be written into a new element of the same name
test('QA21a focusing a field of a re-created element (tagged) does not copy the deleted element\'s notes into it',async({page},info)=>{
 await asAdmin(page);
 const {project}=await(await page.request.post('/api/projects',{data:{name:'QA21a stale fields'}})).json();
 const r=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Fields.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. STUDIO - DAY\n\nContinuity lamp')}}});expect(r.ok()).toBeTruthy();
 const {document}=await r.json();
 await page.goto(`/p/${project.id}/d/${document.id}`);await expect(page.locator('.pm-script:visible')).toContainText('Continuity');
 await page.waitForTimeout(400);
 if(!await page.getByRole('button',{name:/Breakdown mode/}).isVisible())await cmd(page,'Toggle breakdown mode');
 await page.locator('.pm-script:visible').focus();await page.keyboard.press('Control+End');await page.keyboard.press('Control+Shift+ArrowLeft');await page.keyboard.press('Control+Shift+g');
 const bubble=page.getByRole('dialog',{name:'Breakdown tagger'});await bubble.getByLabel('Element name').fill('Smoke gun');await bubble.getByRole('button',{name:'Tag as Props',exact:true}).click();
 await cmd(page,'Open characters & locations database');await page.getByRole('button',{name:'Props & elements',exact:true}).click();
 await page.getByLabel('Notes for Smoke gun').fill('rented from FX house');await page.getByLabel('Notes for Smoke gun').blur();
 await page.waitForTimeout(300);
 await page.getByRole('button',{name:'Clear details for Smoke gun',exact:true}).click();
 await page.getByLabel('New element name').fill('Smoke gun');await page.getByRole('button',{name:'Add',exact:true}).click();
 await expect(page.getByRole('row',{name:/Smoke gun/})).toHaveCount(1);
 const shown=await page.getByLabel('Notes for Smoke gun').inputValue();
 await page.getByLabel('Notes for Smoke gun').focus();await page.getByLabel('Notes for Smoke gun').blur();
 await page.waitForTimeout(500);
 await page.reload();const tab=page.getByRole('button',{name:'Props & elements',exact:true});await page.waitForTimeout(1500);if(!await tab.isVisible())await cmd(page,'Open characters & locations database');await tab.click();
 await page.screenshot({path:info.outputPath('after-reload.png'),fullPage:true});
 const stored=await page.getByLabel('Notes for Smoke gun').inputValue();
 console.log('SHOWN BEFORE FOCUS',JSON.stringify(shown),'STORED AFTER RELOAD',JSON.stringify(stored));
 expect({shown,stored}).toEqual({shown:'',stored:''});
});

// B24/B34: tabbing through a field that shows an outdated value must not overwrite a collaborator's newer value
test('QA21a Database field showing a stale value does not revert a collaborator edit on blur',async({page,browser},info)=>{
 await asAdmin(page);
 const {project}=await(await page.request.post('/api/projects',{data:{name:'QA21a stale blur'}})).json();
 const r=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Blur.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. STUDIO - DAY\n\nContinuity lamp')}}});expect(r.ok()).toBeTruthy();
 const {document}=await r.json();
 const open=async(p:Page)=>{await p.goto(`/p/${project.id}/d/${document.id}`);await expect(p.locator('.pm-script:visible')).toContainText('Continuity');await cmd(p,'Open characters & locations database');await p.getByRole('button',{name:'Props & elements',exact:true}).click();};
 await open(page);
 await page.getByLabel('New element name').fill('Fog machine');await page.getByRole('button',{name:'Add',exact:true}).click();
 await page.getByLabel('Notes for Fog machine').fill('A: hire from Acme');await page.getByLabel('Notes for Fog machine').blur();
 const other=await browser.newContext();const b=await other.newPage();await asAdmin(b);await open(b);
 await expect(b.getByLabel('Notes for Fog machine')).toHaveValue('A: hire from Acme');
 await b.getByLabel('Notes for Fog machine').fill('B: Acme cancelled, use the studio unit');await b.getByLabel('Notes for Fog machine').blur();
 await page.waitForTimeout(1500);
 const shownToA=await page.getByLabel('Notes for Fog machine').inputValue();
 await page.screenshot({path:info.outputPath('a-before-tab.png'),fullPage:true});
 // A only tabs through the field
 await page.getByLabel('Notes for Fog machine').focus();await page.keyboard.press('Tab');
 await page.waitForTimeout(1500);
 const finalB=await b.getByLabel('Notes for Fog machine').inputValue();
 await b.reload();const tab=b.getByRole('button',{name:'Props & elements',exact:true});await b.waitForTimeout(1500);if(!await tab.isVisible())await cmd(b,'Open characters & locations database');await tab.click();
 const stored=await b.getByLabel('Notes for Fog machine').inputValue();
 console.log('SHOWN TO A',JSON.stringify(shownToA),'B LIVE',JSON.stringify(finalB),'STORED',JSON.stringify(stored));
 await other.close();
 expect(stored).toBe('B: Acme cancelled, use the studio unit');
});

// B68: the entity page of a deleted identity (opened from a stale tag) must not show or edit the element that later took its name
test('QA21a entity page of a deleted element does not show or edit its same-name replacement',async({page},info)=>{
 await asAdmin(page);
 const {project}=await(await page.request.post('/api/projects',{data:{name:'QA21a stale entity page'}})).json();
 const r=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Page.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. STUDIO - DAY\n\nContinuity lamp')}}});expect(r.ok()).toBeTruthy();
 const {document}=await r.json();
 await page.goto(`/p/${project.id}/d/${document.id}`);await expect(page.locator('.pm-script:visible')).toContainText('Continuity');
 await page.waitForTimeout(400);
 if(!await page.getByRole('button',{name:/Breakdown mode/}).isVisible())await cmd(page,'Toggle breakdown mode');
 await page.locator('.pm-script:visible').focus();await page.keyboard.press('Control+End');await page.keyboard.press('Control+Shift+ArrowLeft');await page.keyboard.press('Control+Shift+g');
 const bubble=page.getByRole('dialog',{name:'Breakdown tagger'});await bubble.getByLabel('Element name').fill('Hero lamp');await bubble.getByRole('button',{name:'Tag as Props',exact:true}).click();
 await cmd(page,'Open characters & locations database');await page.getByRole('button',{name:'Props & elements',exact:true}).click();
 await page.getByLabel('Status of Hero lamp').selectOption({index:1});
 await page.getByRole('button',{name:'Clear details for Hero lamp',exact:true}).click();
 await page.getByLabel('New element name').fill('Hero lamp');await page.getByRole('button',{name:'Add',exact:true}).click();
 await page.getByLabel('Department for Hero lamp').fill('REPLACEMENT DEPT');await page.getByLabel('Department for Hero lamp').blur();
 await page.waitForTimeout(500);
 await page.keyboard.press('Control+Alt+k');await expect(page.getByText('Loading breakdown…')).toHaveCount(0);
 await page.getByRole('article').getByRole('button',{name:'Hero lamp',exact:true}).first().click();
 await page.waitForTimeout(800);
 await page.screenshot({path:info.outputPath('stale-entity-page.png'),fullPage:true});
 const dept=page.getByRole('textbox',{name:'Department'});
 const shown=await dept.count()?await dept.first().inputValue():'(no field)';
 console.log('STALE PAGE DEPARTMENT',JSON.stringify(shown));
 expect(shown).not.toBe('REPLACEMENT DEPT');
});
