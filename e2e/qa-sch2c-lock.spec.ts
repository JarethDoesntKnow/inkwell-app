import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block' });
const editable = '.pm-script[contenteditable="true"]:not([inert]):visible';
const scripts = (page: Page) => page.locator('.pm-script:visible');
const scheduleTab = (page: Page) => page.getByRole('tab', { name: 'Schedule', exact: true });

const locked = '.pm-script[inert][contenteditable="false"]:visible';

async function screenplay(page: Page) {
  return scripts(page).evaluateAll(editors => editors.map(editor =>
    Array.from(editor.children, line => [line.className, line.textContent])));
}

async function attemptInput(page: Page) {
  const editor = scripts(page).first();
  await editor.evaluate(node => (node as HTMLElement).focus());
  await expect(editor).not.toBeFocused();

  await page.evaluate(() => navigator.clipboard.writeText('Blocked clipboard text'));
  await page.keyboard.type('Blocked text');
  for (const key of ['Tab', 'Enter', 'Backspace', 'Control+v']) await page.keyboard.press(key);

  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.imeSetComposition', { text: '入力中', selectionStart: 3, selectionEnd: 3 });
    await cdp.send('Input.insertText', { text: '確定' });
    const box = (await scripts(page).last().boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + 20;
    const data = { items: [{ mimeType: 'text/plain', data: 'Blocked native drop' }], dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
      await cdp.send('Input.dispatchDragEvent', { type, x, y, data });
    }
  } finally {
    await cdp.detach();
  }
}

function chunk(prefix: string, marker: string) {
  const directory = resolve(process.env.WEB_DIST ?? 'apps/web/dist', 'assets');
  const matches = readdirSync(directory).filter(file => file.startsWith(prefix + '-') &&
    file.endsWith('.js') && readFileSync(resolve(directory, file), 'utf8').includes(marker));
  expect(matches).toHaveLength(1);
  return '**/assets/' + matches[0] + '*';
}

test('SC15 records native editor readiness on cold document, warm split and cold schedule', async ({ page }, info) => {
  const { projectId, docId } = await shotProject(page);
  await page.addInitScript(() => {
    const samples: Record<string, number> = {};
    let action = 'document';
    let started = 0;
    function sample() {
      const editors = [...document.querySelectorAll<HTMLElement>('.pm-script')].filter(el => el.getClientRects().length);
      const locked = editors.some(el => el.inert || !el.isContentEditable);
      const elapsed = performance.now() - started;
      if (editors.some(el => el.textContent?.includes('private action'))) samples[action + ' visible'] ??= elapsed;
      if (editors.length && locked) samples[action + ' locked'] ??= elapsed;
      const count = action === 'document' || action === 'schedule view' ? 1 : 2;
      const loaded = action === 'schedule sidebar' ? !!document.querySelector('[aria-label="Schedule sidebar"]') :
        action === 'schedule view' ? !!document.querySelector('.schedule-view') : true;
      if (loaded && editors.length === count && !locked) samples[action + ' ready'] ??= elapsed;
    }
    document.addEventListener('DOMContentLoaded', () =>
      new MutationObserver(sample).observe(document.body, {
        childList: true, subtree: true, attributes: true, attributeFilter: ['inert', 'contenteditable', 'style'],
      }));
    document.addEventListener('click', event => {
      const target = event.target instanceof Element && event.target.closest('button,[role="tab"]');
      const name = target && target.getAttribute('aria-label');
      if (!target) return;
      const title = target.textContent?.trim();
      const next = name === 'Split right' ? 'split' : name === 'Schedule' || title === 'Schedule' ? 'schedule sidebar' :
        title === 'Open Shooting Schedule' ? 'schedule view' : undefined;
      if (!next) return;
      action = next;
      started = performance.now();
      requestAnimationFrame(sample);
    }, true);
    Object.assign(window, { qaLockSamples: samples });
  });
  // Pass-through interception disables Chromium's HTTP cache on this page.
  await page.route('**/assets/**', route => route.continue());
  await page.goto(`/p/${projectId}/d/${docId}`, { waitUntil: 'commit' });
  await expect(page.locator(editable)).toContainText('private action');
  await page.getByRole('button', { name: 'Split right', exact: true }).click();
  await expect(page.locator(editable)).toHaveCount(2);
  await scheduleTab(page).click();
  await expect(page.getByRole('region', { name: 'Schedule sidebar' })).toBeVisible();
  await expect(page.locator(editable)).toHaveCount(2);
  await page.getByRole('region', { name: 'Schedule sidebar' }).getByRole('button', { name: 'Open Shooting Schedule' }).click();
  await expect(page.getByRole('heading', { name: 'Shooting Schedule', exact: true })).toBeVisible();
  await expect(page.locator(editable)).toHaveCount(1);
  const samples = await page.evaluate(() => (window as unknown as { qaLockSamples: Record<string, number> }).qaLockSamples);
  console.log('Editor readiness (milliseconds)', JSON.stringify(samples));
  for (const step of ['document', 'split', 'schedule sidebar', 'schedule view']) {
    expect(samples[step + ' ready'], step).toBeGreaterThan(0);
  }
  await info.attach('editor-readiness', { body: JSON.stringify(samples), contentType: 'application/json' });
  const lockDuration = (step: string) => Math.max(0, samples[step + ' ready'] -
    Math.max(samples[step + ' locked'] ?? samples[step + ' ready'], samples[step + ' visible']));
  // Local, unthrottled Chromium. A quarter second with the text already on screen interrupts typing.
  for (const step of ['document', 'split', 'schedule sidebar', 'schedule view']) {
    expect.soft(lockDuration(step), step + ' visible lock in milliseconds').toBeLessThan(250);
  }
});

