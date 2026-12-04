import { expect, test, type Page } from '@playwright/test';
import { HocuspocusProvider } from '@hocuspocus/provider';
import WebSocket from 'ws';
import * as Y from 'yjs';
import {
  addContactRecord, editContacts, mergeContacts, projectContacts,
} from '@inkwell/shared/modules/contacts';
import {
  createCallSheet, editCallSheet, projectCallSheets,
} from '@inkwell/shared/modules/call-sheets';
import { createSchedule, createShootDay, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';
import { shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block', actionTimeout: 12_000 });
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const workspace = (page: Page) => page.locator('.contacts-shell:visible').last();

async function command(page: Page, name: string) {
  await page.getByRole('button', { name: 'Command palette (Ctrl/Cmd+P)', exact: true }).click();
  const palette = dialog(page, 'Command palette');
  await palette.getByRole('combobox').fill(name);
  await palette.getByRole('option').filter({ hasText: name }).first().click();
  await expect(palette).toHaveCount(0);
}

async function connect(page: Page, project: string, document = new Y.Doc()) {
  const session = (await page.context().cookies()).find(cookie => cookie.name === 'inkwell_session')!;
  const provider = new HocuspocusProvider({
    name: 'project:' + project,
    url: `ws://localhost:${process.env.E2E_PORT}/collab`,
    token: session.value + ':0',
    document,
    WebSocketPolyfill: WebSocket,
  });
  await expect.poll(() => provider.isSynced).toBe(true);
  return { document, provider, close() { provider.destroy(); document.destroy(); } };
}

test('BUG 2A (Privacy & Archive): Merge preview omits allowPublicPhone and archived, silently authorizing a private phone for public cards and silently archiving an active person', async ({ page }, info) => {
  const { projectId } = await shotProject(page);
  const actor = await connect(page, projectId);
  const writer = { writer: 'seed', clock: 0 };
  try {
    // Person A has an older public work phone (+1-OFFICE) with allowPublicPhone: true and is archived.
    const personA = addContactRecord(actor.document, writer, 'ctPeople', {
      displayName: 'Jordan Lee', workPhone: '+1-OFFICE', allowPublicPhone: true, archived: true,
    }, undefined, 'p-first');
    // Advance logical clock so Person B's private phone wins the merge.
    editContacts(actor.document, writer, [['ctPeople', personA, 'company', 'Old Co']]);
    const personB = addContactRecord(actor.document, writer, 'ctPeople', {
      displayName: 'Jordan Lee', workPhone: '+1-CELL-PRIVATE',
    }, undefined, 'p-second');
    await expect.poll(() => actor.provider.hasUnsyncedChanges).toBe(false);

    await command(page, 'Open Contacts');
    await workspace(page).getByLabel('Show archived').check();
    await workspace(page).getByRole('button', { name: 'Jordan Lee · Archived', exact: true }).click();
    await workspace(page).getByRole('button', { name: 'Merge duplicate', exact: true }).click();

    const merge = dialog(page, 'Merge duplicate contacts');
    await merge.getByRole('combobox', { name: 'Duplicate person' }).selectOption(personB);
    await expect(merge).toContainText('+1-CELL-PRIVATE');
    await page.screenshot({ path: info.outputPath('qa6r2a-bug-merge-preview-omissions.png'), fullPage: true });

    const previewText = await merge.innerText();
    // Commit merge and verify what actually happened to the merged person.
    await merge.getByRole('button', { name: 'Merge people', exact: true }).click();
    await expect(merge).toHaveCount(0);
    await expect.poll(() => projectContacts(actor.document).people.length).toBe(1);
    const merged = projectContacts(actor.document).people[0];
    // builder: Finding #7 now resets allowPublicPhone to false whenever the surviving phone differs from the previously approved phone, while still disclosing archived and public permissions in the preview.
    expect(merged.workPhone).toBe('+1-CELL-PRIVATE');
    expect(merged.allowPublicPhone).toBe(false);
    expect(merged.archived).toBe(true);
    // Expected: merge preview must disclose allowPublicPhone / archived outcomes (or not silently carry allowPublicPhone=true onto B's unapproved private phone).
    expect(previewText).toMatch(/public|archived/i);
  } finally {
    actor.close();
  }
});

test('BUG 2B (Stale acceptance): Merge duplicate contacts dialog does not bind to observed source versions and commits after a remote edit without warning', async ({ page }, info) => {
  const { projectId } = await shotProject(page);
  const actor = await connect(page, projectId);
  const writer = { writer: 'seed', clock: 0 };
  try {
    const personA = addContactRecord(actor.document, writer, 'ctPeople', {
      displayName: 'Taylor Ray', workPhone: '+1-100',
    }, undefined, 'm-a');
    const personB = addContactRecord(actor.document, writer, 'ctPeople', {
      displayName: 'Taylor Ray', workPhone: '+1-200',
    }, undefined, 'm-b');
    await expect.poll(() => actor.provider.hasUnsyncedChanges).toBe(false);

    await command(page, 'Open Contacts');
    await workspace(page).getByRole('button', { name: 'Taylor Ray', exact: true }).first().click();
    await workspace(page).getByRole('button', { name: 'Merge duplicate', exact: true }).click();

    const merge = dialog(page, 'Merge duplicate contacts');
    await merge.getByRole('combobox', { name: 'Duplicate person' }).selectOption(personB);
    await expect(merge).toContainText('+1-200');

    // Remote peer edits personB's phone and enables public phone permission while the merge dialog is open!
    editContacts(actor.document, { writer: 'remote', clock: 10 }, [
      ['ctPeople', personB, 'workPhone', '+1-999-CHANGED'],
      ['ctPeople', personB, 'allowPublicPhone', true],
    ]);
    await expect(merge).toContainText('+1-999-CHANGED');

    // Expected: like Permission / Recipient / Review department order, Merge dialog warns that the contact changed and blocks commit until re-reviewed.
    await page.screenshot({ path: info.outputPath('qa6r2a-bug-stale-merge.png'), fullPage: true });
    await expect(merge.getByRole('alert')).toBeVisible();
    await expect(merge.getByRole('button', { name: 'Merge people', exact: true })).toHaveAttribute('aria-disabled', 'true');
  } finally {
    actor.close();
  }
});

test('BUG 3 (Undo after remote merge): focused field Ctrl+Z on a merged contact skips local edits on the non-surviving alias and silently undoes an older survivor edit', async ({ page }) => {
  const { projectId } = await shotProject(page);
  const actor = await connect(page, projectId);
  const writer = { writer: 'seed', clock: 0 };
  try {
    const personA = addContactRecord(actor.document, writer, 'ctPeople', {
      displayName: 'Casey Alpha', workPhone: '+100',
    }, undefined, 'a-surv');
    const personB = addContactRecord(actor.document, writer, 'ctPeople', {
      displayName: 'Casey Beta', workPhone: '+200',
    }, undefined, 'b-alias');
    await expect.poll(() => actor.provider.hasUnsyncedChanges).toBe(false);

    await command(page, 'Open Contacts');
    // User edits survivor A's phone to +150, then edits alias B's phone to +250.
    await workspace(page).getByRole('button', { name: 'Casey Alpha', exact: true }).click();
    const phone = workspace(page).getByRole('textbox', { name: /^Work phone/ });
    await phone.fill('+150');
    await phone.press('Tab');
    await workspace(page).getByRole('button', { name: 'Casey Beta', exact: true }).click();
    await phone.fill('+250');
    await phone.press('Tab');
    await expect.poll(() => projectContacts(actor.document).byPerson.get(personB)!.workPhone).toBe('+250');

    // Remote peer merges A and B (survivor A); merged contact shows +250.
    mergeContacts(actor.document, { writer: 'remote', clock: 10 }, personA, personB);
    await expect(phone).toHaveValue('+250');

    // Focus Work phone and press Control+z: expected to undo the user's latest edit (+250 -> +150), NOT leave +250 while deleting +150.
    await phone.focus();
    await phone.press('Control+z');
    await expect(phone).toHaveValue('+150');
  } finally {
    actor.close();
  }
});

test('BUG 4 (Merged alias assignment form): AssignmentForm shows "Former contact" when editing an assignment whose storedPersonId is a merged alias', async ({ page }, info) => {
  const { projectId } = await shotProject(page);
  const actor = await connect(page, projectId);
  const writer = { writer: 'seed', clock: 0 };
  try {
    // 'a-surv' < 'z-alias', so 'a-surv' survives and 'z-alias' is the merged non-surviving alias.
    const personA = addContactRecord(actor.document, writer, 'ctPeople', { displayName: 'Morgan Vance' }, undefined, 'a-surv');
    const personB = addContactRecord(actor.document, writer, 'ctPeople', { displayName: 'Morgan Vance' }, undefined, 'z-alias');
    const dept = addContactRecord(actor.document, writer, 'ctDepartments', { name: 'Grip' });
    addContactRecord(actor.document, writer, 'ctCrew', {
      personId: personB, departmentId: dept, job: 'Key Grip', startDate: null, endDate: null,
    });
    mergeContacts(actor.document, writer, personA, personB);
    await expect.poll(() => actor.provider.hasUnsyncedChanges).toBe(false);

    await command(page, 'Open Contacts');
    await workspace(page).getByRole('button', { name: 'Morgan Vance', exact: true }).click();
    await workspace(page).getByRole('button', { name: 'Edit Key Grip · Grip', exact: true }).click();

    const form = dialog(page, 'Edit assignment');
    await page.screenshot({ path: info.outputPath('qa6r2a-bug-former-contact.png'), fullPage: true });
    // Expected: Person select resolves the merged alias to the live surviving person "Morgan Vance", NOT "Former contact".
    const selectedText = await form.getByRole('combobox', { name: 'Person', exact: true }).evaluate(
      el => (el as HTMLSelectElement).selectedOptions[0]?.textContent ?? '',
    );
    expect(selectedText).not.toBe('Former contact');
    expect(selectedText).toContain('Morgan Vance');
  } finally {
    actor.close();
  }
});

test('BUG 5 (Stale publish acknowledgement): Call Sheets PublishDialog does not invalidate warning acknowledgement after a batched remote edit-and-revert on the draft', async ({ page }) => {
  const { projectId } = await shotProject(page);
  const actor = await connect(page, projectId);
  const writer = { writer: 'seed', clock: 0 };
  try {
    const sched = createSchedule(actor.document, writer, 'Main', []);
    createShootDay(actor.document, writer, sched, 'Stage', 'America/Toronto', undefined, {
      date: '2026-11-29', generalCall: { minute: 420, dayOffset: 0, fold: null },
    });
    const day = projectSchedule(actor.document).days[0];
    const sheetId = createCallSheet(actor.document, writer, day);
    await expect.poll(() => actor.provider.hasUnsyncedChanges).toBe(false);

    await command(page, 'Open Call Sheets');
    await page.locator('.cs-shell:visible').getByRole('button', { name: 'Stage', exact: true }).click();
    const draft = page.getByRole('region', { name: /^Call sheet draft/ });
    await draft.getByRole('button', { name: 'Publish…' }).click();

    const publish = dialog(page, 'Publish call sheet');
    const ack = publish.getByLabel('Acknowledge remaining warnings');
    await ack.check();
    await expect(ack).toBeChecked();

    // Remote peer edits draft title and reverts it back to 'Stage' in a single batched sync update.
    const snap = new Y.Doc();
    try {
      Y.applyUpdate(snap, Y.encodeStateAsUpdate(actor.document));
      const base = Y.encodeStateVector(snap);
      editCallSheet(snap, { writer: 'remote', clock: 0 }, [['csSheets', sheetId, 'title', 'Stage Temp']]);
      editCallSheet(snap, { writer: 'remote', clock: 1 }, [['csSheets', sheetId, 'title', 'Stage']]);
      Y.applyUpdate(actor.document, Y.encodeStateAsUpdate(snap, base));
    } finally { snap.destroy(); }

    await expect.poll(() => {
      const titles = projectCallSheets(actor.document).registers.get('csSheets')?.get(sheetId)?.get('title');
      return titles ? titles.some(v => v.writer === 'remote') : false;
    }).toBe(true);

    // Expected: like RefreshDialog and WeatherDialog (which bind to sheetVersions operation IDs), PublishDialog resets acknowledgement when underlying draft operation versions change.
    await expect(ack).not.toBeChecked();
  } finally {
    actor.close();
  }
});
