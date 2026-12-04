import { expect, test } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { productionLimits, replaceScriptInYdoc } from '@inkwell/shared/kernel';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import {
  MAX_PRODUCTION_TEXT,
  anchorShot,
  shotSources,
  textRoot,
  writeFields,
  type ProductionText,
} from '@inkwell/shared/modules/shot-list';
import { createFrame, projectStoryboard } from '@inkwell/shared/modules/storyboard';
import { createRegistry } from '@inkwell/shared/extensions';
import type { DocumentValidator } from '../../kernel/sync/validation.js';
import { isProductionText } from '@inkwell/shared/modules/shot-list';
import { validateDocument } from '../../docValidators.js';
import { guard as shotGuard } from '../shot-list/guard.js';
import { guard as storyboardGuard } from './guard.js';

const runs = Number(process.env.FUZZ_RUNS) || 150;
const docId = 'fuzz-script';
const otherDocId = 'other-script';
const foreignDocId = 'foreign-script';
const ownedAsset = '11111111-1111-4111-8111-111111111111';
const foreignAsset = '22222222-2222-4222-8222-222222222222';

const script = parseFountain('INT. ROOM - DAY\n\nFree line.\n\nLocked line.');
const source = shotSources(script);
const [, freeLine, lockedLine] = [...source.printable.keys()];
source.lines.get(lockedLine)!.lockedBy = 'lock-holder';
const serverScript = new Y.Doc();
replaceScriptInYdoc(serverScript, script);