for (const [name, marker] of [['Schedule', 'Schedule sidebar'], ['Shots', 'Open a script to see its shots.'], ['Storyboard', 'Open a script to see its storyboard.']] as const) {
  test(`SC15 ${name} sidebar fault releases both editors and Retry locks and releases them again`, async ({ page, context }, info) => {
    const panel = page.getByRole('tab', { name, exact: true });
    const files = readdirSync(resolve(process.env.WEB_DIST ?? 'apps/web/dist', 'assets'));
    const prefix = files.find(file => /^Panel-.*\.js$/.test(file) &&
      readFileSync(resolve(process.env.WEB_DIST ?? 'apps/web/dist', 'assets', file), 'utf8').includes(marker)) ? 'Panel' : 'Sidebar';
    const pattern = chunk(prefix, marker);
    await shotProject(page);
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.getByRole('button', { name: 'Split right', exact: true }).click();
    await expect(page.locator(editable)).toHaveCount(2);
    const initial = await screenplay(page);
    let releaseFirst!: () => void;
    let releaseRetry!: () => void;
    const first = new Promise<void>(resolve => { releaseFirst = resolve; });
    const retried = new Promise<void>(resolve => { releaseRetry = resolve; });
    let requests = 0;
    await page.route(pattern, async route => {
      if (++requests === 1) {
        await first;
        await route.abort('failed');
      } else {
        await retried;
        await route.continue();
      }
    });
    try {
      await panel.click();
      const loading = page.locator('[data-panel-loading]');
      await expect(loading).toBeVisible();
      await expect(page.locator(locked)).toHaveCount(2);
      await attemptInput(page);
      expect(await screenplay(page)).toEqual(initial);
      await page.screenshot({ path: info.outputPath('loading.png') });
      releaseFirst();
      const retry = page.getByRole('button', { name: 'Retry', exact: true });
      await expect(retry).toBeVisible();
      await expect(page.locator(editable)).toHaveCount(2);
      await page.screenshot({ path: info.outputPath('retry.png') });
      await retry.click();
      await expect(loading).toBeVisible();
      await expect(page.locator(locked)).toHaveCount(2);
      await attemptInput(page);
      expect(await screenplay(page)).toEqual(initial);
      releaseRetry();
      await expect(loading).toHaveCount(0);
      await expect(page.locator(editable)).toHaveCount(2);
      expect(await screenplay(page)).toEqual(initial);
      await scripts(page).last().locator('.el').filter({ hasText: 'private action' }).click();
      await page.keyboard.press('End');
      await page.keyboard.type(' RELEASED');
      for (const editor of await scripts(page).all()) await expect(editor).toContainText(' RELEASED');
    } finally {
      releaseFirst();
      releaseRetry();
    }
  });
}

