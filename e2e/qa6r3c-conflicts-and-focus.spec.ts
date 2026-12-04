import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { HocuspocusProvider } from '@hocuspocus/provider';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { addSheetRow, createCallSheet, editCallSheet } from '@inkwell/shared/modules/call-sheets';
import { addContactRecord, editContacts } from '@inkwell/shared/modules/contacts';
import { createSchedule, createShootDay, editSchedule, projectSchedule, addScheduleScene } from '@inkwell/shared/modules/shooting-schedule';
import { createShot, shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block' });

const shotDir = resolve(process.env.E2E_OUT || 'test-results/artifacts', 'qa6r3c-screenshots');
const btn = (scope: Page | Locator, name: string | RegExp) => scope.getByRole('button', { name, exact: typeof name === 'string' });
const dlg = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });

async function saveShot(page: Page, name: string) {
  mkdirSync(shotDir, { recursive: true });
  await page.screenshot({ path: resolve(shotDir, name + '.png'), animations: 'disabled' });
}

async function command(page: Page, name: string) {
  await page.keyboard.press('Control+p');
  const palette = dlg(page, 'Command palette');
  await expect(palette.getByRole('combobox')).toBeFocused();
  await page.keyboard.type(name);
  await expect(palette.getByRole('option').filter({ hasText: name }).first()).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(palette).toHaveCount(0);
}

async function setTheme(page: Page, theme: 'light' | 'dark') {
  if (await page.locator('html').getAttribute('data-theme') !== theme) await command(page, 'Toggle light/dark theme');
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

async function scan(page: Page, name: string, scope: string) {
  const { violations } = await new AxeBuilder({ page }).include(scope)
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(violations.map(({ id, impact, nodes }) => ({ id, impact, targets: nodes.map(n => n.target) })), name).toEqual([]);
}

async function connect(page: Page, projectId: string) {
  const cookie = (await page.context().cookies()).find(row => row.name === 'inkwell_session')!;
  const doc = new Y.Doc();
  const provider = new HocuspocusProvider({
    name: 'project:' + projectId,
    url: 'ws://localhost:' + process.env.E2E_PORT + '/collab',
    token: cookie.value + ':0',
    document: doc,
    WebSocketPolyfill: WebSocket,
  });
  await expect.poll(() => provider.isSynced).toBe(true);
  return {
    doc,
    async flush() { await expect.poll(() => provider.hasUnsyncedChanges).toBe(false); },
    close() { provider.destroy(); doc.destroy(); },
  };
}

async function activeElementInfo(page: Page) {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el) return { tag: 'NONE', text: '', inDialog: false, inBodyOnly: true, role: '' };
    return {
      tag: el.tagName,
      text: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 80),
      role: el.getAttribute('role') || '',
      inDialog: !!el.closest('[role="dialog"]'),
      inBodyOnly: el === document.body || el === document.documentElement,
    };
  });
}

