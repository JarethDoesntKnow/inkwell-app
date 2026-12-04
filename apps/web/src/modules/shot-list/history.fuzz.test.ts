import { expect, test } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { anchorShot, projectShots, shotSources } from '@inkwell/shared/modules/shot-list';
import { attachUpload } from './attachment.js';
import { productionText, readRegisters, writeFields } from '@inkwell/shared/modules/shot-list';
import { edit, history } from './history.js';
import { mapSelection } from './TextInput.js';

const options = { numRuns: Number(process.env.FUZZ_RUNS) || 150, seed: Number(process.env.FUZZ_SEED) || 91731 };

test('structural Undo restores local fields and text while retaining remote writes', () => {
  fc.assert(fc.property(fc.string({ minLength: 1, maxLength: 60 }), fc.string({ minLength: 1, maxLength: 60 }), (local, remote) => {
    const doc = new Y.Doc(), peer = new Y.Doc();
    const text = productionText(doc, 'shotNotes', 'd', 'shot')!;
    edit(doc, 'd', origin => writeFields(doc, 'd', [['shotFields', 'shot', 'title', local]], origin, () => text.insert(0, local)), [text]);
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
    writeFields(peer, 'd', [['shotFields', 'shot', 'size', 'WS']]);
    productionText(peer, 'shotNotes', 'd', 'shot')!.insert(local.length, remote);
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(doc)));
    history(doc, 'd').undo();
    const fields = () => readRegisters(doc, 'd').data.get('shotFields')!.get('shot')!;
    expect(fields().get('title')).toBeUndefined();
    expect(fields().get('size')).toBe('WS');
    expect(text.toString()).toBe(remote);
    history(doc, 'd').redo();
    expect(fields().get('title')).toBe(local);
    expect(text.toString()).toBe(local + remote);
    doc.destroy(); peer.destroy();
  }), options);
});

test('a remote insertion before a selection preserves the selected text', () => {
  fc.assert(fc.property(fc.string({ minLength: 1 }), fc.string({ minLength: 1 }), fc.nat(500), (value, insertion, n) => {
    const start = Math.min(value.length - 1, n), end = value.length;
    const [left, right] = mapSelection([{ retain: start }, { insert: insertion }], start, end);
    const next = value.slice(0, start) + insertion + value.slice(start);
    expect(next.slice(left, right)).toBe(value.slice(start, end));
    const remove = Math.min(start, insertion.length);
    if (remove) {
      const [from, to] = mapSelection([{ delete: remove }], start, end);
      expect(value.slice(remove).slice(from, to)).toBe(value.slice(start, end));
    }
  }), options);
});

test('upload replay, access changes and target removal publish at most one completed attachment', () => {
  fc.assert(fc.property(fc.array(fc.constantFrom('retry', 'delete', 'restore', 'revoke', 'grant', 'conflict'), { maxLength: 30 }), actions => {
    const doc = new Y.Doc();
    const script = parseFountain('INT. PLACE - DAY\n\nWindow light.');
    const source = shotSources(script);
    const shotId = anchorShot(doc, 'd', source, [[...source.printable.keys()][1]], () => false, { title: 'Shot' });
    const id = crypto.randomUUID(), assetId = crypto.randomUUID();
    let allowed = true, deleted = false, attached = false;
    for (const action of actions) {
      if (action === 'revoke' || action === 'grant') allowed = action === 'grant';
      else if (action === 'delete' || action === 'restore') {
        deleted = action === 'delete';
        writeFields(doc, 'd', [['shotFields', shotId, 'deleted', deleted]]);
      } else {
        const attempt = () => attachUpload(doc, { docId: 'd', shotId, id, assetId: action === 'retry' ? assetId : crypto.randomUUID() }, () => allowed, null);
        if (!allowed || deleted || (action === 'conflict' && attached)) expect(attempt).toThrow();
        else if (action === 'retry') { attempt(); attached = true; }
      }
      const [result] = projectShots(doc, 'd', source).shots;
      expect(result.deleted).toBe(deleted);
      expect(result.images.map(image => image.assetId)).toEqual(attached ? [assetId] : []);
    }
    doc.destroy();
  }), options);
});
