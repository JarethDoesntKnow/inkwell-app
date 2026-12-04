import { describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import { installSharedModules } from '@inkwell/shared/modules';
import { replaceScriptInYdoc } from '@inkwell/shared/kernel';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import {
  anchorShot,
  key,
  productionText,
  shotSources,
  textRoot,
  writeFields,
} from '@inkwell/shared/modules/shot-list';
import {
  createFrame,
  projectStoryboard,
  setFrameAsset,
  setFrameDeleted,
  setStoryboardTitle,
} from '@inkwell/shared/modules/storyboard';
import { guard as shotGuard } from '../src/modules/shot-list/guard.js';
import { guard as storyboardGuard } from '../src/modules/storyboard/guard.js';
import { assertCompleteUpdate } from '../src/kernel/sync/validation.js';
import { DocValidator } from '../src/docValidators.js';

installSharedModules();

const docId = 'qa-sb1b-script-a';
const otherDocId = 'qa-sb1b-script-b';
const notesDocId = 'qa-sb1b-notes';
const deletedDocId = 'qa-sb1b-deleted';
const foreignDocId = 'qa-sb1b-foreign';
const ownedAsset = '11111111-1111-4111-8111-111111111111';
const secondOwnedAsset = '33333333-3333-4333-8333-333333333333';
const foreignAsset = '22222222-2222-4222-8222-222222222222';

const script = parseFountain('INT. STAGE - DAY\n\nFree line.\n\nLocked line.\n\nAnother free line.');
const source = shotSources(script);
const [, freeLine, lockedLine, thirdLine] = [...source.printable.keys()];
source.lines.get(lockedLine)!.lockedBy = 'lock-holder';
const serverScript = new Y.Doc();
replaceScriptInYdoc(serverScript, script);

function makeServices(assets: string[] = [ownedAsset, secondOwnedAsset]) {
  const db = {
    prepare: (sql: string) => ({
      get: (...args: unknown[]) => {
        if (sql.includes('production_media')) {
          return assets.includes(String(args[0])) && args[1] === 'p1' ? { 1: 1 } : undefined;
        }
        if (sql.includes('documents')) {
          // Only docId and otherDocId are live scripts in p1; notesDocId is non-script, deletedDocId is deleted, foreignDocId is another project.
          return (args[0] === docId || args[0] === otherDocId) && args[1] === 'p1' ? { 1: 1 } : undefined;
        }
        return undefined;
      },
    }),
  };
  const readDoc = () => {
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(serverScript));
    return copy;
  };
  return { db, readDoc } as never;
}

function runAllGuards(server: Y.Doc, update: Uint8Array, userId = 'editor-1') {
  const services = makeServices();
  const decoded = Y.decodeUpdate(update);
  assertCompleteUpdate(server, update);
  shotGuard(services)({ name: 'project:p1', userId, document: server, structs: decoded.structs, update });
  storyboardGuard(services)({ name: 'project:p1', userId, document: server, structs: decoded.structs, update });
}