function makeServices() {
  const db = {
    prepare: (sql: string) => ({
      get: (...args: unknown[]) => {
        if (sql.includes('production_media')) return args[0] === ownedAsset ? { 1: 1 } : undefined;
        if (sql.includes('documents')) return (args[0] === docId || args[0] === otherDocId) ? { 1: 1 } : undefined;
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

type Scenario = 'assetId' | 'shotId' | 'foreignDoc';
type WriteKind = 'allowed' | 'forbidden' | 'invalid';

test('property: same-update chains on frameFields and storyboardFields are validated by resulting state', () => {
  const runGuard = storyboardGuard(makeServices());
  fc.assert(
    fc.property(
      fc.constantFrom<Scenario>('assetId', 'shotId', 'foreignDoc'),
      fc.boolean(),
      fc.boolean(),
      fc.array(fc.constantFrom<WriteKind>('allowed', 'forbidden', 'invalid'), { minLength: 1, maxLength: 14 }),
      (scenario, preExisting, gc, chain) => {
        const server = new Y.Doc();
        const validShotId = anchorShot(server, docId, source, [freeLine], () => false, { title: 'Valid shot' });
        const otherScriptShotId = anchorShot(server, otherDocId, source, [freeLine], () => false, { title: 'Other script shot' });
        const frameId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
        const opId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

        const mapName = scenario === 'foreignDoc' ? 'storyboardFields' : 'frameFields';
        const entryKey = scenario === 'foreignDoc'
          ? JSON.stringify([foreignDocId, foreignDocId, 'exists', opId])
          : JSON.stringify([docId, frameId, scenario, opId]);

        const valFor = (kind: WriteKind): unknown => {
          if (kind === 'invalid') return 42;
          if (scenario === 'assetId') return kind === 'allowed' ? ownedAsset : foreignAsset;
          if (scenario === 'shotId') return kind === 'allowed' ? validShotId : otherScriptShotId;
          return true;
        };

        if (preExisting) {
          server.getMap(mapName).set(entryKey, { v: valFor('allowed'), t: [1, 0], w: 'seed' });
        }
        const client = new Y.Doc({ gc });
        Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
        const sv = Y.encodeStateVector(server);

        client.transact(() => {
          chain.forEach((kind, idx) => {
            client.getMap(mapName).set(entryKey, { v: valFor(kind), t: [10 + idx, 0], w: 'attacker' });
          });
        });

        const update = Y.encodeStateAsUpdate(client, sv);
        const decoded = Y.decodeUpdate(update);
        const finalKind = chain.at(-1)!;
        const shouldReject =
          (scenario === 'foreignDoc' && (finalKind !== 'invalid' || preExisting)) ||
          (scenario !== 'foreignDoc' && finalKind === 'forbidden');

        const invoke = () => runGuard({
          name: 'project:p1',
          userId: 'editor-1',
          document: server,
          structs: decoded.structs,
          update,
        });

        if (shouldReject) expect(invoke).toThrow();
        else expect(invoke).not.toThrow();

        client.destroy();
        server.destroy();
      },
    ),
    { numRuns: runs, seed: 91731 },
  );
});

test('multi-operation same-update chain with a hidden forbidden write is rejected', () => {
  const runGuard = storyboardGuard(makeServices());
  const server = new Y.Doc();
  const validShotId = anchorShot(server, docId, source, [freeLine], () => false, { title: 'Valid shot' });
  const otherShotId = anchorShot(server, otherDocId, source, [freeLine], () => false, { title: 'Other shot' });
  const client = new Y.Doc();
  Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
  const sv = Y.encodeStateVector(server);

  // Write a forbidden foreign shotId with lower clock AND a valid shotId with higher clock in one update.
  const frameId = crypto.randomUUID();
  client.transact(() => {
    client.getMap('frameFields').set(JSON.stringify([docId, frameId, 'shotId', crypto.randomUUID()]), { v: otherShotId, t: [10, 0], w: 'u' });
    client.getMap('frameFields').set(JSON.stringify([docId, frameId, 'shotId', crypto.randomUUID()]), { v: validShotId, t: [20, 0], w: 'u' });
  });
  const update = Y.encodeStateAsUpdate(client, sv);
  expect(() => runGuard({
    name: 'project:p1', userId: 'editor-1', document: server, structs: Y.decodeUpdate(update).structs, update,
  })).toThrow('Frame shot is unavailable');

  // Same for foreign assetId hidden behind a higher-clock owned assetId.
  const client2 = new Y.Doc();
  Y.applyUpdate(client2, Y.encodeStateAsUpdate(server));
  const sv2 = Y.encodeStateVector(server);
  client2.transact(() => {
    client2.getMap('frameFields').set(JSON.stringify([docId, frameId, 'assetId', crypto.randomUUID()]), { v: foreignAsset, t: [10, 0], w: 'u' });
    client2.getMap('frameFields').set(JSON.stringify([docId, frameId, 'assetId', crypto.randomUUID()]), { v: ownedAsset, t: [20, 0], w: 'u' });
  });
  const update2 = Y.encodeStateAsUpdate(client2, sv2);
  expect(() => runGuard({
    name: 'project:p1', userId: 'editor-1', document: server, structs: Y.decodeUpdate(update2).structs, update: update2,
  })).toThrow('Image is unavailable');

  client.destroy();
  client2.destroy();
  server.destroy();
});

test('creating and editing storyboard frames on a shot covering locked lines is allowed', () => {
  const services = makeServices();
  const runShotGuard = shotGuard(services);
  const runBoardGuard = storyboardGuard(services);
  const server = new Y.Doc();
  // Lock holder creates a shot covering the locked line.
  const lockedShotId = anchorShot(server, docId, source, [lockedLine], () => false, { title: 'Locked shot' });
  const client = new Y.Doc();
  Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
  const sv = Y.encodeStateVector(server);

  // Another editor creates a frame on that shot and writes caption + owned image.
  const frameId = createFrame(client, docId, lockedShotId, { assetId: ownedAsset, caption: 'Storyboard note' });
  writeFields(client, docId, [['storyboardFields', docId, 'title', 'Act 1 Board']]);

  const update = Y.encodeStateAsUpdate(client, sv);
  const structs = Y.decodeUpdate(update).structs;
  expect(() => runShotGuard({ name: 'project:p1', userId: 'other-editor', document: server, structs, update })).not.toThrow();
  expect(() => runBoardGuard({ name: 'project:p1', userId: 'other-editor', document: server, structs, update })).not.toThrow();

  Y.applyUpdate(server, update);
  const proj = projectStoryboard(server, docId, source);
  expect(proj.title).toBe('Act 1 Board');
  expect(proj.active.map(f => f.id)).toEqual([frameId]);

  client.destroy();
  server.destroy();
});

test('property (SB15): every production Y.Text root enforces script scope, string-only content, and contribution cap', () => {
  const services = makeServices();
  const runShotGuard = shotGuard(services);
  const runBoardGuard = storyboardGuard(services);

  type TextAttack = 'valid' | 'foreignDoc' | 'embedObject' | 'embedMap' | 'asMap' | 'asArray' | 'formatted' | 'malformedKey';
  fc.assert(
    fc.property(
      fc.constantFrom<ProductionText>('shotNotes', 'shotImageAlt', 'frameCaption', 'frameAlt'),
      fc.constantFrom<TextAttack>('valid', 'foreignDoc', 'embedObject', 'embedMap', 'asMap', 'asArray', 'formatted', 'malformedKey'),
      fc.string({ minLength: 1, maxLength: 40 }),
      (kind, attack, body) => {
        const server = new Y.Doc();
        const client = new Y.Doc();
        const entityId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
        const targetDoc = attack === 'foreignDoc' ? foreignDocId : docId;
        const rootName = attack === 'malformedKey' ? `${kind}:not-a-json-key` : textRoot(kind, targetDoc, entityId);

        if (attack === 'asMap') {
          client.getMap(rootName).set('k', body);
        } else if (attack === 'asArray') {
          client.getArray(rootName).push([body]);
        } else {
          const text = client.getText(rootName);
          if (attack === 'embedObject') {
            text.insert(0, body);
            text.insertEmbed(0, { evil: true });
          } else if (attack === 'embedMap') {
            text.insert(0, body);
            text.insertEmbed(0, new Y.Map());
          } else if (attack === 'formatted') {
            text.insert(0, body, { bold: true });
          } else {
            text.insert(0, body);
          }
        }

        const update = Y.encodeStateAsUpdate(client);
        const structs = Y.decodeUpdate(update).structs;
        const invoke = () => {
          runShotGuard({ name: 'project:p1', userId: 'editor-1', document: server, structs, update });
          runBoardGuard({ name: 'project:p1', userId: 'editor-1', document: server, structs, update });
        };

        if (attack === 'valid') expect(invoke).not.toThrow();
        else expect(invoke).toThrow();

        client.destroy();
        server.destroy();
      },
    ),
    { numRuns: runs, seed: 51501 },
  );

  const registry = createRegistry<DocumentValidator>();
  registry.add('production-test', { id: 'production-test', kind: 'project', isTextRoot: isProductionText, maxTextLength: productionLimits.hardStoredNote });
  // Each production text root accepts growth past the soft limit and still repairs legacy embeds.
  for (const kind of ['shotNotes', 'shotImageAlt', 'frameCaption', 'frameAlt'] as const) {
    const server = new Y.Doc();
    const entityId = crypto.randomUUID();
    const rootName = textRoot(kind, docId, entityId);

    // Seed near the cap (valid).
    const c1 = new Y.Doc();
    c1.getText(rootName).insert(0, 'x'.repeat(MAX_PRODUCTION_TEXT - 5));
    const u1 = Y.encodeStateAsUpdate(c1);
    const s1 = Y.decodeUpdate(u1).structs;
    expect(() => {
      runShotGuard({ name: 'project:p1', userId: 'editor-1', document: server, structs: s1, update: u1 });
      runBoardGuard({ name: 'project:p1', userId: 'editor-1', document: server, structs: s1, update: u1 });
    }).not.toThrow();
    Y.applyUpdate(server, u1);

    // builder: only the new contribution counts toward the update cap.
    const c2 = new Y.Doc();
    Y.applyUpdate(c2, Y.encodeStateAsUpdate(server));
    const sv = Y.encodeStateVector(server);
    c2.getText(rootName).insert(0, '123456');
    const u2 = Y.encodeStateAsUpdate(c2, sv);
    const s2 = Y.decodeUpdate(u2).structs;
    expect(() => {
      runShotGuard({ name: 'project:p1', userId: 'editor-1', document: server, structs: s2, update: u2 });
      runBoardGuard({ name: 'project:p1', userId: 'editor-1', document: server, structs: s2, update: u2 });
    }).not.toThrow();
    Y.applyUpdate(server, u2);
    validateDocument(server, 'project', undefined, registry);
    expect(server.getText(rootName).length).toBe(MAX_PRODUCTION_TEXT + 1);

    // DocValidator cleans embeds and preserves text above the soft limit.
    const damaged = new Y.Doc();
    const dt = damaged.getText(rootName);
    dt.insert(0, 'Safe');
    dt.insertEmbed(0, { hostile: true });
    dt.insert(dt.length, 'y'.repeat(MAX_PRODUCTION_TEXT + 50));
    validateDocument(damaged, 'project', undefined, registry);
    expect(damaged.getText(rootName).length).toBe(MAX_PRODUCTION_TEXT + 54);
    expect(damaged.getText(rootName).toString().length).toBe(MAX_PRODUCTION_TEXT + 54);
    expect(damaged.getText(rootName).toString().startsWith('Safe')).toBe(true);

    c1.destroy();
    c2.destroy();
    damaged.destroy();
    server.destroy();
  }
});

test('fake shotFields entries (exists:false or non-exists fields only) never authorize frameFields.shotId', () => {
  const runGuard = storyboardGuard(makeServices());
  for (const fakeKind of ['existsFalse', 'titleOnly'] as const) {
    const server = new Y.Doc();
    const client = new Y.Doc();
    const fakeShotId = crypto.randomUUID();
    const frameId = crypto.randomUUID();
    client.transact(() => {
      writeFields(client, docId, [
        fakeKind === 'existsFalse'
          ? ['shotFields', fakeShotId, 'exists', false]
          : ['shotFields', fakeShotId, 'title', 'Fake shot'],
        ['frameFields', frameId, 'exists', true],
        ['frameFields', frameId, 'shotId', fakeShotId],
        ['frameFields', frameId, 'position', 'a0'],
      ]);
    });
    const update = Y.encodeStateAsUpdate(client);
    expect(() => runGuard({
      name: 'project:p1',
      userId: 'editor-1',
      document: server,
      structs: Y.decodeUpdate(update).structs,
      update,
    })).toThrow(/unavailable/i);
    client.destroy();
    server.destroy();
  }
});
