import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block' });

test('SC15: opening, splitting, and retrying a schedule chunk release the screenplay input lock', async ({ page, context }, info) => {
  await shotProject(page);
  const scripts = page.locator('.pm-script:visible');
  const editable = page.locator('.pm-script[contenteditable="true"]:not([inert]):visible');
  await page.addInitScript(() => {
    const readiness = { editor: 0, editable: 0 };
    Object.assign(window, { qaScheduleReadiness: readiness });
    const observer = new MutationObserver(() => {
      const editor = document.querySelector('.pm-script');
      if (!editor) return;
      readiness.editor ||= Math.round(performance.now());
      if (editor.getAttribute('contenteditable') === 'true' && !editor.hasAttribute('inert')) {
        readiness.editable = Math.round(performance.now());
        observer.disconnect();
      }
    });
    observer.observe(document, { attributes: true, childList: true, subtree: true });
  });
  await page.reload({ waitUntil: 'commit' });
  await expect(editable).toHaveCount(1);
  const open = await page.evaluate(() => (window as unknown as {
    qaScheduleReadiness: { editor: number; editable: number };
  }).qaScheduleReadiness);
  expect(open.editable).toBeGreaterThan(0);

  const splitStart = performance.now();
  await page.getByRole('button', { name: 'Split right', exact: true }).click();
  await expect(editable).toHaveCount(2);
  const splitMs = Math.round(performance.now() - splitStart);
  const original = await scripts.allTextContents();

  const assets = resolve(process.env.WEB_DIST ?? 'apps/web/dist', 'assets');
  const [chunk, ...extras] = readdirSync(assets).filter(name => /^Panel-.*\.js$/.test(name) &&
    readFileSync(resolve(assets, name), 'utf8').includes('Schedule sidebar'));
  expect(chunk).toBeTruthy();
  expect(extras).toHaveLength(0);
  await page.route('**/assets/' + chunk, route => route.continue(), { times: 1 });
  const panel = page.getByRole('tab', { name: 'Schedule', exact: true });
  const normalStart = performance.now();
  await panel.click();
  await expect(page.getByRole('region', { name: 'Schedule sidebar' })).toBeVisible();
  await expect(editable).toHaveCount(2);
  const scheduleMs = Math.round(performance.now() - normalStart);

  // Reload on Files so the failed schedule request is triggered by a click.
  await page.getByRole('tab', { name: 'Files', exact: true }).click();
  await page.reload({ waitUntil: 'commit' });
  await expect(editable).toHaveCount(2);
  let fail!: () => void;
  const held = new Promise<void>(release => { fail = release; });
  await page.route('**/assets/' + chunk, async route => {
    await held;
    await route.abort('failed');
  }, { times: 1 });
  try {
    await panel.click();
    await expect(page.locator('[data-panel-loading]')).toBeVisible();
    await expect(editable).toHaveCount(0);
    await expect(page.locator('.pm-script[contenteditable="false"][inert]:visible')).toHaveCount(2);
    await scripts.first().evaluate(editor => editor.focus());
    await expect(scripts.first()).not.toBeFocused();
    await page.keyboard.type('Blocked schedule input');
    await page.keyboard.press('Tab');
    const cdp = await context.newCDPSession(page);
    try {
      await cdp.send('Input.imeSetComposition', { text: '入力', selectionStart: 2, selectionEnd: 2 });
      await cdp.send('Input.insertText', { text: '確定' });
    } finally { await cdp.detach(); }
    await scripts.first().evaluate(editor => {
      const data = new DataTransfer();
      data.setData('text/plain', 'Blocked clipboard text');
      editor.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
      editor.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
    });
    expect(await scripts.allTextContents()).toEqual(original);
  } finally { fail(); }

  const retry = page.getByRole('button', { name: 'Retry', exact: true });
  await expect(retry).toBeVisible();
  await expect(editable).toHaveCount(2);
  await page.screenshot({ path: info.outputPath('split-schedule-retry.png') });
  const retryStart = performance.now();
  await retry.click();
  await expect(page.getByRole('region', { name: 'Schedule sidebar' })).toBeVisible();
  await expect(editable).toHaveCount(2);
  const retryMs = Math.round(performance.now() - retryStart);
  expect(await scripts.allTextContents()).toEqual(original);
  console.log('qa-sch2a editor readiness (ms)', { open, splitMs, scheduleMs, retryMs });
});
