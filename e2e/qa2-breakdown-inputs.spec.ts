import { test, expect } from '@playwright/test';
import { asAdmin } from './helpers';

async function fixture(page: import('@playwright/test').Page) {
  await asAdmin(page);
  const {project} = await (await page.request.post('/api/projects', {data:{name:`QA2 ${Date.now()}`}})).json();
  const {document} = await (await page.request.post(`/api/projects/${project.id}/import`, {multipart:{file:{name:'QA2.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. ROOM - DAY\n\nA lamp waits.\n')}}})).json();
  return {projectId:project.id, docId:document.id};
}

test('QA2 null JSON share request is rejected without internal server error', async ({page}) => {
  const {projectId} = await fixture(page);
  const response = await page.request.post(`/api/projects/${projectId}/share-links`, {data:'null',headers:{'content-type':'application/json'}});
  expect(response.status()).toBe(400);
});

test('QA2 expired link and deleted project deny anonymous access', async ({page, browser}) => {
  const {projectId,docId} = await fixture(page);
  const create = async (expiresDays?:number) => (await (await page.request.post(`/api/projects/${projectId}/share-links`,{data:{kind:'breakdown',docId,expiresDays}})).json()).link;
  const anon = await browser.newContext();
  try {
    const expired = await create(0.000001);
    await expect.poll(async () => (await anon.request.get(`/api/public/share/${expired.token}`)).status()).toBe(404);
    const active = await create();
    expect((await anon.request.get(`/api/public/share/${active.token}`)).status()).toBe(200);
    expect((await page.request.delete(`/api/projects/${projectId}`)).ok()).toBe(true);
    expect((await anon.request.get(`/api/public/share/${active.token}`)).status()).toBe(404);
  } finally { await anon.close(); }
});

test('QA2 renamed element remains open when name exceeds stored limit', async ({page}, testInfo) => {
  const {projectId,docId} = await fixture(page);
  await page.goto(`/p/${projectId}/d/${docId}`);
  await expect(page.locator('.pm-script:visible')).toBeVisible();
  await page.keyboard.press('Control+Alt+k');
  const sheet = page.getByRole('article',{name:'Breakdown sheet for scene 1'});
  await sheet.getByLabel('Element to add to this scene').fill('Lamp');
  await sheet.getByRole('button',{name:'Add',exact:true}).click();
  for (const theme of ['dark','light']) {
    await page.evaluate(t => document.documentElement.setAttribute('data-theme',t),theme);
    await page.screenshot({path:testInfo.outputPath(`sheet-${theme}.png`),fullPage:true});
  }
  await page.setViewportSize({width:390,height:844});
  await page.screenshot({path:testInfo.outputPath('sheet-mobile.png'),fullPage:true});
  await page.setViewportSize({width:1400,height:900});
  await sheet.getByRole('button',{name:/^Lamp/}).first().click();
  const name = page.locator('.entity-page:visible').getByLabel('Element name');
  await name.fill('A'.repeat(121));
  await name.blur();
  await expect(page.locator('.entity-page:visible')).toBeVisible();
  await expect(name).toHaveValue('A'.repeat(120));
});

test('QA2 omitted scene opens its retained sheet for review', async ({page}) => {
  const {projectId,docId} = await fixture(page);
  await page.goto(`/p/${projectId}/d/${docId}`);
  await expect(page.locator('.pm-script:visible')).toBeVisible();
  await page.keyboard.press('Control+Alt+k');
  const sheet = page.getByRole('article',{name:'Breakdown sheet for scene 1'});
  await sheet.getByLabel('Element to add to this scene').fill('Lamp');
  await sheet.getByRole('button',{name:'Add',exact:true}).click();
  await page.waitForTimeout(1500);
  await page.getByRole('tab',{name:'QA2',exact:true}).first().click();
  await page.locator('.pm-script:visible .el-scene').first().click();
  await page.keyboard.press('Control+p');
  await page.getByRole('dialog').getByRole('combobox').or(page.getByRole('dialog').getByRole('textbox')).first().fill('Omit scene');
  await page.keyboard.press('Enter');
  await expect(page.locator('.pm-script:visible .el-scene.omitted')).toHaveCount(1);
  await page.keyboard.press('Control+Alt+k');
  await page.getByRole('navigation',{name:'Scenes'}).getByRole('button').filter({hasText:'INT. ROOM'}).click();
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText('This scene was omitted');
  await expect(sheet).toContainText('Lamp');
});
