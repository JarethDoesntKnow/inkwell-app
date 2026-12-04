import { describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import { productionLimits, productionTextRoot, tupleKey } from '@inkwell/shared/kernel';
import { scheduleMaps, scheduleNoteRoot, type ScheduleMap } from '@inkwell/shared/modules/shooting-schedule';
import type { ServerServices } from '../src/core/modules/api.js';
import { scheduleGuard } from '../src/modules/shooting-schedule/guard.js';

const ids: Record<ScheduleMap, string> = {
  scSchedules: 'board', scScheduleScripts: 'membership', scDays: 'day', scStrips: 'strip',
};
const shapes = {
  scSchedules: { field: 'name', valid: 'Studio shoot', invalid: 'x'.repeat(121) },
  scScheduleScripts: { field: 'docId', valid: 'local-script', invalid: 'other-project-script' },
  scDays: { field: 'label', valid: 'Stage', invalid: ['Stage'] },
  scStrips: { field: 'placement', valid: { parentId: 'day', rank: 'a0' }, invalid: { parentId: 'missing-day', rank: 'a0' } },
};
const scriptScopes = new Map([
  ['local-script', { project: 'qa-project', kind: 'script', deleted: false }],
  ['other-project-script', { project: 'other-project', kind: 'script', deleted: false }],
  ['deleted-script', { project: 'qa-project', kind: 'script', deleted: true }],
  ['document', { project: 'qa-project', kind: 'text', deleted: false }],
]);
const guard = scheduleGuard({
  db: { prepare: () => ({ get(id: string, project: string) {
    const row = scriptScopes.get(id);
    return row?.project === project && row.kind === 'script' && !row.deleted ? 1 : undefined;
  } }) },
} as unknown as ServerServices);

function operation(doc: Y.Doc, map: ScheduleMap, field: string, value: unknown, clock = 1, key?: string) {
  doc.getMap(map).set(key ?? tupleKey([ids[map], field, crypto.randomUUID()]), { v: value, t: clock, writer: 'qa' });
}

function fixture(client: Y.Doc) {
  client.transact(() => {
    for (const map of scheduleMaps) operation(client, map, 'exists', true);
    operation(client, 'scSchedules', 'placement', { parentId: null, rank: 'a0' });
    for (const map of ['scScheduleScripts', 'scDays', 'scStrips'] as const) operation(client, map, 'scheduleId', 'board');
    operation(client, 'scDays', 'placement', { parentId: 'board', rank: 'a0' });
    operation(client, 'scDays', 'timezone', 'UTC');
    operation(client, 'scStrips', 'kind', 'banner');
  });
}

function withDocs(run: (client: Y.Doc, verify: () => void) => void) {
  const server = new Y.Doc();
  const client = new Y.Doc();
  try {
    fixture(client);
    run(client, () => {
      const update = Y.encodeStateAsUpdate(client);
      guard({ name: 'project:qa-project', userId: 'editor', document: server, structs: Y.decodeUpdate(update).structs, update });
    });
  } finally {
    client.destroy();
    server.destroy();
  }
}

describe('schedule guard validates chained register writes and both note roots', () => {
  test.each(scheduleMaps)('%s accepts a valid same-key chain and rejects an invalid final operation', map => {
    withDocs((client, verify) => {
      const { field, valid, invalid } = shapes[map];
      const key = tupleKey([ids[map], field, crypto.randomUUID()]);
      client.transact(() => {
        operation(client, map, field, valid, 1, key);
        operation(client, map, field, valid, 2, key);
      });
      expect(verify).not.toThrow();
      operation(client, map, field, invalid, 3, key);
      expect(verify).toThrow(/Schedule|destination/);
    });
  });

  test.each(['day', 'strip'])('%s notes accept chained plain text, reject overflow', id => {
    withDocs((client, verify) => {
      const note = client.getText(scheduleNoteRoot(id));
      note.insert(0, 'first');
      note.insert(note.length, ' second');
      expect(verify).not.toThrow();
      note.insert(note.length, 'x'.repeat(productionLimits.storedNote + 1 - note.length));
      expect(verify).toThrow(/notes require/);
    });
  });

  test.each(['day', 'strip'])('%s note rejects formatting, embeds and the wrong shared type', id => {
    const root = scheduleNoteRoot(id);
    withDocs((client, verify) => {
      const note = client.getText(root);
      note.insert(0, 'first');
      note.format(0, 1, { bold: true });
      expect(verify).toThrow(/notes require/);
    });
    withDocs((client, verify) => {
      client.getText(root).insertEmbed(0, { placeholder: true });
      expect(verify).toThrow(/notes require/);
    });
    withDocs((client, verify) => {
      client.getMap(root).set('wrong-shape', true);
      expect(verify).toThrow(/notes require/);
    });
  });

  test.each([
    scheduleNoteRoot('unowned'), scheduleNoteRoot('membership'),
    productionTextRoot('schedule', 'day', 'unknown'),
  ])('rejects notes outside the allowlisted roots (%s)', root => {
    withDocs((client, verify) => {
      client.getText(root).insert(0, 'test');
      expect(verify).toThrow(/notes require/);
    });
  });

  test.each(['other-project-script', 'deleted-script', 'document'])('checks script scope for memberships and scenes (%s)', docId => {
    withDocs((client, verify) => {
      operation(client, 'scScheduleScripts', 'docId', docId);
      expect(verify).toThrow(/source script is unavailable/);
    });
    withDocs((client, verify) => {
      operation(client, 'scStrips', 'sceneRef', { docId, sceneId: 'scene' });
      expect(verify).toThrow(/source script is unavailable/);
    });
  });

  test.each(scheduleMaps)('%s rejects wrong root types and invalid operation scope', map => {
    withDocs((client, verify) => {
      client.getMap(map).set('unscoped-key', { v: true, t: 1, writer: 'qa' });
      expect(verify).toThrow(/Invalid Schedule field operation/);
    });
    withDocs((client, verify) => {
      const wrongType = new Y.Doc();
      try {
        wrongType.getText(map).insert(0, 'wrong shared type');
        Y.applyUpdate(client, Y.encodeStateAsUpdate(wrongType));
        expect(verify).toThrow(/Schedule maps only accept field operations/);
      } finally {
        wrongType.destroy();
      }
    });
  });

  test.each(scheduleMaps)('%s enforces the entity and operation clock limits', root => {
    withDocs((client, verify) => {
      operation(client, root, 'exists', true, Number.MAX_SAFE_INTEGER + 1);
      expect(verify).toThrow(/Invalid Schedule field operation/);
    });
    withDocs((client, verify) => {
      const map = client.getMap(root);
      client.transact(() => {
        for (let i = 0; i < productionLimits.entities; i++) {
          map.set(tupleKey(['overflow-' + i, 'exists', '00000000-0000-4000-8000-000000000000']), { v: true, t: 1, writer: 'qa' });
        }
      });
      expect(verify).toThrow(/storage limit/);
    });
  });
});
