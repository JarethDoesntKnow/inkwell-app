import { describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import { replaceScriptInYdoc } from '@inkwell/shared/kernel';
import {
  MAX_PRODUCTION_TEXT,
  anchorShot,
  key,
  productionMaps,
  productionText,
  productionTextKinds,
  readRegisters,
  shotSources,
  textRoot,
  writeFields,
  type ProductionText,
} from '@inkwell/shared/modules/shot-list';
import { createFrame, projectStoryboard, setStoryboardTitle } from '@inkwell/shared/modules/storyboard';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { guard as shotGuard } from '../src/modules/shot-list/guard.js';
import { guard as storyboardGuard } from '../src/modules/storyboard/guard.js';
import type { ServerServices } from '../src/core/modules/api.js';

const projectId = 'project';
const docA = 'script-a';
const docB = 'script-b';
const deletedDoc = 'script-deleted';
const notesDoc = 'doc-notes';
const foreignDoc = 'script-foreign';
const assetOwned = '11111111-1111-4111-8111-111111111111';
const assetOwned2 = '22222222-2222-4222-8222-222222222222';
const assetForeign = '99999999-9999-4999-8999-999999999999';

const script = parseFountain('INT. ROOM - DAY\n\nThe projector comes on.\n\nLocked beat.\n\nThird beat.');
const source = shotSources(script);
const [, freeLine, lockedLine] = [...source.printable.keys()];
source.lines.get(lockedLine)!.lockedBy = 'lock-owner';

function makeServices(): ServerServices {
  return {
    db: {
      prepare: (sql: string) => ({
        get: (id: string, scope: string) => {
          if (scope !== projectId) return undefined;
          if (sql.includes('production_media')) {
            return id === assetOwned || id === assetOwned2 ? { valid: 1 } : undefined;
          }
          return id === docA || id === docB ? { valid: 1 } : undefined;
        },
      }),
    },
    readDoc: () => {
      const doc = new Y.Doc();
      replaceScriptInYdoc(doc, script);
      return doc;
    },
  } as unknown as ServerServices;
}

function validateBoth(server: Y.Doc, update: Uint8Array, userId = 'editor') {
  const services = makeServices();
  const args = {
    name: 'project:' + projectId,
    userId,
    document: server,
    structs: Y.decodeUpdate(update).structs,
    update,
  };
  shotGuard(services)(args);
  storyboardGuard(services)(args);
}

describe('S23 / SB1 / SB7 / SB15: same-update chains across all production maps and Y.Text roots', () => {
  test('both guards accept a single complete production update across all maps and text roots', () => {
    const image = crypto.randomUUID();
    const server = new Y.Doc();
    const client = new Y.Doc({ gc: false });
    try {
      let shot = '';
      let frame = '';
      client.transact(() => {
        shot = anchorShot(client, docA, source, [freeLine], () => false, { title: 'Master' });
        writeFields(client, docA, [
          ['shotImageFields', image, 'exists', true],
          ['shotImageFields', image, 'shotId', shot],
          ['shotImageFields', image, 'position', 'a0'],
          ['shotImageFields', image, 'assetId', assetOwned],
        ]);
        setStoryboardTitle(client, docA, 'Room coverage');
        frame = createFrame(client, docA, shot, { assetId: assetOwned });
        for (const name of productionMaps) {
          const map = client.getMap<Record<string, unknown>>(name);
          const firstEntry = map.entries().next().value;
          expect(firstEntry).toBeDefined();
          const [entryKey, value] = firstEntry!;
          map.set(entryKey, { ...value });
          map.set(entryKey, { ...value });
        }
        for (const [kind, id] of [
          ['shotNotes', shot], ['shotImageAlt', image], ['frameCaption', frame], ['frameAlt', frame],
        ] as const) {
          const text = productionText(client, kind, docA, id)!;
          text.insert(0, 'Light');
          text.insert(text.length, ' on screen');
          text.insert(0, 'Bright ');
        }
      });
      const update = Y.encodeStateAsUpdate(client);
      expect(() => validateBoth(server, update)).not.toThrow();
      Y.applyUpdate(server, update);
      const registers = readRegisters(server, docA, productionMaps);
      for (const map of productionMaps) expect(registers.data.get(map)?.size).toBeGreaterThan(0);
      const ids = { shotNotes: shot, shotImageAlt: image, frameCaption: frame, frameAlt: frame };
      for (const kind of productionTextKinds) {
        expect(productionText(server, kind, docA, ids[kind])?.toString()).toBe('Bright Light on screen');
      }
      expect(projectStoryboard(server, docA, source).active.map(item => item.id)).toEqual([frame]);
    } finally {
      server.destroy();
      client.destroy();
    }
  });

  test.each(productionTextKinds)('SB15: %s rejects oversized text, embeds, formatting, non-Text shared types, and out-of-scope docIds in same-update chains', (kind: ProductionText) => {
    const server = new Y.Doc();
    const shot = anchorShot(server, docA, source, [freeLine], () => false, { title: 'Master' });
    const frame = createFrame(server, docA, shot, { assetId: assetOwned });
    const entityId = kind.startsWith('frame') ? frame : shot;
    const baseState = Y.encodeStateAsUpdate(server);
    const baseVec = Y.encodeStateVector(server);

    const runWith = (mutate: (c: Y.Doc) => void) => {
      const client = new Y.Doc({ gc: false });
      try {
        Y.applyUpdate(client, baseState);
        client.transact(() => {
          setStoryboardTitle(client, docA, 'Chained title');
          mutate(client);
        });
        return Y.encodeStateAsUpdate(client, baseVec);
      } finally {
        client.destroy();
      }
    };

    try {
      const atLimit = runWith(c => {
        const t = productionText(c, kind, docA, entityId)!;
        t.insert(0, 'a'.repeat(MAX_PRODUCTION_TEXT));
      });
      expect(() => validateBoth(server, atLimit)).not.toThrow();

      const overLimit = runWith(c => {
        const t = productionText(c, kind, docA, entityId)!;
        t.insert(0, 'a'.repeat(MAX_PRODUCTION_TEXT));
        t.insert(t.length, 'b');
      });
      expect(() => validateBoth(server, overLimit)).toThrow(/maximum length/i);

      const withEmbed = runWith(c => {
        const t = productionText(c, kind, docA, entityId)!;
        t.insert(0, 'ok');
        t.insertEmbed(1, { image: 'evil' });
      });
      expect(() => validateBoth(server, withEmbed)).toThrow(/plain text only/i);

      const withFormat = runWith(c => {
        const t = productionText(c, kind, docA, entityId)!;
        t.insert(0, 'bold', { bold: true });
      });
      expect(() => validateBoth(server, withFormat)).toThrow(/plain text only/i);

      const rootName = textRoot(kind, docA, entityId);
      const asMap = runWith(c => { c.getMap(rootName).set('k', 'v'); });
      expect(() => validateBoth(server, asMap)).toThrow(/plain text only/i);

      const asArray = runWith(c => { c.getArray(rootName).insert(0, ['hello']); });
      expect(() => validateBoth(server, asArray)).toThrow(/plain text only/i);

      const asXml = runWith(c => { c.getXmlFragment(rootName).insert(0, [new Y.XmlElement('p')]); });
      expect(() => validateBoth(server, asXml)).toThrow(/plain text only/i);

      for (const badDoc of [deletedDoc, notesDoc, foreignDoc]) {
        const outOfScope = runWith(c => {
          productionText(c, kind, badDoc, entityId)!.insert(0, 'sneaky');
        });
        expect(() => validateBoth(server, outOfScope)).toThrow(/unavailable/i);
      }

      for (const badKey of [`${kind}:`, `${kind}:only-doc`, `${kind}:${docA}\0a\0b`]) {
        const malformedKey = runWith(c => { c.getText(badKey).insert(0, 'bad'); });
        expect(() => validateBoth(server, malformedKey)).toThrow(/Invalid production text key/i);
      }
    } finally {
      server.destroy();
    }
  });

  test('S23 / SB1: rejects fake-shot chains, cross-doc shotId chains, foreign assetId chains, and locked-line shot+frame chains', () => {
    const server = new Y.Doc();
    const realShotA = anchorShot(server, docA, source, [freeLine], () => false, { title: 'Real A' });
    const realShotB = anchorShot(server, docB, source, [freeLine], () => false, { title: 'Real B' });
    const existingFrame = createFrame(server, docA, realShotA, { assetId: assetOwned });
    const baseState = Y.encodeStateAsUpdate(server);
    const baseVec = Y.encodeStateVector(server);

    const build = (mutate: (c: Y.Doc) => void) => {
      const client = new Y.Doc({ gc: false });
      try {
        Y.applyUpdate(client, baseState);
        client.transact(() => mutate(client));
        return Y.encodeStateAsUpdate(client, baseVec);
      } finally {
        client.destroy();
      }
    };

    try {
      const fakeShotNoExists = build(c => {
        const fakeShot = crypto.randomUUID();
        const frameId = crypto.randomUUID();
        writeFields(c, docA, [
          ['shotFields', fakeShot, 'title', 'Fake shot'],
          ['frameFields', frameId, 'exists', true],
          ['frameFields', frameId, 'deleted', false],
          ['frameFields', frameId, 'shotId', fakeShot],
          ['frameFields', frameId, 'position', 'a0'],
        ]);
      });
      expect(() => validateBoth(server, fakeShotNoExists)).toThrow(/Frame shot is unavailable/i);

      const fakeShotRetracted = build(c => {
        const fakeShot = crypto.randomUUID();
        const frameId = crypto.randomUUID();
        const shotsMap = c.getMap('shotFields');
        shotsMap.set(key([docA, fakeShot, 'exists', crypto.randomUUID()]), { v: true, t: [100, 0], w: 'u' });
        shotsMap.set(key([docA, fakeShot, 'exists', crypto.randomUUID()]), { v: false, t: [200, 0], w: 'u' });
        writeFields(c, docA, [
          ['frameFields', frameId, 'exists', true],
          ['frameFields', frameId, 'shotId', fakeShot],
          ['frameFields', frameId, 'position', 'a0'],
        ]);
      });
      expect(() => validateBoth(server, fakeShotRetracted)).toThrow(/Frame shot is unavailable/i);

      const crossDocChained = build(c => {
        const newShotB = anchorShot(c, docB, source, [freeLine], () => false, { title: 'New B' });
        const frameId = crypto.randomUUID();
        writeFields(c, docA, [
          ['frameFields', frameId, 'exists', true],
          ['frameFields', frameId, 'shotId', newShotB],
          ['frameFields', frameId, 'position', 'a0'],
        ]);
      });
      expect(() => validateBoth(server, crossDocChained)).toThrow(/Frame shot is unavailable/i);

      const sneakyShotChain = build(c => {
        const m = c.getMap('frameFields');
        m.set(key([docA, existingFrame, 'shotId', crypto.randomUUID()]), { v: realShotB, t: [100, 0], w: 'u' });
        m.set(key([docA, existingFrame, 'shotId', crypto.randomUUID()]), { v: realShotA, t: [200, 0], w: 'u' });
      });
      expect(() => validateBoth(server, sneakyShotChain)).toThrow(/Frame shot is unavailable/i);

      const sneakyFrameAsset = build(c => {
        const m = c.getMap('frameFields');
        m.set(key([docA, existingFrame, 'assetId', crypto.randomUUID()]), { v: assetForeign, t: [100, 0], w: 'u' });
        m.set(key([docA, existingFrame, 'assetId', crypto.randomUUID()]), { v: assetOwned2, t: [200, 0], w: 'u' });
      });
      expect(() => validateBoth(server, sneakyFrameAsset)).toThrow(/Image is unavailable/i);

      const sneakyShotImageAsset = build(c => {
        const imgId = crypto.randomUUID();
        const m = c.getMap('shotImageFields');
        m.set(key([docA, imgId, 'exists', crypto.randomUUID()]), { v: true, t: [100, 0], w: 'u' });
        m.set(key([docA, imgId, 'shotId', crypto.randomUUID()]), { v: realShotA, t: [100, 0], w: 'u' });
        m.set(key([docA, imgId, 'assetId', crypto.randomUUID()]), { v: assetForeign, t: [100, 0], w: 'u' });
        m.set(key([docA, imgId, 'assetId', crypto.randomUUID()]), { v: assetOwned2, t: [200, 0], w: 'u' });
      });
      expect(() => validateBoth(server, sneakyShotImageAsset)).toThrow(/Image is unavailable/i);

      const lockedShotWithFrame = build(c => {
        const lockedShot = anchorShot(c, docA, source, [lockedLine], () => false, { title: 'Locked' });
        createFrame(c, docA, lockedShot, { assetId: assetOwned });
      });
      expect(() => validateBoth(server, lockedShotWithFrame, 'other-editor')).toThrow(/locked/i);

      for (const badDoc of [deletedDoc, notesDoc, foreignDoc]) {
        const badStoryboard = build(c => { setStoryboardTitle(c, badDoc, 'Bad'); });
        expect(() => validateBoth(server, badStoryboard)).toThrow(/unavailable/i);
        const badShot = build(c => {
          writeFields(c, badDoc, [['shotFields', crypto.randomUUID(), 'exists', true]]);
        });
        expect(() => validateBoth(server, badShot)).toThrow(/unavailable/i);
      }

      const client = new Y.Doc();
      Y.applyUpdate(client, baseState);
      const t = productionText(client, 'frameCaption', docA, existingFrame)!;
      t.insert(0, 'first ');
      const afterFirst = Y.encodeStateVector(client);
      t.insert(6, 'second');
      const gapUpdate = Y.encodeStateAsUpdate(client, afterFirst);
      expect(() => validateBoth(server, gapUpdate)).toThrow(/Incomplete collaborative update/i);
      client.destroy();
    } finally {
      server.destroy();
    }
  });
});
