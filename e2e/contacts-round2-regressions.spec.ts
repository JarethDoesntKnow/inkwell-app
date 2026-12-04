import { expect, test, type Page } from '@playwright/test';
import { HocuspocusProvider } from '@hocuspocus/provider';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { createCallSheet, addSheetRow } from '@inkwell/shared/modules/call-sheets';
import { addContactRecord } from '@inkwell/shared/modules/contacts';
import { createSchedule, createShootDay, editSchedule, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';
import { shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block' });

async function command(page: Page, name: string) {
  await page.keyboard.press('Control+p');
  const palette = page.getByRole('dialog', { name: 'Command palette', exact: true });
  await expect(palette.getByRole('combobox')).toBeFocused();
  await page.keyboard.type(name);
  await expect(palette.getByRole('option').filter({ hasText: name }).first()).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(palette).toHaveCount(0);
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

test('round 2 class regressions: RefreshDialog remote day removal, Move label-in-name, aria-disabled styling, and touch targets', async ({ page }) => {
  const { projectId } = await shotProject(page);
  const peer = await connect(page, projectId);
  const writer = { writer: 'r2-regressions', clock: 0 };
  try {
    addContactRecord(peer.doc, writer, 'ctDepartments', { name: 'Camera' });
    addContactRecord(peer.doc, writer, 'ctDepartments', { name: 'Sound' });
    const sched = createSchedule(peer.doc, writer, 'Main Schedule', []);
    const dayId = createShootDay(peer.doc, writer, sched, 'Stage Reg', 'America/Toronto', undefined, {
      date: '2026-11-29', generalCall: { minute: 420, dayOffset: 0, fold: null },
    });
    const day = projectSchedule(peer.doc).days[0];
    const sheetId = createCallSheet(peer.doc, writer, day);
    addSheetRow(peer.doc, writer, sheetId, 'csRecipients', { displayName: 'Jordan', job: 'Gaffer' });
    addSheetRow(peer.doc, writer, sheetId, 'csRecipients', { displayName: 'Taylor', job: 'Grip' });
    editSchedule(peer.doc, writer, [['scDays', dayId, 'generalCall', { minute: 480, dayOffset: 0, fold: null }]]);
    await peer.flush();

    // 1. Contacts: WCAG 2.5.3 label-in-name on Move buttons, aria-disabled visual style, and 44px touch targets
    await command(page, 'Open Contacts');
    const contacts = page.locator('.contacts-shell:visible');
    await contacts.getByText('Departments', { exact: true }).click();
    const moveFirstEarlier = contacts.getByRole('button', { name: 'Move earlier: Camera', exact: true });
    await expect(moveFirstEarlier).toHaveText('Move earlier');
    await expect(moveFirstEarlier).toHaveAttribute('aria-disabled', 'true');
    const moveFirstLater = contacts.getByRole('button', { name: 'Move later: Camera', exact: true });
    const [disabledStyle, enabledStyle] = await Promise.all([
      moveFirstEarlier.evaluate(el => {
        const cs = getComputedStyle(el);
        return { bg: cs.backgroundColor, color: cs.color, cursor: cs.cursor };
      }),
      moveFirstLater.evaluate(el => {
        const cs = getComputedStyle(el);
        return { bg: cs.backgroundColor, color: cs.color, cursor: cs.cursor };
      }),
    ]);
    expect(disabledStyle.cursor).toBe('not-allowed');
    expect(disabledStyle.color).not.toBe(enabledStyle.color);
    const showArchivedHeight = await contacts.locator('label', { hasText: 'Show archived' }).evaluate(el => el.getBoundingClientRect().height);
    expect(showArchivedHeight).toBeGreaterThanOrEqual(44);

    // 2. Call Sheets: Move button label-in-name + RefreshDialog stays mounted with focusable-inert commit button when day is removed remotely
    await command(page, 'Open Call Sheets');
    await page.locator('.cs-shell:visible').getByRole('button', { name: 'Stage Reg', exact: true }).click();
    const draft = page.getByRole('region', { name: /^Call sheet draft/ });
    const moveRecipientEarlier = draft.getByRole('button', { name: /^Move earlier: Jordan/ });
    await expect(moveRecipientEarlier).toHaveText('Move earlier');
    await expect(moveRecipientEarlier).toHaveAttribute('aria-disabled', 'true');

    await draft.getByRole('button', { name: 'Refresh from day…', exact: true }).click();
    const refreshDlg = page.getByRole('dialog', { name: 'Refresh from day' });
    const applyBtn = refreshDlg.getByRole('button', { name: 'Apply selected changes', exact: true });
    await applyBtn.focus();
    await expect(applyBtn).toBeFocused();
    await expect.poll(async () => refreshDlg.locator('label', { hasText: 'Refresh the generated day snapshot' }).evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);

    // Peer removes the shoot day while RefreshDialog is open -> dialog and focused Apply button stay mounted, inert, with alert
    editSchedule(peer.doc, writer, [['scDays', dayId, 'exists', false]]);
    await expect(refreshDlg.getByRole('alert')).toContainText('no longer available');
    await expect(applyBtn).toHaveAttribute('aria-disabled', 'true');
    await expect(applyBtn).toBeFocused();
    await applyBtn.press('Enter');
    await expect(refreshDlg).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(refreshDlg).toHaveCount(0);
    // Opener button became aria-disabled="true" (not native disabled) -> still focusable!
    const refreshOpener = draft.getByRole('button', { name: 'Refresh from day…', exact: true });
    await expect(refreshOpener).toHaveAttribute('aria-disabled', 'true');
    await expect(refreshOpener).toBeFocused();
  } finally {
    peer.close();
  }
});