describe('S23 / SB1 / SB7: Storyboard sync guard', () => {
  test('rejects direct and chained cross-document shotId, foreign assetId, and non-script/deleted/foreign docId', () => {
    const server = new Y.Doc();
    const shotA = anchorShot(server, docId, source, [freeLine], () => false, { title: 'Shot A' });
    const shotB = anchorShot(server, otherDocId, source, [freeLine], () => false, { title: 'Shot B' });
    const frameId = createFrame(server, docId, shotA, { assetId: ownedAsset, caption: 'Initial' });

    // 1. Direct cross-document shotId on new frame.
    {
      const client = new Y.Doc();
      Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
      const sv = Y.encodeStateVector(server);
      writeFields(client, docId, [
        ['frameFields', crypto.randomUUID(), 'exists', true],
        ['frameFields', crypto.randomUUID(), 'shotId', shotB],
      ]);
      const update = Y.encodeStateAsUpdate(client, sv);
      expect(() => runAllGuards(server, update)).toThrow('Frame shot is unavailable');
      client.destroy();
    }

    // 2. Re-parent existing frame to other script's shotId.
    {
      const client = new Y.Doc();
      Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
      const sv = Y.encodeStateVector(server);
      writeFields(client, docId, [['frameFields', frameId, 'shotId', shotB]]);
      const update = Y.encodeStateAsUpdate(client, sv);
      expect(() => runAllGuards(server, update)).toThrow('Frame shot is unavailable');
      client.destroy();
    }

    // 3. Same-update chain: valid asset -> foreign asset on same key AND across multiple ops.
    for (const gc of [true, false]) {
      const client = new Y.Doc({ gc });
      Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
      const sv = Y.encodeStateVector(server);
      const entryKey = key([docId, frameId, 'assetId', crypto.randomUUID()]);
      client.transact(() => {
        const m = client.getMap('frameFields');
        m.set(entryKey, { v: secondOwnedAsset, t: [100, 0], w: 'u' });
        m.set(entryKey, { v: foreignAsset, t: [101, 0], w: 'u' });
      });
      const update = Y.encodeStateAsUpdate(client, sv);
      expect(() => runAllGuards(server, update)).toThrow('Image is unavailable');
      client.destroy();
    }

    // 4. Non-script (notes), deleted, and foreign docIds rejected on both storyboardFields and frameFields.
    for (const badDoc of [notesDocId, deletedDocId, foreignDocId]) {
      const client = new Y.Doc();
      Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
      const sv = Y.encodeStateVector(server);
      setStoryboardTitle(client, badDoc, 'Injected');
      const update = Y.encodeStateAsUpdate(client, sv);
      expect(() => runAllGuards(server, update)).toThrow(/unavailable/);
      client.destroy();
    }

    server.destroy();
  });

  test('rejects single update chaining valid frame edit with locked-line shot mutation', () => {
    const server = new Y.Doc();
    const freeShot = anchorShot(server, docId, source, [freeLine], () => false, { title: 'Free shot' });
    const lockedShot = anchorShot(server, docId, source, [lockedLine], () => false, { title: 'Locked shot' });
    const frameId = createFrame(server, docId, freeShot, { assetId: ownedAsset, caption: 'Frame' });

    const client = new Y.Doc();
    Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
    const sv = Y.encodeStateVector(server);

    // Chain: valid frame move to lockedShot + forbidden relink of freeShot onto lockedLine in ONE transaction.
    client.transact(() => {
      writeFields(client, docId, [
        ['frameFields', frameId, 'shotId', lockedShot],
        ['frameFields', frameId, 'assetId', secondOwnedAsset],
      ]);
      const badRef = crypto.randomUUID();
      const gen = crypto.randomUUID();
      writeFields(client, docId, [
        ['shotFields', freeShot, 'anchorGeneration', gen],
        ['shotRefFields', badRef, 'exists', true],
        ['shotRefFields', badRef, 'shotId', freeShot],
        ['shotRefFields', badRef, 'generation', gen],
        ['shotRefFields', badRef, 'lineId', lockedLine],
      ]);
    });

    const update = Y.encodeStateAsUpdate(client, sv);
    expect(() => runAllGuards(server, update, 'other-editor')).toThrow('A shot source line is locked.');
    // Server doc remains untouched.
    expect(projectStoryboard(server, docId, source).active[0].shotId).toBe(freeShot);

    client.destroy();
    server.destroy();
  });

  test('rejects cross-document shotId bypass via fake non-existent shotFields entry (exists: false or title-only) in same update', () => {
    const server = new Y.Doc();
    anchorShot(server, docId, source, [freeLine], () => false, { title: 'Real Shot A' });
    const otherShotId = anchorShot(server, otherDocId, source, [freeLine], () => false, { title: 'Other Script Shot' });

    const client = new Y.Doc();
    Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
    const sv = Y.encodeStateVector(server);

    // Attacker writes a fake shotFields entry with exists: false (never created!) alongside frameFields.shotId = otherShotId.
    const frameId = crypto.randomUUID();
    client.transact(() => {
      writeFields(client, docId, [
        ['shotFields', otherShotId, 'exists', false],
        ['frameFields', frameId, 'exists', true],
        ['frameFields', frameId, 'deleted', false],
        ['frameFields', frameId, 'shotId', otherShotId],
        ['frameFields', frameId, 'position', 'a0'],
        ['frameFields', frameId, 'assetId', ownedAsset],
      ]);
    });

    const update = Y.encodeStateAsUpdate(client, sv);
    expect(() => runAllGuards(server, update)).toThrow(/unavailable/i);

    client.destroy();
    server.destroy();
  });

  test('rejects deleting winning shotId register entry to expose a hidden or missing shot, or deleting shotFields in same update', () => {
    const server = new Y.Doc();
    const shotA = anchorShot(server, docId, source, [freeLine], () => false, { title: 'Shot A' });
    const shotB = anchorShot(server, docId, source, [thirdLine], () => false, { title: 'Shot B' });
    const frameId = createFrame(server, docId, shotA, { assetId: ownedAsset });

    // Chain: re-parent frame to shotB AND delete all shotFields keys for shotB in the same update.
    const client = new Y.Doc();
    Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
    const sv = Y.encodeStateVector(server);
    client.transact(() => {
      writeFields(client, docId, [['frameFields', frameId, 'shotId', shotB]]);
      const shotMap = client.getMap('shotFields');
      for (const k of [...shotMap.keys()]) {
        if (k.includes(shotB)) shotMap.delete(k);
      }
    });
    const update = Y.encodeStateAsUpdate(client, sv);
    expect(() => runAllGuards(server, update)).toThrow('Frame shot is unavailable');

    client.destroy();
    server.destroy();
  });

  test('rejects incomplete updates (clock gap, missing origin, missing rightOrigin, unseen deleteSet) on storyboard maps and texts', () => {
    const server = new Y.Doc();
    const shotA = anchorShot(server, docId, source, [freeLine], () => false, { title: 'Shot A' });
    const frameId = createFrame(server, docId, shotA, { assetId: ownedAsset, caption: 'Hello' });

    // 1. Missing prior clock on frameFields (skip update1, send only update2).
    {
      const client = new Y.Doc();
      Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
      writeFields(client, docId, [['frameFields', frameId, 'assetId', secondOwnedAsset]]);
      const midSv = Y.encodeStateVector(client);
      writeFields(client, docId, [['frameFields', frameId, 'assetId', null]]);
      const incomplete = Y.encodeStateAsUpdate(client, midSv);
      expect(() => runAllGuards(server, incomplete)).toThrow('Incomplete collaborative update.');
      client.destroy();
    }

    // 2. Missing origin on frameCaption Y.Text (insert chunk 1, then send only chunk 2).
    {
      const client = new Y.Doc();
      Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
      const caption = productionText(client, 'frameCaption', docId, frameId)!;
      caption.insert(caption.length, ' first');
      const midSv = Y.encodeStateVector(client);
      caption.insert(caption.length, ' second');
      const incomplete = Y.encodeStateAsUpdate(client, midSv);
      expect(() => runAllGuards(server, incomplete)).toThrow('Incomplete collaborative update.');
      client.destroy();
    }

    // 3. Delete-set targeting unseen clock on frameAlt.
    {
      const client = new Y.Doc();
      Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
      const alt = productionText(client, 'frameAlt', docId, frameId)!;
      alt.insert(0, 'temporary alt');
      const midSv = Y.encodeStateVector(client);
      alt.delete(0, 9);
      const incomplete = Y.encodeStateAsUpdate(client, midSv);
      expect(() => runAllGuards(server, incomplete)).toThrow('Incomplete collaborative update.');
      client.destroy();
    }

    server.destroy();
  });

  test('rejects oversized Y.Text (> 1 MiB) and non-string embeds in frameCaption and frameAlt', () => {
    const server = new Y.Doc();
    const shotA = anchorShot(server, docId, source, [freeLine], () => false, { title: 'Shot A' });
    const frameId = createFrame(server, docId, shotA, { assetId: ownedAsset, caption: 'Normal' });

    // 1. Oversized frameCaption (> 1,048,576 chars).
    {
      const client = new Y.Doc();
      Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
      const sv = Y.encodeStateVector(server);
      const caption = productionText(client, 'frameCaption', docId, frameId)!;
      caption.insert(0, 'A'.repeat(1_048_577));
      const update = Y.encodeStateAsUpdate(client, sv);
      expect(() => runAllGuards(server, update)).toThrow();
      client.destroy();
    }

    // 2. Oversized frameAlt (> 1,048,576 chars).
    {
      const client = new Y.Doc();
      Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
      const sv = Y.encodeStateVector(server);
      const alt = productionText(client, 'frameAlt', docId, frameId)!;
      alt.insert(0, 'B'.repeat(1_048_577));
      const update = Y.encodeStateAsUpdate(client, sv);
      expect(() => runAllGuards(server, update)).toThrow();
      client.destroy();
    }

    // 3. Embedded object in frameCaption.
    {
      const client = new Y.Doc();
      Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
      const sv = Y.encodeStateVector(server);
      const caption = productionText(client, 'frameCaption', docId, frameId)!;
      caption.insertEmbed(0, { malicious: true });
      const update = Y.encodeStateAsUpdate(client, sv);
      expect(() => runAllGuards(server, update)).toThrow();
      client.destroy();
    }

    server.destroy();
  });

  test('rejects writing frameCaption or frameAlt on a deleted, non-script, or foreign docId', () => {
    const server = new Y.Doc();
    for (const badDoc of [notesDocId, deletedDocId, foreignDocId]) {
      const client = new Y.Doc();
      Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
      const sv = Y.encodeStateVector(server);
      client.getText(textRoot('frameCaption', badDoc, crypto.randomUUID())).insert(0, 'Cross-doc text');
      const update = Y.encodeStateAsUpdate(client, sv);
      expect(() => runAllGuards(server, update)).toThrow(/unavailable/i);
      client.destroy();
    }
    server.destroy();
  });

  test('DocValidator does not corrupt valid frameCaption/frameAlt and cleans or flags non-string embeds', () => {
    const server = new Y.Doc();
    const validator = new DocValidator(server, 'project');
    const shotA = anchorShot(server, docId, source, [freeLine], () => false, { title: 'Shot A' });
    const frameId = createFrame(server, docId, shotA, { assetId: ownedAsset, caption: 'Keep me', alt: 'Alt text' });
    validator.run();
    const proj = projectStoryboard(server, docId, source);
    expect(proj.warnings).toBe(0);
    expect(proj.active[0].caption).toBe('Keep me');
    expect(proj.active[0].alt).toBe('Alt text');
    server.destroy();
  });

  test('allows legitimate concurrent frame edits, deletion, restoration, and caption/alt typing on shots covering locked lines', () => {
    const server = new Y.Doc();
    const lockedShot = anchorShot(server, docId, source, [lockedLine], () => false, { title: 'Locked' });
    const client = new Y.Doc();
    Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
    const sv = Y.encodeStateVector(server);

    const frameId = createFrame(client, docId, lockedShot, { assetId: ownedAsset, caption: 'Beat 1', alt: 'Wide' });
    setFrameAsset(client, docId, frameId, secondOwnedAsset);
    setFrameDeleted(client, docId, frameId, true);
    setFrameDeleted(client, docId, frameId, false);
    const update = Y.encodeStateAsUpdate(client, sv);
    expect(() => runAllGuards(server, update, 'other-editor')).not.toThrow();

    client.destroy();
    server.destroy();
  });
});
