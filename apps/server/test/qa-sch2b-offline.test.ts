import { afterEach, expect, test } from 'vitest';
import * as Y from 'yjs';
import { installSharedModules } from '@inkwell/shared/modules';
import { productionLimits, replaceScriptInYdoc } from '@inkwell/shared/kernel';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { anchorShot, MAX_PRODUCTION_TEXT, shotSources, textRoot, writeFields } from '@inkwell/shared/modules/shot-list';
import { createFrame, projectStoryboard } from '@inkwell/shared/modules/storyboard';
import { createSchedule, createShootDay, scheduleNoteRoot } from '@inkwell/shared/modules/shooting-schedule';
import type { ServerServices } from '../src/core/modules/api.js';
import { assertCompleteUpdate } from '../src/kernel/sync/validation.js';
import { scheduleGuard } from '../src/modules/shooting-schedule/guard.js';
import { guard as shotGuard } from '../src/modules/shot-list/guard.js';
import { guard as storyboardGuard } from '../src/modules/storyboard/guard.js';

installSharedModules();
const scriptId = 'stage-script';
const script = parseFountain('INT. STAGE - DAY\n\nThe crew sets up.');
const source = shotSources(script);
const docs: Y.Doc[] = [];
function fork(base?: Y.Doc) {
  const doc = new Y.Doc();
  docs.push(doc);
  if (base) Y.applyUpdate(doc, Y.encodeStateAsUpdate(base));
  return doc;
}
afterEach(() => docs.splice(0).forEach(doc => doc.destroy()));

const services = {
  db: { prepare: () => ({ get: (id: string, projectId: string) => id === scriptId && projectId === 'stage' ? { id } : undefined }) },
  readDoc: () => {
    const doc = new Y.Doc();
    replaceScriptInYdoc(doc, script);
    return doc;
  },
} as unknown as ServerServices;
const guards = [shotGuard(services), storyboardGuard(services), scheduleGuard(services)];
function apply(document: Y.Doc, update: Uint8Array, userId: string) {
  assertCompleteUpdate(document, update);
  const { structs } = Y.decodeUpdate(update);
  for (const guard of guards) guard({ name: 'project:stage', document, update, structs, userId });
  Y.applyUpdate(document, update);
}

function fixture() {
  const doc = fork();
  const writer = { writer: 'owner', clock: 0 };
  const schedule = createSchedule(doc, writer, 'Stage schedule', [scriptId]);
  const day = createShootDay(doc, writer, schedule, 'Shoot day', 'UTC');
  const line = [...source.printable.keys()][1];
  const shot = anchorShot(doc, scriptId, source, [line], () => false, { title: 'Wide' });
  const frame = createFrame(doc, scriptId, shot);
  return { doc, day, shot, frame };
}

const textCases = [
  { module: 'Schedule', limit: productionLimits.storedNote, root: ({ day }: ReturnType<typeof fixture>) => scheduleNoteRoot(day) },
  { module: 'Storyboard', limit: MAX_PRODUCTION_TEXT, root: ({ frame }: ReturnType<typeof fixture>) => textRoot('frameCaption', scriptId, frame) },
  { module: 'Shot List', limit: MAX_PRODUCTION_TEXT, root: ({ shot }: ReturnType<typeof fixture>) => textRoot('shotNotes', scriptId, shot) },
];

test.each(textCases)('$module accepts valid offline text changes in both orders', ({ root }) => {
  const base = fixture();
  const name = root(base);
  base.doc.getText(name).insert(0, 'Shared. ');
  const updates = ['First. ', 'Second. '].map(value => {
    const peer = fork(base.doc);
    peer.getText(name).insert(0, value);
    return Y.encodeStateAsUpdate(peer, Y.encodeStateVector(base.doc));
  });
  const results = [updates, [...updates].reverse()].map(order => {
    const server = fork(base.doc);
    order.forEach(update => apply(server, update, 'editor'));
    return server.getText(name).toString();
  });
  expect(results[0]).toBe(results[1]);
  for (const value of ['Shared.', 'First.', 'Second.']) expect(results[0]).toContain(value);
});

test.each(textCases)('$module rejects invalid text in a same-update chain', ({ root, limit }) => {
  const base = fixture();
  const name = root(base);
  for (const kind of ['embed', 'size'] as const) {
    const peer = fork(base.doc);
    const note = peer.getText(name);
    note.insert(0, 'a');
    note.insert(1, 'b');
    if (kind === 'embed') note.insertEmbed(1, { image: 'fixture' });
    else note.insert(2, 'c'.repeat(limit - 1));
    const update = Y.encodeStateAsUpdate(peer, Y.encodeStateVector(base.doc));
    expect(() => apply(base.doc, update, 'editor')).toThrow(/plain text|maximum length/i);
    expect(base.doc.getText(name).length).toBe(0);
  }
});

test.each(textCases)('$module preserves individually accepted offline appends at the storage boundary', ({ root, limit }) => {
  const base = fixture();
  const name = root(base);
  const seeded = fork(base.doc);
  seeded.getText(name).insert(0, 'x'.repeat(limit - 1));
  apply(base.doc, Y.encodeStateAsUpdate(seeded, Y.encodeStateVector(base.doc)), 'editor');
  const updates = ['A', 'B'].map(value => {
    const peer = fork(base.doc);
    peer.getText(name).insert(limit - 1, value);
    const update = Y.encodeStateAsUpdate(peer, Y.encodeStateVector(base.doc));
    const server = fork(base.doc);
    apply(server, update, value);
    expect(server.getText(name).toString().slice(-2)).toBe('x' + value);
    return { value, update };
  });
  for (const order of [updates, [...updates].reverse()]) {
    const server = fork(base.doc);
    let errors = 0;
    for (const { value, update } of order) {
      try { apply(server, update, value); } catch { errors++; }
    }
    expect.soft(errors, 'rejected valid appends in order ' + order.map(item => item.value).join('')).toBe(0);
    expect.soft(server.getText(name).toString().slice(limit - 1).split('').sort().join('')).toBe('AB');
  }
});

test('an offline frame remains recoverable when a different peer retires its shot', () => {
  const { doc, shot } = fixture();
  const storyboardPeer = fork(doc);
  const frame = createFrame(storyboardPeer, scriptId, shot, { caption: 'Offline take' });
  const shotPeer = fork(doc);
  writeFields(shotPeer, scriptId, [['shotFields', shot, 'deleted', true]]);
  const updates = [storyboardPeer, shotPeer].map(peer => {
    const update = Y.encodeStateAsUpdate(peer, Y.encodeStateVector(doc));
    apply(fork(doc), update, 'editor');
    return update;
  });
  for (const order of [updates, [...updates].reverse()]) {
    const server = fork(doc);
    order.forEach(update => apply(server, update, 'editor'));
    expect(projectStoryboard(server, scriptId, source).recovery).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: frame, caption: 'Offline take' })]),
    );
  }
});