/** Measure true CSS-composited contrast ratio of an element's text against its effective background (accounting for element opacity over backdrop). */
async function measureBlendedContrast(locator: Locator) {
  return locator.evaluate((el) => {
    function parseRgba(color: string): [number, number, number, number] {
      const m = color.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/);
      if (!m) return [0, 0, 0, 0];
      return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
    }
    function blend(fg: [number, number, number], bg: [number, number, number], alpha: number): [number, number, number] {
      return [
        fg[0] * alpha + bg[0] * (1 - alpha),
        fg[1] * alpha + bg[1] * (1 - alpha),
        fg[2] * alpha + bg[2] * (1 - alpha),
      ];
    }
    function luminance([r, g, b]: [number, number, number]) {
      const lin = [r, g, b].map(v => {
        const c = v / 255;
        return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
    }
    let backdrop: [number, number, number] = [255, 255, 255];
    const chain: Element[] = [];
    for (let cur: Element | null = el.parentElement; cur; cur = cur.parentElement) chain.unshift(cur);
    for (const anc of chain) {
      const [r, g, b, a] = parseRgba(getComputedStyle(anc).backgroundColor);
      if (a > 0) backdrop = blend([r, g, b], backdrop, a);
    }
    const cs = getComputedStyle(el);
    const opacity = Number(cs.opacity);
    const [br, bg, bb, ba] = parseRgba(cs.backgroundColor);
    const [tr, tg, tb, ta] = parseRgba(cs.color);
    const bgInEl = blend([br, bg, bb], backdrop, ba);
    const textInEl = blend([tr, tg, tb], bgInEl, ta);
    const effectiveBg = blend([br, bg, bb], backdrop, ba * opacity);
    const effectiveFg = blend(textInEl, backdrop, Math.min(1, ta + ba * (1 - ta)) * opacity);
    const l1 = luminance(effectiveFg);
    const l2 = luminance(effectiveBg);
    const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    return {
      ratio: Number(ratio.toFixed(2)),
      opacity,
      cursor: cs.cursor,
      fg: effectiveFg.map(Math.round),
      bg: effectiveBg.map(Math.round),
      backdrop: backdrop.map(Math.round),
    };
  });
}

test('CT3 CT11: ConflictResolution readable labels, record names, keyboard Keep/Use focus and announcements across Contacts, Call Sheets and Schedule', async ({ page }) => {
  const { projectId, docId } = await shotProject(page, 'INT. STAGE - DAY\n\nprivate action\n\nMAYA\nLine.\n');
  const peerA = await connect(page, projectId);
  const peerB = await connect(page, projectId);
  try {
    const wA = { writer: 'writer-alpha', clock: 0 };

    const personId = addContactRecord(peerA.doc, wA, 'ctPeople', { displayName: 'Jordan Vance', workPhone: '+1-555-0100' });
    const hiddenId = addContactRecord(peerA.doc, wA, 'ctPeople', { displayName: 'Ghost Member', workPhone: '+1-555-9999' });
    const deptId = addContactRecord(peerA.doc, wA, 'ctDepartments', { name: 'Camera' });
    const crewId = addContactRecord(peerA.doc, wA, 'ctCrew', { personId, departmentId: deptId, job: 'DP' });
    const schedId = createSchedule(peerA.doc, wA, 'Main Board', [docId]);
    const dayId = createShootDay(peerA.doc, wA, schedId, 'Day 1', 'America/Toronto', undefined, { date: '2026-12-10' });
    const board = projectSchedule(peerA.doc).boards[0];
    const stripId = addScheduleScene(peerA.doc, wA, board, { ref: { docId, sceneId: 'scene-1' }, snapshot: { number: '1', heading: 'INT. STAGE - DAY', hash: 'h0' } } as never, dayId, null);
    await peerA.flush();
    await expect.poll(() => projectSchedule(peerB.doc).days.length).toBe(1);

    const day = projectSchedule(peerA.doc).days[0];
    const sheetId = createCallSheet(peerA.doc, wA, day);
    addSheetRow(peerA.doc, wA, sheetId, 'csRecipients', { displayName: 'Jordan Vance', job: 'DP' });
    await peerA.flush();
    await expect.poll(() => peerB.doc.getMap('csRecipients').size).toBeGreaterThan(0);

    const forkA = new Y.Doc();
    const forkB = new Y.Doc();
    Y.applyUpdate(forkA, Y.encodeStateAsUpdate(peerA.doc));
    Y.applyUpdate(forkB, Y.encodeStateAsUpdate(peerA.doc));

    const fA = { writer: 'conflict-a', clock: 20 };
    const fB = { writer: 'conflict-b', clock: 20 };

    // Contacts conflicts
    editContacts(forkA, fA, [['ctPeople', personId, 'displayName', 'Jordan A'], ['ctPeople', personId, 'workPhone', '+1-555-1111']]);
    editContacts(forkB, fB, [['ctPeople', personId, 'displayName', 'Jordan B'], ['ctPeople', personId, 'workPhone', '+1-555-2222']]);
    editContacts(forkA, fA, [['ctDepartments', deptId, 'name', 'Camera Dept A']]);
    editContacts(forkB, fB, [['ctDepartments', deptId, 'name', 'Camera Dept B']]);
    editContacts(forkA, fA, [['ctCrew', crewId, 'job', 'Director of Photography']]);
    editContacts(forkB, fB, [['ctCrew', crewId, 'job', 'Lead Cinematographer']]);
    editContacts(forkA, fA, [['ctPeople', hiddenId, 'exists', false], ['ctPeople', hiddenId, 'displayName', 'Ghost Alpha']]);
    editContacts(forkB, fB, [['ctPeople', hiddenId, 'exists', false], ['ctPeople', hiddenId, 'displayName', 'Ghost Beta']]);

    // Call Sheets causal conflict (generalCall is in acceptedFields -> tracks supersedes)
    editCallSheet(forkA, fA, [['csSheets', sheetId, 'generalCall', { minute: 420, dayOffset: 0, fold: null }]]);
    editCallSheet(forkB, fB, [['csSheets', sheetId, 'generalCall', { minute: 480, dayOffset: 0, fold: null }]]);

    // Shooting Schedule causal conflict (scStrips.review tracks supersedes)
    editSchedule(forkA, fA, [['scStrips', stripId, 'review', { number: '1A', heading: 'INT. STAGE - DAY', hash: 'ha' }]]);
    editSchedule(forkB, fB, [['scStrips', stripId, 'review', { number: '1B', heading: 'INT. STAGE - NIGHT', hash: 'hb' }]]);

    Y.applyUpdate(peerA.doc, Y.encodeStateAsUpdate(forkA));
    Y.applyUpdate(peerA.doc, Y.encodeStateAsUpdate(forkB));
    forkA.destroy();
    forkB.destroy();
    await peerA.flush();

    // --- PART A: Contacts conflicts ---
    await command(page, 'Open Contacts');
    const contacts = page.locator('.active-leaf .contacts-shell');

    const hiddenSummary = contacts.locator('summary', { hasText: 'Conflicting fields on unavailable records' });
    await expect(hiddenSummary).toBeVisible();
    await hiddenSummary.click();
    await expect(contacts).toContainText(/Person · Ghost (Alpha|Beta)/);
    await expect(contacts).toContainText('Conflicting display name');
    await expect(contacts).not.toContainText('Conflicting displayName');

    await contacts.locator('.contacts-list').getByRole('button', { name: /Jordan (A|B)/ }).click();
    await expect(contacts).toContainText('Conflicting display name');
    await expect(contacts).toContainText('Conflicting work phone');
    await expect(contacts).not.toContainText('Conflicting workPhone');

    await setTheme(page, 'dark');
    await saveShot(page, 'conflicts-contacts-dark');
    await scan(page, 'contacts-conflicts-dark', '.active-leaf .contacts-shell');
    await setTheme(page, 'light');
    await saveShot(page, 'conflicts-contacts-light');
    await scan(page, 'contacts-conflicts-light', '.active-leaf .contacts-shell');

    const usePhoneBtn = contacts.getByRole('button', { name: /^Use work phone: \+1-555-/ });
    await usePhoneBtn.focus();
    await expect(usePhoneBtn).toBeFocused();
    await page.keyboard.press('Space');
    await expect(usePhoneBtn).toHaveCount(0);
    const statusText1 = await contacts.locator('header [role="status"]').last().textContent();
    expect(statusText1?.trim().length).toBeGreaterThan(0);

    const focusAfterContactResolve = await activeElementInfo(page);
    expect.soft(focusAfterContactResolve.inBodyOnly, `Contacts Keep/Use conflict resolution dropped focus to ${focusAfterContactResolve.tag}`).toBe(false);

    const keepNameBtn = contacts.getByRole('button', { name: /^Keep current display name: Jordan/ });
    await keepNameBtn.focus();
    await page.keyboard.press('Enter');
    await expect(keepNameBtn).toHaveCount(0);

    await contacts.locator('.contacts-departments summary').click();
    await expect(contacts).toContainText('Conflicting name');
    const keepDeptBtn = contacts.getByRole('button', { name: /^Keep current name: Camera Dept/ });
    await expect(keepDeptBtn).toBeVisible();
    await keepDeptBtn.focus();
    await page.keyboard.press('Enter');
    await expect(keepDeptBtn).toHaveCount(0);

    // --- PART B: Call Sheets conflicts (generalCall) ---
    await command(page, 'Open Call Sheets');
    await page.locator('.active-leaf .cs-shell').getByRole('button', { name: 'Day 1', exact: true }).click();
    const draft = page.getByRole('region', { name: /^Call sheet draft/ });
    await expect(draft).toContainText('Conflicting general call');
    await expect(draft).not.toContainText('Conflicting generalCall');
    await saveShot(page, 'conflicts-callsheets-light');
    await scan(page, 'callsheets-conflicts-light', '.active-leaf .cs-shell');

    const keepGeneralCall = draft.getByRole('button', { name: /^Keep current general call:/ });
    await expect(keepGeneralCall).toBeVisible();
    await keepGeneralCall.focus();
    await page.keyboard.press('Enter');
    await expect(keepGeneralCall).toHaveCount(0);

    const csStatuses = await draft.locator('[role="status"]').allTextContents();
    const csAnnounced = csStatuses.some(t => /updated|resolved|kept|applied|saved/i.test(t));
    expect.soft(csAnnounced, `Call Sheets Keep/Use conflict resolution produced no role="status" announcement (statuses: ${JSON.stringify(csStatuses)})`).toBe(true);

    const focusAfterCsResolve = await activeElementInfo(page);
    expect.soft(focusAfterCsResolve.inBodyOnly, `Call Sheets Keep/Use conflict resolution dropped focus to ${focusAfterCsResolve.tag}`).toBe(false);

    // --- PART C: Shooting Schedule conflicts (scStrips.review) ---
    await command(page, 'Open Shooting Schedule');
    const sched = page.locator('.active-leaf .schedule-view');
    await sched.getByRole('button', { name: /INT\. STAGE - NIGHT/ }).first().click();
    await expect(sched).toContainText('Conflicting scene review');
    await saveShot(page, 'conflicts-schedule-light');
    await scan(page, 'schedule-conflicts-light', '.active-leaf .schedule-view');

    await expect(sched).not.toContainText('Conflicting review');
    // review is intentionally guarded (no direct Keep/Use button in Shooting Schedule); verify conflict display renders cleanly
  } finally {
    peerA.close();
    peerB.close();
  }
});

test('CT5 CT11 CT16: dialog focus through Retry, Merge stale review, remote archive, Archive release with background tab and split pane, and Contacts restored', async ({ page }) => {
  const { projectId } = await shotProject(page, 'INT. LAB - DAY\n\nprivate action\n');
  const peer = await connect(page, projectId);
  try {
    const w = { writer: 'r3-focus', clock: 0 };
    const p1 = addContactRecord(peer.doc, w, 'ctPeople', { displayName: 'Sam Lee A', workPhone: '+1-555-3000', workEmail: 'sam1@example.test' });
    const p2 = addContactRecord(peer.doc, w, 'ctPeople', { displayName: 'Sam Lee B', workPhone: '+1-555-3000', workEmail: 'sam2@example.test' });
    const schedId = createSchedule(peer.doc, w, 'Main', []);
    createShootDay(peer.doc, w, schedId, 'Shoot Day 1', 'America/Toronto', undefined, { date: '2026-12-12' });
    const day = projectSchedule(peer.doc).days[0];
    const sheetId = createCallSheet(peer.doc, w, day);
    addSheetRow(peer.doc, w, sheetId, 'csRecipients', { displayName: 'Sam Lee A', job: 'Grip' });
    await peer.flush();

    // 1. Contacts Permission dialog: Retry keeps focus while busy and moves to Confirm permission on success
    await command(page, 'Open Contacts');
    const contacts = page.locator('.active-leaf .contacts-shell');
    await contacts.locator('.contacts-list').getByRole('button', { name: 'Sam Lee A', exact: true }).click();

    let permCalls = 0;
    let releaseSecondAttempt!: () => void;
    const secondAttemptPending = new Promise<void>(r => { releaseSecondAttempt = r; });
    await page.route(`**/api/projects/${projectId}/callsheets/releases`, async route => {
      permCalls++;
      if (permCalls === 1) {
        await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Unavailable' }) });
        return;
      }
      await secondAttemptPending;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, releases: [] }) });
    });

    await contacts.getByLabel('Allow phone on approved public contact cards').click();
    const permDlg = dlg(page, 'Change public contact permission');
    const retryBtn = btn(permDlg, 'Retry release count');
    const confirmBtn = btn(permDlg, 'Confirm permission');
    await expect(retryBtn).toBeVisible();
    await expect(confirmBtn).toHaveAttribute('aria-disabled', 'true');
    await confirmBtn.focus();
    await page.keyboard.press('Enter');
    await expect(permDlg).toBeVisible();

    await retryBtn.focus();
    await page.keyboard.press('Enter');
    await expect(retryBtn).toBeFocused();
    await expect(retryBtn).toHaveAttribute('aria-disabled', 'true');
    await expect(retryBtn).toHaveAttribute('aria-busy', 'true');
    releaseSecondAttempt();
    await expect(retryBtn).toHaveCount(0);
    await expect(confirmBtn).toBeFocused();
    await expect(confirmBtn).toHaveAttribute('aria-disabled', 'false');
    await page.unroute(`**/api/projects/${projectId}/callsheets/releases`);
    await page.keyboard.press('Escape');
    await expect(permDlg).toHaveCount(0);

    // 2. Contacts Merge dialog: stale remote edit -> keyboard activate "Review updated merge" -> check focus stays in dialog!
    await btn(contacts, 'Merge duplicate').click();
    const mergeDlg = dlg(page, 'Merge duplicate contacts');
    const mergeBtn = btn(mergeDlg, 'Merge people');
    await expect(mergeBtn).toHaveAttribute('aria-disabled', 'false');

    editContacts(peer.doc, w, [['ctPeople', p2, 'workPhone', '+1-555-4444']]);
    await peer.flush();
    const reviewUpdatedBtn = btn(mergeDlg, 'Review updated merge');
    await expect(reviewUpdatedBtn).toBeVisible();
    await expect(mergeBtn).toHaveAttribute('aria-disabled', 'true');

    await reviewUpdatedBtn.focus();
    await expect(reviewUpdatedBtn).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(reviewUpdatedBtn).toHaveCount(0);
    const focusAfterReviewMerge = await activeElementInfo(page);
    expect.soft(focusAfterReviewMerge.inDialog, `Merge "Review updated merge" dropped focus outside dialog to ${focusAfterReviewMerge.tag} (${focusAfterReviewMerge.text})`).toBe(true);

    // Peer archives p2 (duplicate target) while Merge is open and Merge people is focused
    await mergeBtn.focus();
    await expect(mergeBtn).toBeFocused();
    editContacts(peer.doc, w, [['ctPeople', p2, 'archived', true]]);
    await peer.flush();
    await expect(mergeDlg.getByRole('alert')).toContainText('archived while you reviewed');
    await expect(mergeBtn).toHaveAttribute('aria-disabled', 'true');
    await expect(mergeBtn).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(mergeDlg).toBeVisible();

    // Unarchive p2, re-select p2, then archive SOURCE person p1 remotely and click Review updated merge!
    editContacts(peer.doc, w, [['ctPeople', p2, 'archived', false]]);
    await peer.flush();
    await mergeDlg.getByRole('combobox', { name: 'Duplicate person' }).selectOption(p2);
    await expect(mergeBtn).toHaveAttribute('aria-disabled', 'false');
    editContacts(peer.doc, w, [['ctPeople', p1, 'archived', true]]);
    await peer.flush();
    // builder: Merging an archived contact is allowed by design (Show archived -> Merge); remote archive of the source person must mark the dialog stale and prominently disclose archived status, and after explicit re-review merging may proceed.
    const reviewAfterSourceArchive = btn(mergeDlg, 'Review updated merge');
    await expect(reviewAfterSourceArchive).toBeVisible();
    await expect(mergeBtn).toHaveAttribute('aria-disabled', 'true');
    await expect(mergeDlg).toContainText(/This contact is archived/i);
    await reviewAfterSourceArchive.click();
    await expect(mergeBtn).toHaveAttribute('aria-disabled', 'false');

    editContacts(peer.doc, w, [['ctPeople', p1, 'archived', false]]);
    await peer.flush();
    await page.keyboard.press('Escape');
    await expect(mergeDlg).toHaveCount(0);

    // 3. Call Sheets (BEFORE archive restore bumps generation): Compare remote archive + Publish + ShareDialog Retry + Archive release focus restore in split pane with background script tab
    await command(page, 'Open Call Sheets');
    await page.locator('.active-leaf .cs-shell').getByRole('button', { name: 'Shoot Day 1', exact: true }).click();
    const draft = page.getByRole('region', { name: /^Call sheet draft/ });
    await draft.getByRole('button', { name: /^Sam Lee A/ }).click();
    await btn(draft, 'Link contact').click();
    const compareDlg = dlg(page, 'Compare copied contact details');
    await compareDlg.getByRole('combobox', { name: /Contact/ }).selectOption(p1);
    const acceptBtn = btn(compareDlg, 'Accept selected contact details');
    await acceptBtn.focus();
    await expect(acceptBtn).toBeFocused();
    editContacts(peer.doc, w, [['ctPeople', p1, 'archived', true]]);
    await peer.flush();
    await expect(compareDlg.getByRole('alert')).toContainText('archived while you reviewed');
    await expect(acceptBtn).toHaveAttribute('aria-disabled', 'true');
    await expect(acceptBtn).toBeFocused();
    await page.keyboard.press('Space');
    await expect(compareDlg).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(compareDlg).toHaveCount(0);
    editContacts(peer.doc, w, [['ctPeople', p1, 'archived', false]]);
    await peer.flush();

    await btn(draft, 'Publish…').click();
    const pubDlg = dlg(page, 'Publish call sheet');
    const ack = pubDlg.getByRole('checkbox');
    if (await ack.count()) await ack.check();
    await btn(pubDlg, 'Publish release').click();
    const releaseView = page.getByRole('region', { name: /^Call sheet release/ });
    await expect(releaseView).toBeVisible();

    let grantCalls = 0;
    let releaseGrantRetry!: () => void;
    const grantPending = new Promise<void>(r => { releaseGrantRetry = r; });
    await page.route(`**/api/projects/${projectId}/callsheets/releases/*/grants`, async route => {
      grantCalls++;
      if (grantCalls === 1) {
        await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Network error' }) });
        return;
      }
      await grantPending;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ grants: [] }) });
    });
    await btn(releaseView, 'Manage links…').click();
    const shareDlg = dlg(page, 'Call sheet links');
    const shareRetry = btn(shareDlg, 'Retry loading links');
    const createLinkBtn = btn(shareDlg, 'Create link');
    await expect(shareRetry).toBeVisible();
    await shareRetry.focus();
    await page.keyboard.press('Enter');
    await expect(shareRetry).toBeFocused();
    await expect(shareRetry).toHaveAttribute('aria-disabled', 'true');
    await expect(shareRetry).toHaveAttribute('aria-busy', 'true');
    releaseGrantRetry();
    await expect(shareRetry).toHaveCount(0);
    await expect(createLinkBtn).toBeFocused();
    await page.unroute(`**/api/projects/${projectId}/callsheets/releases/*/grants`);
    await page.keyboard.press('Escape');
    await expect(shareDlg).toHaveCount(0);

    await command(page, 'Split current tab to the right');
    const activeRelease = page.locator('.active-leaf').getByRole('region', { name: /^Call sheet release/ });
    await expect(activeRelease).toBeVisible();
    await btn(activeRelease, 'Archive release…').click();
    const archRelDlg = dlg(page, 'Archive release');
    await btn(archRelDlg, 'Archive and revoke links').click();
    await expect(archRelDlg).toHaveCount(0);
    await expect(activeRelease).toContainText('Archived');
    const focusAfterArchiveRel = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      const activeLeaf = document.querySelector('.active-leaf');
      return {
        tag: el?.tagName ?? 'NONE',
        inActiveLeaf: !!(el && activeLeaf?.contains(el)),
        inScript: !!el?.closest('.pm-script'),
        inBodyOnly: el === document.body || el === document.documentElement,
      };
    });
    expect(focusAfterArchiveRel.inBodyOnly).toBe(false);
    expect(focusAfterArchiveRel.inActiveLeaf).toBe(true);
    expect(focusAfterArchiveRel.inScript).toBe(false);

    // 4. Contacts Archive restore: "Contacts restored." message persists across document generation replacement
    await command(page, 'Open Contacts');
    const activeContacts = page.locator('.active-leaf .contacts-shell');
    const archiveRes = await page.request.get(`/api/projects/${projectId}/contacts/archive`);
    expect(archiveRes.ok()).toBe(true);
    const archiveJson = await archiveRes.text();
    await btn(activeContacts, 'Private archive').click();
    const archDlg = dlg(page, 'Private Contacts archive');
    await archDlg.locator('input[type="file"]').setInputFiles({
      name: 'contacts-backup.json',
      mimeType: 'application/json',
      buffer: Buffer.from(archiveJson, 'utf8'),
    });
    const restoreBtn = btn(archDlg, 'Restore Contacts from archive');
    await expect(restoreBtn).toHaveAttribute('aria-disabled', 'false');
    await restoreBtn.focus();
    await page.keyboard.press('Enter');
    await expect(archDlg.getByRole('status')).toContainText('Contacts restored.', { timeout: 15_000 });
    await page.waitForTimeout(800);
    await expect(archDlg.getByRole('status')).toContainText('Contacts restored.');
    await saveShot(page, 'contacts-restored-dialog');
    await page.keyboard.press('Escape');
    await expect(archDlg).toHaveCount(0);
  } finally {
    peer.close();
  }
});

