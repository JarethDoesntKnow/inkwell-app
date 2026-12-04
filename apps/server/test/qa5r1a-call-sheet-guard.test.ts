import Database from 'better-sqlite3';
import fc from 'fast-check';
import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { tupleKey } from '@inkwell/shared/kernel';
import { addSheetRow, createCallSheet, editCallSheet, projectCallSheets, publicCallSheet,
  refreshCallSheet } from '@inkwell/shared/modules/call-sheets';
import { createSchedule, createShootDay, editSchedule, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';
import type { ServerServices } from '../src/core/modules/api.js';
import { callSheetGuard } from '../src/modules/call-sheets/guard.js';

test('SC16 accepts a valid offline time after a concurrent DST refresh and rejects a malformed operation', () => {
  const db = new Database(':memory:');
  db.exec("CREATE TABLE projects (id TEXT); INSERT INTO projects VALUES ('qa'); CREATE TABLE documents (id TEXT, project_id TEXT, kind TEXT);");
  const guard = callSheetGuard({ db } as ServerServices);
  const cases = fc.record({ fall: fc.boolean(), withinHour: fc.integer({ min: 0, max: 59 }) });
  try {
    fc.assert(fc.property(cases, ({ fall, withinHour }) => {
      const server = new Y.Doc(), editor = new Y.Doc();
      const owner = { writer: 'owner', clock: 0 }, offline = { writer: 'offline', clock: 0 };
      const sync = () => {
        const update = Y.encodeStateAsUpdate(editor, Y.encodeStateVector(server));
        guard({ name: 'project:qa', document: server, structs: Y.decodeUpdate(update).structs, update,
          owners: new Map([[server.clientID, { id: 'owner', name: 'Owner' }]]), userId: 'editor' });
        Y.applyUpdate(server, update);
      };
      try {
        const schedule = createSchedule(server, owner, 'QA', []);
        const dayId = createShootDay(server, owner, schedule, 'Stage', 'America/Toronto', undefined, { date: '2026-10-31' });
        const day = () => projectSchedule(server).days[0];
        const sheetId = createCallSheet(server, owner, day());
        const row = addSheetRow(server, owner, sheetId, 'csRecipients', { displayName: 'Crew' });
        const sheet = () => projectCallSheets(server).sheets[0];
        Y.applyUpdate(editor, Y.encodeStateAsUpdate(server));

        const call = { minute: (fall ? 60 : 120) + withinHour, dayOffset: 0, fold: null };
        editCallSheet(editor, offline, [['csRecipients', row, 'call', call]]);
        expect(projectCallSheets(editor).sheets[0].warnings).not.toContain('Review individual call times.');
        editSchedule(server, owner, [['scDays', dayId, 'date', fall ? '2026-11-01' : '2026-03-08']]);
        refreshCallSheet(server, owner, sheet(), day(), { source: true, call: false, newCast: false });
        expect(sync).not.toThrow();
        expect(sheet().recipients[0]).toMatchObject({ id: row, call });
        expect(sheet().warnings).toContain('Review individual call times.');
        expect(publicCallSheet(sheet(), null, row)?.recipient?.calls.call).toMatch(fall ? /earlier or later occurrence/ : /clock change gap/);

        editor.getMap('csRecipients').set(tupleKey([row, 'call', crypto.randomUUID()]), {
          v: { ...call, minute: 1440 }, t: 999, writer: 'offline',
        });
        expect(sync).toThrow(/Invalid Call Sheets field operation/);
        expect(sheet().recipients[0].call).toEqual(call);
      } finally { editor.destroy(); server.destroy(); }
    }), { numRuns: Number(process.env.FUZZ_RUNS || 150), seed: Number(process.env.FUZZ_SEED || 670881) });
  } finally { db.close(); }
}, 120_000);
