import { expect, test, type Page } from '@playwright/test';
import { createShot, shotProject } from './fixtures/shots';
import { newUserContext } from './helpers';

test.use({ serviceWorkers: 'block', actionTimeout: 10_000 });

async function command(page: Page, name: string) {
  await page.getByRole('button', { name: 'Command palette (Ctrl/Cmd+P)', exact: true }).click();
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByRole('combobox').fill(name);
  await palette.getByRole('option').filter({ hasText: name }).first().click();
  await expect(palette).toHaveCount(0);
}

const board = (page: Page) => page.locator('.schedule-view:visible');
const button = (page: Page, name: string) => board(page).getByRole('button', { name, exact: true });

async function openSchedule(page: Page) {
  await command(page, 'Open Shooting Schedule');
  await expect(board(page)).toBeVisible();
}

async function createSchedule(page: Page) {
  await openSchedule(page);
  await button(page, 'New schedule').click();
  const form = page.getByRole('dialog', { name: 'New schedule' });
  await form.getByLabel('Schedule name').fill('QA shoot');
  await form.getByRole('checkbox', { name: 'Coverage', exact: true }).last().check();
  await form.getByRole('button', { name: 'Create schedule' }).click();
  await button(page, 'Add shoot day').click();
  const day = page.getByRole('dialog', { name: 'Add shoot day' });
  await day.getByLabel('Day label').fill('Stage');
  await day.getByLabel('Unit', { exact: true }).fill('Main');
  await day.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(board(page).getByRole('heading', { name: 'Stage', exact: true })).toBeVisible();
  return board(page).getByLabel('Schedule', { exact: true }).inputValue();
}

test('SC17 stale day, estimate and script forms preserve disjoint peer changes', async ({ page, browser }, info) => {
  const { projectId, docId } = await shotProject(page);
  const project = '/api/projects/' + projectId;
  for (const name of ['B unit', 'C unit']) {
    expect(await page.request.post(project + '/import', { multipart: {
      file: { name: name + '.fountain', mimeType: 'text/plain', buffer: Buffer.from('INT. ' + name.toUpperCase() + ' - DAY') },
    } })).toBeOK();
  }
  await page.reload();
  const scheduleId = await createSchedule(page);
  await board(page).locator('.schedule-list > li').filter({ hasText: 'TEST ROOM' })
    .getByRole('button', { name: /Schedule scene/ }).click();
  const scene = page.getByRole('dialog', { name: 'Schedule scene' });
  await scene.getByLabel('Destination').selectOption({ label: 'Stage · Main' });
  await scene.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(scene).toHaveCount(0);
  const preview = project + '/schedule/' + scheduleId + '/preview';
  const email = 'qa-sch3b-' + crypto.randomUUID() + '@example.com';
  const { ctx, page: peer } = await newUserContext(browser, 'Schedule editor', email);
  try {
    expect(await page.request.post(project + '/members', { data: { email, role: 'editor' } })).toBeOK();
    await peer.goto('/p/' + projectId + '/d/' + docId);
    await openSchedule(peer);
    const edit = async (p: Page) => {
      await button(p, 'Edit day').click();
      return p.getByRole('dialog', { name: 'Edit shoot day' });
    };
    const stale = await edit(peer);
    const current = await edit(page);
    await expect(stale.getByLabel('Unit', { exact: true })).toHaveValue('Main');
    await current.getByLabel('Unit', { exact: true }).fill('Second');
    await current.getByRole('button', { name: 'Save', exact: true }).click();
    const state = async () => {
      const response = await page.request.get(preview);
      return response.ok() ? (await response.json()).days[0] : null;
    };
    await expect.poll(state).toMatchObject({ label: 'Stage', unit: 'Second' });
    await stale.getByLabel('Day label').fill('Revised stage');
    await stale.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(state).toMatchObject({ label: 'Revised stage', unit: 'Second' });
    await expect(board(page).getByRole('heading', { name: 'Revised stage' })).toBeVisible();
    await page.screenshot({ path: info.outputPath('concurrent-day.png') });
    const estimates = async (p: Page) => {
      await board(p).locator('.schedule-day .schedule-select').filter({ hasText: 'TEST ROOM' }).click();
      await button(p, 'Edit estimates').click();
      return p.getByRole('dialog', { name: 'Strip estimates' });
    };
    const staleEstimates = await estimates(peer);
    const currentEstimates = await estimates(page);
    await currentEstimates.getByLabel('Allocated page eighths').fill('7');
    await currentEstimates.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(async () => (await state())?.strips[0]).toMatchObject({ eighths: 7 });
    await staleEstimates.getByLabel('Estimated minutes').fill('45');
    await staleEstimates.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(async () => (await state())?.strips[0]).toMatchObject({ eighths: 7, minutes: 45 });

    const choose = async (p: Page) => {
      await button(p, 'Choose scripts').click();
      return p.getByRole('dialog', { name: 'Choose scripts' });
    };
    const staleScripts = await choose(peer);
    const currentScripts = await choose(page);
    await currentScripts.getByRole('checkbox', { name: 'B unit', exact: true }).check();
    await currentScripts.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(board(peer)).toContainText('INT. B UNIT');
    await staleScripts.getByRole('checkbox', { name: 'C unit', exact: true }).check();
    await staleScripts.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(board(page)).toContainText('INT. C UNIT');
    const result = await choose(page);
    await expect(result.getByRole('checkbox', { name: 'B unit', exact: true })).toBeChecked();
    await expect(result.getByRole('checkbox', { name: 'C unit', exact: true })).toBeChecked();
    await page.keyboard.press('Escape');

    expect(await page.request.post(project + '/members', { data: { email, role: 'commenter' } })).toBeOK();
    await expect(button(peer, 'Add shoot day')).toHaveCount(0);
    await expect(button(peer, 'Manage share links')).toHaveCount(0);
    expect(await peer.request.get(preview)).toBeOK();
    expect((await peer.request.post(project + '/share-links', {
      data: { kind: 'schedule', resourceId: scheduleId },
    })).status()).toBe(403);
  } finally { await ctx.close(); }
});