test('CT11: aria-disabled styling & contrast in both themes, activation blocking, Move names, 44px checkboxes, department validation', async ({ page }) => {
  const { projectId, docId } = await shotProject(page, 'INT. OFFICE - DAY\n\nprivate action\n');
  const peer = await connect(page, projectId);
  try {
    const w = { writer: 'r3-a11y', clock: 0 };
    addContactRecord(peer.doc, w, 'ctDepartments', { name: 'Camera' });
    addContactRecord(peer.doc, w, 'ctDepartments', { name: 'Sound' });
    addContactRecord(peer.doc, w, 'ctPeople', { displayName: 'Alex Kim' });
    const schedId = createSchedule(peer.doc, w, 'Board', [docId]);
    const dayId = createShootDay(peer.doc, w, schedId, 'Day A', 'America/Toronto', undefined, { date: '2026-12-15' });
    const day = projectSchedule(peer.doc).days[0];
    const sheetId = createCallSheet(peer.doc, w, day);
    addSheetRow(peer.doc, w, sheetId, 'csRecipients', { displayName: 'Alex Kim', job: 'Boom' });
    addSheetRow(peer.doc, w, sheetId, 'csRecipients', { displayName: 'Pat Doe', job: 'Mixer' });
    await peer.flush();

    await command(page, 'Open Contacts');
    const contacts = page.locator('.active-leaf .contacts-shell');
    await contacts.locator('.contacts-departments summary').click();

    await btn(contacts, 'New department').click();
    const deptDlg = dlg(page, 'New department');
    await deptDlg.getByRole('textbox', { name: 'Department name' }).fill('   ');
    await btn(deptDlg, 'Create department').click();
    await expect(deptDlg.getByRole('alert')).toContainText('Enter a department name.');
    await deptDlg.getByRole('textbox', { name: 'Department name' }).fill('Grip');
    await expect(deptDlg.getByRole('alert')).toHaveCount(0);
    await btn(deptDlg, 'Create department').click();
    await expect(deptDlg).toHaveCount(0);

    const moveSoundEarlier = btn(contacts, 'Move earlier: Sound');
    await expect(moveSoundEarlier).toHaveText('Move earlier');
    await moveSoundEarlier.focus();
    await page.keyboard.press('Enter');
    await expect(moveSoundEarlier).toHaveAttribute('aria-disabled', 'true');
    await expect(moveSoundEarlier).toBeFocused();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');

    await contacts.locator('.contacts-list').getByRole('button', { name: 'Alex Kim', exact: true }).click();
    await btn(contacts, 'Merge duplicate').click();
    const mergeDlg = dlg(page, 'Merge duplicate contacts');
    const primaryDisabled = btn(mergeDlg, 'Merge people');
    await expect(primaryDisabled).toHaveAttribute('aria-disabled', 'true');

    await setTheme(page, 'dark');
    await saveShot(page, 'aria-disabled-primary-dark');
    const darkPrimaryContrast = await measureBlendedContrast(primaryDisabled);
    await scan(page, 'merge-aria-disabled-dark', '[role="dialog"]');

    await setTheme(page, 'light');
    await saveShot(page, 'aria-disabled-primary-light');
    const lightPrimaryContrast = await measureBlendedContrast(primaryDisabled);
    await scan(page, 'merge-aria-disabled-light', '[role="dialog"]');

    await page.keyboard.press('Escape');
    await expect(mergeDlg).toHaveCount(0);

    await setTheme(page, 'dark');
    await saveShot(page, 'aria-disabled-default-dark');
    const darkDefaultContrast = await measureBlendedContrast(btn(contacts, 'Move earlier: Sound'));
    await setTheme(page, 'light');
    await saveShot(page, 'aria-disabled-default-light');
    const lightDefaultContrast = await measureBlendedContrast(btn(contacts, 'Move earlier: Sound'));

    console.log('CONTRAST_MEASUREMENTS:', JSON.stringify({
      darkPrimaryContrast,
      lightPrimaryContrast,
      darkDefaultContrast,
      lightDefaultContrast,
    }));

    expect.soft(darkPrimaryContrast.ratio, `Dark theme .btn.primary[aria-disabled="true"] contrast is ${darkPrimaryContrast.ratio}:1 (fg ${darkPrimaryContrast.fg} on bg ${darkPrimaryContrast.bg})`).toBeGreaterThanOrEqual(4.5);
    expect.soft(lightPrimaryContrast.ratio, `Light theme .btn.primary[aria-disabled="true"] contrast is ${lightPrimaryContrast.ratio}:1 (fg ${lightPrimaryContrast.fg} on bg ${lightPrimaryContrast.bg})`).toBeGreaterThanOrEqual(4.5);
    expect.soft(darkDefaultContrast.ratio, `Dark theme .btn[aria-disabled="true"] contrast is ${darkDefaultContrast.ratio}:1 (fg ${darkDefaultContrast.fg} on bg ${darkDefaultContrast.bg})`).toBeGreaterThanOrEqual(4.5);
    expect.soft(lightDefaultContrast.ratio, `Light theme .btn[aria-disabled="true"] contrast is ${lightDefaultContrast.ratio}:1 (fg ${lightDefaultContrast.fg} on bg ${lightDefaultContrast.bg})`).toBeGreaterThanOrEqual(4.5);

    for (const labelText of ['Show archived', 'Allow phone on approved public contact cards', 'Allow email on approved public contact cards']) {
      await expect.poll(
        () => contacts.locator('label', { hasText: labelText }).evaluate(el => el.getBoundingClientRect().height),
        { message: `Contacts checkbox label "${labelText}" height` },
      ).toBeGreaterThanOrEqual(44);
    }
    await btn(contacts, 'Export directory').click();
    const expDlg = dlg(page, 'Export contact directory');
    for (const labelText of ['Include work phone', 'Include work email', 'Include archived contacts']) {
      await expect.poll(
        () => expDlg.locator('label', { hasText: labelText }).evaluate(el => el.getBoundingClientRect().height),
        { message: `Contacts Export checkbox label "${labelText}" height` },
      ).toBeGreaterThanOrEqual(44);
    }
    await page.keyboard.press('Escape');

    const dept1Input = contacts.getByRole('textbox', { name: /^Department name 1/ });
    await dept1Input.fill('   ');
    await dept1Input.blur();
    await page.waitForTimeout(300);
    const dept1ValAfter = await dept1Input.inputValue();
    expect.soft(dept1ValAfter.trim().length, `Inline department edit allowed saving blank/whitespace name ("${dept1ValAfter}")`).toBeGreaterThan(0);

    // 2. Shot List AnchorModal (Relink shot): aria-disabled Relink cannot be activated by click, Enter, or Space!
    await page.getByRole('tab', { name: /Coverage/ }).first().click();
    await createShot(page, 'Opening Wide');
    const relinkBtn = page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: /^Relink/ }).first();
    if (await relinkBtn.isVisible()) {
      await relinkBtn.click();
      const relinkDlg = dlg(page, 'Relink shot');
      if (await relinkDlg.isVisible()) {
        const submitRelink = btn(relinkDlg, 'Relink');
        await expect(submitRelink).toHaveAttribute('aria-disabled', 'true');
        await submitRelink.click();
        await expect(relinkDlg).toBeVisible();
        await submitRelink.focus();
        await page.keyboard.press('Enter');
        await page.keyboard.press('Space');
        await expect(relinkDlg).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(relinkDlg).toHaveCount(0);
      }
    }

    // 3. Shooting Schedule: Schedule scene aria-disabled when last day removed while focused!
    await command(page, 'Open Shooting Schedule');
    const sched = page.locator('.active-leaf .schedule-view');
    const schedSceneBtn = sched.getByRole('button', { name: /^Schedule scene/ }).first();
    await expect(schedSceneBtn).toBeVisible();
    await schedSceneBtn.focus();
    await expect(schedSceneBtn).toBeFocused();
    editSchedule(peer.doc, w, [['scDays', dayId, 'exists', false]]);
    await peer.flush();
    await expect(schedSceneBtn).toHaveAttribute('aria-disabled', 'true');
    await expect(schedSceneBtn).toBeFocused();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  } finally {
    peer.close();
  }
});
