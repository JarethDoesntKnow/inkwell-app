import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { readRegisters, writeFields } from '@inkwell/shared/modules/shot-list';
import { createFrame } from '@inkwell/shared/modules/storyboard';
import { guard as storyboardGuard } from '../src/modules/storyboard/guard.js';
import type { ServerServices } from '../src/core/modules/api.js';

test('a frame written offline can reference a shot retired by another peer', () => {
  const guard = storyboardGuard({ db: { prepare: () => ({ get: () => 1 }) } } as unknown as ServerServices);
  const authored = new Y.Doc(), retired = new Y.Doc(), server = new Y.Doc();
  try {
    const docId = 'script', shotId = crypto.randomUUID();
    writeFields(authored, docId, [['shotFields', shotId, 'exists', true]]);
    const baseline = Y.encodeStateAsUpdate(authored), vector = Y.encodeStateVector(authored);
    Y.applyUpdate(retired, baseline);
    Y.applyUpdate(server, baseline);
    const frameId = createFrame(authored, docId, shotId, { caption: 'Offline frame' });
    writeFields(retired, docId, [['shotFields', shotId, 'exists', false]]);
    const sync = (peer: Y.Doc) => {
      const update = Y.encodeStateAsUpdate(peer, vector);
      guard({ name: 'project:p', userId: 'editor', document: server, update, structs: Y.decodeUpdate(update).structs });
      Y.applyUpdate(server, update);
    };
    sync(retired);
    sync(authored);
    expect(readRegisters(server, docId, ['frameFields']).data.get('frameFields')?.get(frameId)?.get('shotId')).toBe(shotId);
  } finally {
    for (const doc of [authored, retired, server]) doc.destroy();
  }
});