// builder: a quiet background status chunk never takes focus or blocks screenplay input.
test('SC15 a cold document stays editable while a quiet writing status chunk loads', async ({ page }, info) => {
  const { docId, projectId } = await shotProject(page);
  const manifest = JSON.parse(readFileSync(resolve(process.env.WEB_DIST ?? 'apps/web/dist', '.vite/manifest.json'), 'utf8'));
  const asset = manifest['src/modules/writing/LineTypeStatus.tsx'].file;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let requested = false;
  await page.route('**/' + asset, async route => {
    requested = true;
    await held;
    await route.continue();
  });
  try {
    await page.goto(`/p/${projectId}/d/${docId}`, { waitUntil: 'commit' });
    await expect.poll(() => requested).toBe(true);
    const editor = page.locator(editable);
    await expect(editor).toContainText('private action');
    const action = editor.getByText('The camera follows a private action.', { exact: true });
    await action.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' DURING STATUS LOAD');
    await expect(editor).toContainText('private action. DURING STATUS LOAD');
    await page.screenshot({ path: info.outputPath('cold-document-loading.png') });
  } finally { release(); }
  await expect(page.locator(editable)).toHaveCount(1);
});

// builder: A passive tagger load must leave the editor available even if the chunk is held.
test('SC15 a saved Breakdown preference loads the tagger without locking the cold screenplay', async ({ page }) => {
  const { projectId, docId } = await shotProject(page);
  const { prefs } = await (await page.request.get('/api/me')).json();
  const saved = await page.request.patch('/api/me', {
    data: { prefs: { extensions: { ...prefs.extensions, 'breakdown.mode': { version: 1, value: true } } } },
  });
  await expect(saved).toBeOK();

  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let requested = false;
  await page.route('**/assets/TagBubble-*.js', async route => {
    requested = true;
    await held;
    await route.continue();
  });
  try {
    await page.goto(`/p/${projectId}/d/${docId}`, { waitUntil: 'commit' });
    await expect.poll(() => requested).toBe(true);
    const editor = page.locator(editable);
    await expect(editor).toContainText('private action');
    await editor.getByText('The camera follows a private action.', { exact: true }).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' TAGGER LOADING');
    await expect(editor).toContainText('private action. TAGGER LOADING');
  } finally {
    release();
    await page.request.patch('/api/me', { data: { prefs: { extensions: prefs.extensions ?? {} } } });
  }
});

test('SC15 opening the schedule view releases the other pane on error and after Retry', async ({ page }, info) => {
  await shotProject(page);
  await page.getByRole('button', { name: 'Split right', exact: true }).click();
  await expect(page.locator(editable)).toHaveCount(2);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const pattern = chunk('View', 'No shoot days yet.');
  let fail!: () => void;
  let resume!: () => void;
  const first = new Promise<void>(resolve => { fail = resolve; });
  const second = new Promise<void>(resolve => { resume = resolve; });
  let attempts = 0;
  await page.route(pattern, async route => {
    if (++attempts === 1) {
      await first;
      await route.abort('failed');
    } else {
      await second;
      await route.continue();
    }
  });
  try {
    await page.keyboard.press('Control+p');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await palette.getByRole('combobox').fill('Open Shooting Schedule');
    await expect(palette.getByRole('option').filter({ hasText: 'Open Shooting Schedule' })).toBeVisible();
    const started = Date.now();
    await page.keyboard.press('Enter');
    await expect(page.locator('.active-leaf [data-view-loading]')).toBeVisible();
    await expect(scripts(page)).toHaveAttribute('contenteditable', 'false');
    await expect(scripts(page)).toHaveAttribute('inert');
    const original = await screenplay(page);
    await attemptInput(page);
    expect(await screenplay(page)).toEqual(original);
    await page.screenshot({ path: info.outputPath('schedule-view-loading.png') });
    fail();
    const retry = page.getByRole('button', { name: 'Retry', exact: true });
    await expect(retry).toBeVisible();
    await expect(page.locator(editable)).toBeVisible();
    await page.screenshot({ path: info.outputPath('schedule-view-error.png') });
    await retry.click();
    await expect(page.locator(locked)).toHaveCount(1);
    await attemptInput(page);
    expect(await screenplay(page)).toEqual(original);
    resume();
    await expect(page.getByRole('heading', { name: 'Shooting Schedule', exact: true })).toBeVisible();
    await expect(page.locator(editable)).toBeVisible();
    expect(await screenplay(page)).toEqual(original);
    await info.attach('fault-injected-view-ready-ms', { body: String(Date.now() - started) });
  } finally {
    fail();
    resume();
  }
});
