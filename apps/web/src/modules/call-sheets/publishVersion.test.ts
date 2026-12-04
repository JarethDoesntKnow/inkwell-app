import * as Y from 'yjs';
import { expect, test } from 'vitest';
import { addSheetRow, createCallSheet, editCallSheet, projectCallSheets } from '@inkwell/shared/modules/call-sheets';
import { createSchedule, createShootDay, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';
import { publishDraftVersion } from './version.js';

test('publishDraftVersion invalidates on ABA edits to sheet or child rows and ignores unrelated sheets', () => {
  const doc = new Y.Doc();
  const writer = { writer: 'seed', clock: 0 };
  const peer = { writer: 'peer', clock: 10 };
  try {
    const schedule = createSchedule(doc, writer, 'Board', []);
    createShootDay(doc, writer, schedule, 'Day 1', 'America/Toronto', undefined, { date: '2026-11-29' });
    createShootDay(doc, writer, schedule, 'Day 2', 'America/Toronto', undefined, { date: '2026-11-30' });
    const [day1, day2] = projectSchedule(doc).days;
    const sheet1 = createCallSheet(doc, writer, day1);
    const sheet2 = createCallSheet(doc, writer, day2);
    const rec1 = addSheetRow(doc, writer, sheet1, 'csRecipients', { displayName: 'Alex', phone: '+100' });

    const versionOf = (sheetId: string) => {
      const projected = projectCallSheets(doc);
      const sheet = projected.sheets.find(item => item.id === sheetId)!;
      return publishDraftVersion(sheet, 'day-v1', sheet.warnings);
    };

    const initial = versionOf(sheet1);

    // Unrelated edit on sheet2 does not invalidate sheet1
    editCallSheet(doc, peer, [['csSheets', sheet2, 'title', 'Other Sheet']]);
    expect(versionOf(sheet1)).toBe(initial);

    // ABA edit on sheet1 title changes version even though projected title returns to original
    const originalTitle = projectCallSheets(doc).sheets.find(s => s.id === sheet1)!.title;
    editCallSheet(doc, peer, [['csSheets', sheet1, 'title', 'Temp']]);
    editCallSheet(doc, peer, [['csSheets', sheet1, 'title', originalTitle]]);
    const afterTitleAba = versionOf(sheet1);
    expect(afterTitleAba).not.toBe(initial);

    // ABA edit on a recipient row changes version even though projected phone returns to original
    editCallSheet(doc, peer, [['csRecipients', rec1, 'phone', '+999']]);
    editCallSheet(doc, peer, [['csRecipients', rec1, 'phone', '+100']]);
    expect(versionOf(sheet1)).not.toBe(afterTitleAba);
  } finally { doc.destroy(); }
});
