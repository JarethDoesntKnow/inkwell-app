import { describe, expect, test } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { collectCarried, extractCarried, mkLine, restoreCarried } from '@inkwell/shared/kernel';
import { importFile, parseFountain, writeFdx } from '@inkwell/shared/modules/transfer';
import { anchorShot, collectShots, key, parseKey, parseShots, positionBetween, productionText, projectShots,
  publicShots, restoreShots, reviewShot, shotMaps, shotSources, shotsCsv, writeFields } from '@inkwell/shared/modules/shot-list';

// FUZZ_RUNS=1000 verification seeds: 91731, 1028467, 4109473, 8675309.
const check = <T extends unknown[]>(property: fc.IProperty<T>) => fc.assert(property, {
  numRuns: Number(process.env.FUZZ_RUNS) || 150,
  seed: process.env.FUZZ_SEED ? Number(process.env.FUZZ_SEED) : 91731,
});
const id = fc.oneof(fc.string({ minLength: 1, maxLength: 120 }), fc.constantFrom('|', '%5C', '雪', '__proto__', 'constructor', 'a:b'));
function fixture() {
  const script = parseFountain('INT. TEST ROOM - DAY\n\nSame words.\n\nSame words.');
  const source = shotSources(script);
  const lines = [...source.printable.keys()].slice(1);
  return { script, source, lines };
}
const get = (doc: Y.Doc, docId = 'd', source = fixture().source) => projectShots(doc, docId, source).shots;
function clone(doc: Y.Doc) {
  const result = new Y.Doc();
  Y.applyUpdate(result, Y.encodeStateAsUpdate(doc));
  return result;
}