test('an open project database follows a restored background script', async ({ page, browser }, info) => {
  const { projectId, docId } = await shotProject(page);
  const project = '/api/projects/' + projectId;
  const url = '/p/' + projectId + '/d/' + docId;
  await command(page, 'Open characters & locations database');
  await page.getByLabel('Automatically add characters and locations from scripts').uncheck();
  const script = await page.request.post(project + '/import', { multipart: {
    file: { name: 'Background.fountain', mimeType: 'text/plain', buffer: Buffer.from('INT. BACKGROUND STAGE - DAY\n\nThe crew waits.') },
  } });
  expect(script).toBeOK();
  const { document } = await script.json();
  const scriptApi = '/api/docs/' + document.id;
  const email = 'qa-sch3b-' + crypto.randomUUID() + '@example.com';
  const { ctx, page: peer } = await newUserContext(browser, 'Schedule viewer', email);
  try {
    expect(await page.request.post(project + '/members', { data: { email, role: 'viewer' } })).toBeOK();
    await peer.goto(url);
    await command(peer, 'Open characters & locations database');
    await peer.getByRole('button', { name: /^Locations \(/ }).click();
    const connection = () => peer.evaluate(id => {
      const { __inkConns } = window as unknown as {
        __inkConns: Map<string, { refs: number; provider: { isSynced: boolean }; script: unknown }>;
      };
      const conn = __inkConns.get('doc:' + id);
      return conn && { refs: conn.refs, synced: conn.provider.isSynced, script: JSON.stringify(conn.script) };
    }, document.id);
    const originalLocation = peer.getByRole('button', { name: 'BACKGROUND STAGE', exact: true });
    const oldLocation = peer.getByRole('button', { name: 'LIVE STAGE', exact: true });
    const replacement = peer.getByRole('button', { name: 'REPLACEMENT STAGE', exact: true });
    await expect(originalLocation).toBeVisible();
    await expect.poll(connection).toMatchObject({ refs: 1, synced: true });
    await peer.getByRole('button', { name: 'Props & elements', exact: true }).click();
    await expect.poll(connection).toMatchObject({ refs: 1, synced: true });
    const database = peer.getByRole('tablist', { name: 'Open documents' }).getByRole('tab', { name: /Characters & locations/ });
    await database.press('Delete');
    await expect(database).toHaveCount(0);
    await expect.poll(connection).toMatchObject({ refs: 1, synced: true });
    await command(peer, 'Open characters & locations database');
    await peer.getByRole('button', { name: /^Locations \(/ }).click();
    await page.goto('/p/' + projectId + '/d/' + document.id);
    const renameLocation = async (from: string, to: string) => {
      const heading = page.locator('.pm-script[contenteditable="true"]:not([inert]) .el').filter({ hasText: from });
      await heading.click();
      await page.keyboard.press('End');
      await page.keyboard.press('Shift+Home');
      await page.keyboard.insertText('INT. ' + to + ' - DAY');
    };
    await renameLocation('BACKGROUND STAGE', 'LIVE STAGE');
    await expect(oldLocation).toBeVisible();
    await expect(originalLocation).toHaveCount(0);
    await ctx.setOffline(true);
    await renameLocation('LIVE STAGE', 'RECONNECTED STAGE');
    await expect(page.getByText('Saved & synced', { exact: true })).toBeVisible();
    await ctx.setOffline(false);
    const reconnected = peer.getByRole('button', { name: 'RECONNECTED STAGE', exact: true });
    await expect(reconnected).toBeVisible({ timeout: 15_000 });
    const response = await page.request.post(scriptApi + '/import?mode=restore', { multipart: {
      file: { name: 'Replacement.fountain', mimeType: 'text/plain', buffer: Buffer.from('INT. REPLACEMENT STAGE - DAY\n\nThe crew moves.') },
    } });
    expect(response.ok(), await response.text()).toBe(true);
    await expect.poll(connection).toMatchObject({ refs: 1, synced: true, script: expect.stringContaining('REPLACEMENT STAGE') });
    await peer.screenshot({ path: info.outputPath('database-after-restore.png') });
    await expect.soft(replacement).toBeVisible();
    await expect.soft(reconnected).toHaveCount(0);
    const { members } = await (await page.request.get(project + '/members')).json();
    const viewer = members.find((member: { email: string }) => member.email === email);
    expect(await page.request.delete(project + '/members/' + viewer.id)).toBeOK();
    await expect(peer.getByRole('button', { name: /^Locations \(/ })).toHaveCount(0);
    await expect.poll(async () => (await connection())?.refs ?? 0).toBe(0);
    expect((await peer.request.get(scriptApi + '/export/json')).status()).toBe(403);
  } finally { await ctx.close(); }
});

const shares = [
  { kind: 'breakdown', command: 'Open production breakdown', share: 'Share', fields: ['script title', 'breakdown categories', 'active scene headings and numbers', 'scene notes', 'item notes'], keys: ['categories', 'scenes', 'title'] },
  { kind: 'shot-list', command: 'Open shot list', share: 'Manage share links', fields: ['shot titles', 'time estimates', 'shot notes', 'attached reference images'], keys: ['minutes', 'shots', 'title', 'unknown'] },
  { kind: 'storyboard', command: 'Open storyboard', share: 'Manage share links', fields: ['board title', 'shot and frame counts', 'frame captions', 'frame images'], keys: ['blankFrameCount', 'emptyShotCount', 'frameCount', 'groups', 'imageFrameCount', 'needsReviewShotCount', 'shotCount', 'title'] },
  { kind: 'schedule', command: null, share: 'Manage share links', fields: ['schedule name', 'time estimates', 'general calls', 'cast character names', 'schedule warnings'], keys: ['days', 'live', 'name'] },
] as const;

for (const entry of shares) {
  test('SC9 ' + entry.kind + ' disclosure and guest DTO', async ({ page, browser }, info) => {
    await shotProject(page);
    if (entry.kind === 'schedule') await createSchedule(page);
    if (entry.kind === 'breakdown') {
      await command(page, entry.command);
      await page.getByLabel('Notes for this scene').fill('Shared breakdown note');
    }
    if (entry.kind === 'shot-list' || entry.kind === 'storyboard') {
      await createShot(page, 'Shared camera angle');
      await page.getByLabel('Notes', { exact: true }).fill('Shot note sentinel');
      if (entry.kind === 'storyboard') {
        await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
        await page.getByRole('button', { name: 'Add blank frame', exact: true }).click();
        await page.getByRole('region', { name: 'Frame inspector' }).getByLabel('Caption', { exact: true }).fill('Shared frame caption');
      }
    }
    const share = entry.kind === 'breakdown' ? page.locator('.panel.breakdown') : page;
    await share.getByRole('button', { name: entry.share, exact: true }).click();
    const disclosure = page.getByText(/^The live link shows/);
    await expect(disclosure).toContainText('project name');
    if (entry.kind !== 'schedule') await expect(disclosure).toContainText('document name');
    for (const field of entry.fields) await expect(disclosure).toContainText(field);
    await page.screenshot({ path: info.outputPath('share-disclosure.png') });
    await page.getByRole('button', { name: 'Create view-only link' }).click();
    const link = page.getByRole('link', { name: 'Open link', exact: true });
    await expect(link).toBeVisible();
    const href = (await link.getAttribute('href'))!;
    const guest = await browser.newContext();
    try {
      const response = await guest.request.get('/api/public' + href);
      expect(response).toBeOK();
      expect(response.headers()['cache-control']).toBe('no-store');
      const payload = await response.json();
      expect(payload.kind).toBe(entry.kind);
      expect(payload.project).toEqual({ name: 'Coverage' });
      if (entry.kind !== 'schedule') expect(payload.document).toEqual({ name: 'Coverage' });
      expect(Object.keys(payload.data).sort()).toEqual(entry.keys);
      expect(JSON.stringify(payload)).not.toContain('private action');
      if (entry.kind === 'breakdown') expect(payload.data.scenes[0]).toMatchObject({ notes: 'Shared breakdown note' });
      if (entry.kind === 'shot-list') expect(payload.data.shots[0]).toMatchObject({ title: 'Shared camera angle', notes: 'Shot note sentinel' });
      if (entry.kind === 'storyboard') {
        expect(payload.data.groups[0]).toMatchObject({
          shotTitle: 'Shared camera angle',
          frames: [expect.objectContaining({ caption: 'Shared frame caption' })],
        });
        expect(JSON.stringify(payload)).not.toContain('Shot note sentinel');
      }
    } finally { await guest.close(); }
  });
}

test('SC11 built export routes reject extra and repeated options', async ({ page }) => {
  const { projectId, docId } = await shotProject(page);
  const id = await createSchedule(page);
  const schedule = '/api/projects/' + projectId + '/schedule/' + id + '/';
  const script = '/api/docs/' + docId + '/';
  await expect.poll(async () => (await page.request.get(schedule + 'preview')).status()).toBe(200);
  for (const [route, valid, invalid] of [
    [schedule + 'preview', 'notes=false', 'note=false'],
    [schedule + 'csv', 'notes=true', 'notes=true&n%6ftes=false'],
    [schedule + 'summary.csv', 'notes=false', 'notes=FALSE'],
    [schedule + 'pdf', 'inactive=true', 'inactive=true&inactive=true'],
    [script + 'shot-list/csv', 'recovery=false', 'paper=letter'],
    [script + 'shot-list/pdf', 'paper=letter', 'paper=letter&paper=a4'],
    [script + 'storyboard/pdf', 'layout=4&placeholders=false', 'layout=04'],
  ]) {
    expect((await page.request.get(route + '?' + valid)).status(), valid).toBe(200);
    expect.soft((await page.request.get(route + '?' + invalid)).status(), invalid).toBe(400);
  }
});

test('SC15 records visible editor lock times on normal opens', async ({ page }) => {
  await page.addInitScript(() => {
    const timing = { durations: [] as number[], start: null as number | null };
    Object.defineProperty(window, '__qaScheduleLockTiming', { value: timing });
    new MutationObserver(() => {
      const visible = Array.from(document.querySelectorAll('.pm-script')).filter(editor => editor.getClientRects().length > 0);
      const locked = visible.some(editor => editor.hasAttribute('inert') || editor.getAttribute('contenteditable') !== 'true');
      if (locked && timing.start === null) timing.start = performance.now();
      if (!locked && timing.start !== null) {
        timing.durations.push(Math.round(performance.now() - timing.start));
        timing.start = null;
      }
    }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['inert', 'contenteditable', 'class'] });
  });
  await shotProject(page);
  const ready = page.locator('.pm-script[contenteditable="true"]:not([inert]):visible');
  const durations = () => page.evaluate(() => (window as unknown as {
    __qaScheduleLockTiming: { durations: number[] };
  }).__qaScheduleLockTiming.durations);
  await expect(ready).toHaveCount(1);
  const initial = await durations();
  await page.getByRole('button', { name: 'Split right', exact: true }).click();
  await expect(ready).toHaveCount(2);
  const split = await durations();
  await openSchedule(page);
  await expect(ready).toHaveCount(1);
  const schedule = await durations();
  console.log('Visible lock time in ms', {
    document: initial.length ? initial : [0],
    split: split.length > initial.length ? split.slice(initial.length) : [0],
    schedule: schedule.length > split.length ? schedule.slice(split.length) : [0],
  });
});