describe('shot production invariants', () => {
  test('key parts round-trip without cross-script reads', () => check(fc.property(id, id, id, id, (scope, entity, a, b) => {
    expect(parseKey(key([scope, entity, a, b]), 4)).toEqual([scope, entity, a, b]);
    const doc = new Y.Doc();
    writeFields(doc, scope, [['shotFields', entity, 'title', 'mine']]);
    expect(get(doc, scope)[0].title).toBe('mine');
    expect(get(doc, scope === 'other' ? 'third' : 'other')).toEqual([]);
    doc.destroy();
  })));

  test('only the actual line identity resolves and reviews compare their displayed version', () => check(fc.property(fc.string({ minLength: 1, maxLength: 80 }), fc.boolean(), (suffix, edit) => {
    const { script, source, lines } = fixture();
    const doc = new Y.Doc();
    const shotId = anchorShot(doc, 'd', source, [lines[0]], () => false, { title: 'Shot' });
    const original = get(doc, 'd', source)[0];
    const absent = { ...script, blocks: script.blocks.filter(block => block.id !== lines[0]) };
    const absentSources = shotSources(absent);
    expect(get(doc, 'd', absentSources)[0]).toMatchObject({ id: shotId, unresolved: true, active: false });
    reviewShot(doc, 'd', original, absentSources);
    expect(get(doc, 'd', absentSources)[0].unresolved).toBe(true);
    expect(get(doc, 'd', source)[0].flags).toContain('line-restored');
    const changed = structuredClone(script);
    const line = changed.blocks.find(block => block.id === lines[0]);
    if (line?.kind === 'line') line.runs = [{ text: edit ? 'changed ' + suffix : '  Same  words.  ' }];
    reviewShot(doc, 'd', original, source);
    expect(get(doc, 'd', shotSources(changed))[0].flags.includes('line-edited')).toBe(edit);
    doc.destroy();
  })));

  test('generated script transitions keep identity, recovery and normalized comparisons', () => check(fc.property(
    fc.array(fc.constantFrom('whitespace', 'note', 'strike', 'edit', 'swap', 'remove', 'restore', 'omit', 'cut', 'renumber'), { minLength: 1, maxLength: 12 }),
    actions => {
      const { script, source, lines } = fixture();
      const doc = new Y.Doc();
      const shotId = anchorShot(doc, 'd', source, [lines[0]], () => false, { title: 'Keep me' });
      productionText(doc, 'shotNotes', 'd', shotId)!.insert(0, 'Retained notes');
      const model = { present: true, edited: false, swapped: false, omitted: false, cut: false, renumbered: false };
      let current = structuredClone(script);
      const head = current.blocks[0];
      const original = structuredClone(current.blocks.find(block => block.id === lines[0])!);
      for (const action of actions) {
        if (head.kind !== 'line' || original.kind !== 'line') throw new Error('Expected a line fixture');
        const first = current.blocks.find(block => block.id === lines[0]);
        const last = current.blocks.findIndex(block => block.id === lines[1]);
        switch (action) {
          case 'note':
            current.blocks.splice(1, 0, mkLine('note', 'Unprinted note', crypto.randomUUID()));
            break;
          case 'strike':
            if (first?.kind === 'line') first.runs.push({ text: ' struck draft', del: true });
            break;
          case 'whitespace':
            if (first?.kind === 'line') first.runs = [{ text: model.edited ? '  Other  words. ' : ' Same   words. ' }];
            break;
          case 'edit':
            if (first?.kind === 'line') { first.runs = [{ text: 'Other words.' }]; model.edited = true; }
            break;
          case 'swap':
            if (first) {
              const at = current.blocks.indexOf(first);
              [current.blocks[at], current.blocks[last]] = [current.blocks[last], first];
              model.swapped = !model.swapped;
            }
            break;
          case 'remove':
            current = { ...current, blocks: current.blocks.filter(block => block.id !== lines[0]) };
            model.present = false;
            break;
          case 'restore':
            if (!first) {
              current.blocks.splice(last, 0, structuredClone(original));
              model.present = true; model.edited = false; model.swapped = false;
            }
            break;
          case 'omit':
            model.omitted = !model.omitted;
            head.omitted = model.omitted;
            break;
          case 'cut':
            model.cut = !model.cut;
            for (const run of head.runs) run.del = model.cut;
            break;
          case 'renumber':
            model.renumbered = !model.renumbered;
            head.sceneNumber = model.renumbered ? '12A' : undefined;
            current.meta.sceneNumbers = { show: current.meta.sceneNumbers?.show ?? true, locked: model.renumbered };
            break;
        }
        const [shot] = get(doc, 'd', shotSources(current));
        expect(shot).toMatchObject({ id: shotId, title: 'Keep me', notes: 'Retained notes',
          refs: [{ lineId: lines[0] }], unresolved: !model.present,
          active: model.present && !model.cut && !model.omitted });
        expect(shot.flags.includes('line-edited')).toBe(model.present && model.edited);
        expect(shot.flags.includes('line-deleted')).toBe(!model.present);
        // The line's ordinal can only move when a printable line passes it or its heading stops printing.
        if (model.present && !model.cut) expect(shot.flags.includes('line-moved')).toBe(model.swapped);
      }
      doc.destroy();
    },
  )));

  test('partitions converge under duplicate reversed deliveries while preserving independent writes and notes', () => check(fc.property(fc.string({ maxLength: 20 }), fc.boolean(), (title, reverse) => {
    const { source, lines } = fixture();
    const base = new Y.Doc();
    const shot = anchorShot(base, 'd', source, [lines[0]], () => false, { title: 'initial' });
    const a = clone(base), b = clone(base), c = clone(base);
    writeFields(a, 'd', [['shotFields', shot, 'title', title], ['shotFields', shot, 'size', 'CU']]);
    writeFields(b, 'd', [['shotFields', shot, 'deleted', true], ['shotFields', shot, 'size', 'WS']]);
    anchorShot(c, 'd', source, [lines[1]], () => false, { shotId: shot });
    reviewShot(a, 'd', get(a, 'd', source)[0], source);
    for (const [doc, text] of [[a, 'a'], [b, 'b'], [c, 'c']] as const) productionText(doc, 'shotNotes', 'd', shot)!.insert(0, text);
    const updates = [a, b, c].map(doc => Y.encodeStateAsUpdate(doc, Y.encodeStateVector(base)));
    const replicas = [clone(base), clone(base)];
    for (const [index, copy] of replicas.entries()) for (const update of (Boolean(index) === reverse ? updates : [...updates].reverse())) {
      Y.applyUpdate(copy, update);
      Y.applyUpdate(copy, update);
    }
    const [first, second] = replicas.map(doc => get(doc, 'd', source));
    expect(first).toEqual(second);
    expect(first[0]).toMatchObject({ title, deleted: true, active: false });
    expect(first[0].notes.split('').sort().join('')).toBe('abc');
    expect(first[0].refs.map(ref => ref.lineId)).toEqual([lines[1]]);
    expect(first[0].flags).toEqual([]);
    for (const doc of [base, a, b, c, ...replicas]) doc.destroy();
  })));

  test('colliding positions sort by stable ID and failed bounds leave state unchanged', () => check(fc.property(fc.integer({ min: 2, max: 12 }), count => {
    const { source, lines } = fixture();
    const doc = new Y.Doc();
    const ids = Array.from({ length: count }, () => anchorShot(doc, 'd', source, [lines[0]], () => false, { title: '' }));
    writeFields(doc, 'd', ids.map(id => ['shotFields', id, 'position', 'a0']));
    expect(get(doc, 'd', source).map(shot => shot.id)).toEqual(ids.sort());
    expect(() => positionBetween('a0', 'a0')).toThrow();
    expect(() => writeFields(doc, 'd', [['shotFields', ids[0], 'position', 'a0' + 'z'.repeat(256)]])).toThrow();
    expect(get(doc, 'd', source).map(shot => shot.position)).toEqual(ids.map(() => 'a0'));
    doc.destroy();
  })));

  test('hostile operation values and wrong shared types stay outside projections', () => check(fc.property(fc.jsonValue(), fc.double(), (json, clock) => {
    const { source, lines } = fixture();
    const doc = new Y.Doc();
    const shotId = anchorShot(doc, 'd', source, [lines[0]], () => false, { title: 'Verified title' });
    for (const name of shotMaps) {
      const map = doc.getMap(name);
      map.set('broken', json);
      map.set(key(['d', shotId, 'title', 'bad clock']), { v: json, t: [clock, -1], w: 'bad' });
      map.set(key(['d', shotId, 'title', 'nested type']), new Y.Map());
    }
    doc.getArray('shotNotes:' + key(['d', shotId])).push([json]);
    const result = projectShots(doc, 'd', source);
    expect(() => projectShots(new Y.Doc(), 'd', null)).not.toThrow();
    expect(result.warnings).toBeGreaterThan(0);
    expect(publicShots(result.shots, 'script').shots[0].title).toBe('Verified title');
    expect(shotsCsv(result.shots, 'script')).toContain('Verified title');
    doc.destroy();
  })));

  test('portable copy preserves review, notes and recovery while retaining target shots', () => check(fc.property(fc.string({ maxLength: 60 }), fc.boolean(), (notes, deleted) => {
    const { script, source, lines } = fixture();
    const doc = new Y.Doc(), target = new Y.Doc();
    const original = anchorShot(doc, 'source', source, [lines[0]], () => false, { title: 'Source' });
    writeFields(doc, 'source', [['shotFields', original, 'deleted', deleted]]);
    if (notes) productionText(doc, 'shotNotes', 'source', original)!.insert(0, notes);
    const existing = anchorShot(target, 'target', source, [lines[1]], () => false, { title: 'Target' });
    const snapshot = collectShots({ project: doc, docId: 'source', script }, false)!;
    restoreShots({ project: target, docId: 'target', script }, parseShots(JSON.parse(JSON.stringify(snapshot))), 'merge');
    const copy = get(target, 'target', source).find(shot => shot.id !== existing)!;
    expect(copy).toMatchObject({ title: 'Source', notes, deleted, flags: [], refs: [{ lineId: lines[0] }] });
    expect(copy.id).not.toBe(original);
    expect(get(target, 'target', source).find(shot => shot.id === existing)?.title).toBe('Target');
    expect(() => parseShots({ ...snapshot, records: [...snapshot.records, snapshot.records[0]] })).toThrow();
    doc.destroy(); target.destroy();
  })));

  test('Final Draft maps same-text lines by their carried identity and keeps absent lines unresolved', () => check(fc.property(fc.boolean(), deleted => {
    const { script, source, lines } = fixture();
    const doc = new Y.Doc(), target = new Y.Doc();
    anchorShot(doc, 'source', source, [lines[0]], () => false, { title: 'First' });
    anchorShot(doc, 'source', source, [lines[1]], () => false, { title: 'Second' });
    const input = deleted ? { ...script, blocks: script.blocks.filter(block => block.id !== lines[0]) } : script;
    const file = writeFdx(collectCarried({ project: doc, docId: 'source', script: input }));
    const imported = importFile('script.fdx', new TextEncoder().encode(file));
    const values = extractCarried(imported);
    restoreCarried({ project: target, docId: 'd', script: imported }, values);
    const newSources = shotSources(imported);
    const first = get(target, 'd', newSources).find(shot => shot.title === 'First')!;
    const second = get(target, 'd', newSources).find(shot => shot.title === 'Second')!;
    expect(first.unresolved).toBe(deleted);
    expect(second.unresolved).toBe(false);
    expect(first.refs[0].lineId).not.toBe(second.refs[0].lineId);
    expect(second.refs[0].lineId).toBe([...newSources.printable.keys()].at(-1));
    doc.destroy(); target.destroy();
  })));

  test('active output keeps zero distinct and neutralizes formula prefixes', () => check(fc.property(fc.constantFrom('=', '+', '-', '@', '\t='), fc.boolean(), (prefix, hide) => {
    const { source, lines } = fixture();
    const doc = new Y.Doc();
    const a = anchorShot(doc, 'd', source, [lines[0]], () => false, { title: prefix + 'SUM(A1)' });
    anchorShot(doc, 'd', source, [lines[1]], () => false, { title: 'Unknown' });
    writeFields(doc, 'd', [['shotFields', a, 'estimatedMinutes', 0], ['shotFields', a, 'deleted', hide]]);
    const shots = get(doc, 'd', source), share = publicShots(shots, prefix + 'Script');
    expect(share.unknown).toBe(1);
    expect(share.minutes).toBe(0);
    expect(share.shots.length).toBe(hide ? 1 : 2);
    const csv = shotsCsv(shots.filter(shot => shot.active), prefix + 'Script');
    expect(csv).toContain("'" + prefix + 'Script');
    if (!hide) expect(csv).toContain("'" + prefix + 'SUM(A1)');
    doc.destroy();
  })));

  test('every CSV string column is safe to open in a spreadsheet', () => check(fc.property(
    fc.constantFrom('=', '+', '-', '@', '\t', '\r'),
    fc.string({ maxLength: 120 }),
    (prefix, tail) => {
      const doc = new Y.Doc();
      const { source, lines } = fixture();
      anchorShot(doc, 'd', source, [lines[0]], () => false, { title: 'Shot' });
      const ordinary = get(doc, 'd', source)[0];
      const formula = prefix + 'PAYLOAD ' + tail.replace(/[\r\n",]/g, '');
      const row = { ...ordinary, id: formula, title: formula, label: formula, size: formula,
        angle: formula, movement: formula, equipment: Array.from({ length: 4 }, () => formula),
        notes: formula, flags: [formula], scene: { ...ordinary.scene!, number: formula, heading: formula } };
      const csv = shotsCsv([row], formula);
      const entries = csv.slice(csv.indexOf('\r\n') + 2, -2).split(',');
      expect(entries).toHaveLength(18);
      const decoded = entries.map(cell => cell.startsWith('"') ? cell.slice(1, -1).replaceAll('""', '"') : cell);
      expect(decoded.filter(value => value === "'" + formula)).toHaveLength(15);
      expect(decoded[9]).toBe('');
      expect(decoded[14]).toBe('');
      expect(decoded[17]).toBe('0');
      doc.destroy();
    },
  )));

  test('public asset reachability depends on active attachment and active shot', () => check(fc.property(fc.boolean(), fc.boolean(), (deleted, detached) => {
    const doc = new Y.Doc();
    const { source, lines } = fixture();
    const shot = anchorShot(doc, 'd', source, [lines[0]], () => false, { title: 'Shot' });
    const image = crypto.randomUUID(), asset = crypto.randomUUID();
    writeFields(doc, 'd', [
      ['shotFields', shot, 'deleted', deleted], ['shotImageFields', image, 'exists', true],
      ['shotImageFields', image, 'shotId', shot], ['shotImageFields', image, 'position', 'a0'],
      ['shotImageFields', image, 'assetId', asset], ['shotImageFields', image, 'deleted', detached],
    ]);
    const published = publicShots(get(doc, 'd', source), 'script').shots.flatMap(shot => shot.images);
    expect(published.map(image => image.assetId)).toEqual(deleted || detached ? [] : [asset]);
    doc.destroy();
  })));
});
