import { describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import { BREAKDOWN_MAP, MAX_NOTE, addManualItem, categoryOf, computeBreakdown, describeSceneChanges, ensureEntity, entityNodeId, manualItemsOf, moveSceneRecord, notesOf, applyTextDiff, sceneIdsInOrder, replaceProduction, collectProduction, withProduction, takeProduction, restoreProduction, readProduction, readSceneRecords, remapBreakdownDocs, removeManualItem, removeSceneRecord, sceneChanges, sceneItems, sceneSnapshots, setSceneNotes, setSceneSnapshot, tagElement, textHash, writeBreakdownCsv, writeBreakdownHtml, writeElementsCsv } from '@inkwell/shared/modules/breakdown';
import { parseFountain, parseJson, writeJson } from '@inkwell/shared/modules/transfer';
import { parseFdx, importFile, SAFE_ID, writeFdx } from '@inkwell/shared/modules/transfer';
import { setTagDef, removeTagDef } from '@inkwell/shared/modules/tagging-filters';
import { writeMeta, replaceScriptInYdoc, readMeta } from '@inkwell/shared/kernel';
import { sceneList } from '@inkwell/shared/modules/pagination';
import { seqIds, type Line, type ScriptDoc } from '@inkwell/shared/kernel';

const SCRIPT = `INT. KITCHEN - NIGHT

Maya grabs a red umbrella.

MAYA
Where are the keys?

EXT. STREET - DAY

A police car speeds past.

INT. GARAGE - NIGHT

Jonas waits.
`;

const doc = (text = SCRIPT) => parseFountain(text, { genId: seqIds() });
const snaps = (d: ScriptDoc) => sceneSnapshots(d, sceneList(d));
const ids = (d: ScriptDoc) => sceneList(d).map((s) => s.id);
const line = (d: ScriptDoc, text: string) => (d.blocks as Line[]).find((l) => l.runs.map((r) => r.text).join('').includes(text))!;

describe('scene references: flagging script changes', () => {
  test('an unchanged script reports no changes, whatever the hash input order', () => {
    const d = doc();
    const a = snaps(d);
    const b = snaps(doc());
    for (const id of ids(d)) expect(sceneChanges(a.get(id), b.get(id))).toEqual([]);
    expect(textHash('abc')).toBe(textHash('abc'));
    expect(textHash('abc')).not.toBe(textHash('abd'));
    expect(textHash('')).toBe(textHash(''));
  });
  test('editing a scene flags only that scene', () => {
    const d = doc();
    const before = snaps(d);
    line(d, 'police car').runs = [{ text: 'A fire engine speeds past.' }];
    const after = snaps(d);
    const [s1, s2, s3] = ids(d);
    expect(sceneChanges(before.get(s1), after.get(s1))).toEqual([]);
    expect(sceneChanges(before.get(s2), after.get(s2))).toEqual(['content']);
    expect(sceneChanges(before.get(s3), after.get(s3))).toEqual([]);
  });
  test('white space, writers’ notes and struck revision text do not flag a scene; a type change does', () => {
    const d = doc();
    const before = snaps(d);
    const l = line(d, 'police car');
    l.runs = [{ text: '  A police   car speeds past. ' }, { text: 'gone', del: true }];
    d.blocks.splice(d.blocks.indexOf(l) + 1, 0, { kind: 'line', id: 'n1', type: 'note', runs: [{ text: 'check with stunts' }] });
    const s2 = ids(d)[1];
    expect(sceneChanges(before.get(s2), snaps(d).get(s2))).toEqual([]);
    l.type = 'dialogue';
    expect(sceneChanges(before.get(s2), snaps(d).get(s2))).toEqual(['content']);
  });
  test('a heading edit and a renumbering are told apart', () => {
    const d = doc();
    const before = snaps(d);
    const [s1, s2, s3] = ids(d);
    (d.blocks.find((b) => b.id === s2) as Line).runs = [{ text: 'EXT. HARBOUR - DAY' }];
    let after = snaps(d);
    expect(sceneChanges(before.get(s2), after.get(s2))).toEqual(['heading']);
    expect(describeSceneChanges(['heading'], before.get(s2), after.get(s2))).toContain('EXT. HARBOUR - DAY');
    // a new scene in front renumbers everything after it
    d.blocks.unshift({ kind: 'line', id: 'new', type: 'scene', runs: [{ text: 'INT. HALL - DAY' }] }, { kind: 'line', id: 'new2', type: 'action', runs: [{ text: 'Empty.' }] });
    after = snaps(d);
    expect(sceneChanges(before.get(s1), after.get(s1))).toEqual(['renumbered']);
    expect(sceneChanges(before.get(s3), after.get(s3))).toEqual(['renumbered']);
    expect(describeSceneChanges(['renumbered'], before.get(s3), after.get(s3))).toBe('Scene renumbered from 3 to 4.');
    expect(sceneChanges(before.get(s2), after.get(s2))).toEqual(['renumbered', 'heading']);
  });
  test('a deleted scene and an omitted scene are flagged as such', () => {
    const d = doc();
    const before = snaps(d);
    const [s1, s2] = ids(d);
    (d.blocks.find((b) => b.id === s2) as Line).omitted = true;
    let after = snaps(d);
    expect(sceneChanges(before.get(s2), after.get(s2))).toEqual(['omitted']);
    // reviewed while omitted: quiet until it comes back changed
    expect(sceneChanges(after.get(s2), after.get(s2))).toEqual([]);
    d.blocks = d.blocks.filter((b) => b.id !== s1);
    after = snaps(d);
    expect(after.has(s1)).toBe(false);
    expect(sceneChanges(before.get(s1), after.get(s1))).toEqual(['deleted']);
    expect(describeSceneChanges(['deleted'], before.get(s1), undefined)).toBe('Scene 1 was deleted from the script.');
  });
  test('a scene that comes back after being reviewed as omitted is flagged as restored', () => {
    const d = doc();
    const [, s2] = ids(d);
    const h = d.blocks.find((b) => b.id === s2) as Line;
    h.omitted = true;
    const reviewed = snaps(d).get(s2)!;
    expect(reviewed.omitted).toBe(true);
    h.omitted = false;
    const back = snaps(d).get(s2)!;
    expect(sceneChanges(reviewed, back)).toEqual(['restored']);
    expect(describeSceneChanges(['restored'], reviewed, back)).toBe('Scene restored to the script after it was omitted.');
    line(d, 'police car').runs = [{ text: 'Nothing.' }];
    expect(sceneChanges(reviewed, snaps(d).get(s2))).toEqual(['restored', 'content']);
  });
  test('a scene that was never reviewed is not flagged', () => {
    const d = doc();
    expect(sceneChanges(undefined, snaps(d).get(ids(d)[0]))).toEqual([]);
    expect(describeSceneChanges([])).toBe('');
  });
});

describe('breakdown: manual items, notes, element tags', () => {
  test('hand-added elements join the sheet and the element list; unknown scenes and blank names are ignored', () => {
    const d = doc();
    const [s1, s2] = ids(d);
    const b = computeBreakdown(d, undefined, {
      manual: { [s1]: [{ category: 'props', name: '  Fire   extinguisher ' }, { category: 'Costume', name: 'Raincoat' }, { category: 'props', name: '   ' }], [s2]: [{ category: 'props', name: 'fire extinguisher' }], missing: [{ category: 'props', name: 'Ghost' }] },
      notes: { [s1]: ' Wet floor. ', [s2]: '   ' },
    });
    expect(b.scenes[0].items.props.map((i) => [i.name, i.count, i.manual])).toEqual([['Fire extinguisher', 0, true]]);
    expect(b.scenes[0].items.wardrobe[0].name).toBe('Raincoat');
    expect(b.scenes[0].notes).toBe('Wet floor.');
    expect(b.scenes[1].notes).toBeUndefined();
    const ext = b.elements.find((e) => e.key === 'props:fire extinguisher')!;
    expect(ext.scenes).toEqual(['1', '2']);
    expect(b.elements.some((e) => e.name === 'Ghost')).toBe(false);
  });
  test('an element that is both tagged and added by hand is listed once', () => {
    const d = doc();
    d.meta.tags = [{ id: 't1', name: 'Red umbrella', color: '#a371f7', category: 'Props', element: true }];
    line(d, 'red umbrella').runs = [{ text: 'Maya grabs a ' }, { text: 'red umbrella', tags: ['t1'] }, { text: '.' }];
    const [s1] = ids(d);
    const items = sceneItems(d, { manual: { [s1]: [{ category: 'props', name: 'RED UMBRELLA' }] } }).get(s1)!;
    expect(items.props).toHaveLength(1);
    expect(items.props[0]).toMatchObject({ name: 'Red umbrella', count: 1, manual: true, tagId: 't1' });
  });
  test('element tags are named by their definition; legacy cast tags by the tagged text', () => {
    expect(tagElement({ id: 'a', name: 'Grandpa', color: '', category: 'Cast', element: true }, 'the old man')).toEqual({ category: 'cast', name: 'GRANDPA' });
    expect(tagElement({ id: 'a', name: 'Leads', color: '', category: 'Cast' }, 'Maya (V.O.)')).toEqual({ category: 'cast', name: 'MAYA' });
    expect(tagElement({ id: 'a', name: 'the docks', color: '', category: 'Locations', element: true }, 'x')).toEqual({ category: 'locations', name: 'THE DOCKS' });
    expect(categoryOf('Locations')).toBe('locations');
    expect(categoryOf('Vehicle')).toBe('vehicles');
  });
  test('a cast tag links text to an existing character without a second cast entry', () => {
    const d = doc();
    d.meta.tags = [{ id: 't1', name: 'MAYA', color: '', category: 'Cast', element: true }];
    line(d, 'red umbrella').runs = [{ text: 'Maya', tags: ['t1'] }, { text: ' grabs a red umbrella.' }];
    const cast = computeBreakdown(d).scenes[0].items.cast;
    expect(cast.map((c) => c.name)).toEqual(['MAYA']);
    expect(cast[0]).toMatchObject({ speaking: true, count: 2 });
  });
  test('exports: notes column only when used, formula cells are neutralised, HTML is escaped', () => {
    const d = doc();
    const [s1, s2] = ids(d);
    expect(writeBreakdownCsv(d).split('\n')[0]).not.toContain('Notes');
    const b = computeBreakdown(d, undefined, { manual: { [s2]: [{ category: 'props', name: '=1+1' }], [s1]: [{ category: 'props', name: '=HYPERLINK("http://x","y")' }, { category: 'props', name: '<img src=x onerror=alert(1)>' }] }, notes: { [s1]: 'Line one\n<b>two</b>' } });
    const csv = writeBreakdownCsv(d, b);
    expect(csv.split('\n')[0].endsWith(',Notes')).toBe(true);
    // a cell that would start with a formula is turned into text
    expect(csv).toContain(`,'=1+1,`);
    expect(csv).not.toMatch(/(^|,)"?=/m);
    expect(writeElementsCsv(d, {}, b)).toContain(`"'=HYPERLINK(""http://x"",""y"")"`);
    const html = writeBreakdownHtml(d, {}, b);
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('Line one<br>&lt;b&gt;two&lt;/b&gt;');
  });
  test('a script without scenes has an empty breakdown', () => {
    const d = doc('Just a loose line.\n');
    const b = computeBreakdown(d, undefined, { manual: { x: [{ category: 'props', name: 'A' }] } });
    expect(b.scenes).toEqual([]);
    expect(b.elements).toEqual([]);
    expect(writeBreakdownCsv(d, b).trim().split('\n')).toHaveLength(1);
  });
});

describe('breakdown store in the project document', () => {
  test('items, notes and snapshots are stored per scene and read back', () => {
    const y = new Y.Doc();
    expect(addManualItem(y, 'd1', 's1', { category: 'Props', name: ' Fire  extinguisher ' })).toBe('props:fire extinguisher');
    expect(addManualItem(y, 'd1', 's1', { category: 'props', name: 'FIRE EXTINGUISHER' })).toBe('props:fire extinguisher');
    expect(addManualItem(y, 'd1', 's1', { category: 'props', name: '   ' })).toBeNull();
    addManualItem(y, 'd1', 's2', { category: 'cast', name: 'grandpa' });
    addManualItem(y, 'd2', 's1', { category: 'vfx', name: 'Rain' });
    setSceneNotes(y, 'd1', 's1', 'Careful');
    setSceneSnapshot(y, 'd1', 's1', { number: '1', heading: 'INT. A', hash: 'h' });
    const r = readSceneRecords(y, 'd1');
    expect(Object.keys(r).sort()).toEqual(['s1', 's2']);
    expect(r.s1).toEqual({ items: [{ category: 'props', name: 'Fire extinguisher' }], notes: 'Careful', snapshot: { number: '1', heading: 'INT. A', hash: 'h' } });
    expect(r.s2.items).toEqual([{ category: 'cast', name: 'GRANDPA' }]);
    expect(manualItemsOf(r).s2).toHaveLength(1);
    expect(notesOf(r)).toEqual({ s1: 'Careful' });
    removeManualItem(y, 'd1', 's1', 'props:fire extinguisher');
    setSceneNotes(y, 'd1', 's1', '  ');
    setSceneSnapshot(y, 'd1', 's1', null);
    expect(readSceneRecords(y, 'd1').s1).toBeUndefined();
    expect(Object.keys(readSceneRecords(y, 'd2'))).toEqual(['s1']);
  });
  test('malformed entries are skipped instead of breaking the breakdown', () => {
    const y = new Y.Doc();
    const m = y.getMap<unknown>(BREAKDOWN_MAP);
    m.set('d1|s1|i|props:x', { category: 'props' });
    m.set('d1|s1|i|props:y', 'nope');
    m.set('d1|s1|s', { number: 1 });
    m.set('d1|s1|n', 42);
    m.set('garbage', true);
    m.set('d1|s1|i|props:ok', { category: 'props', name: 'Ok' });
    expect(readSceneRecords(y, 'd1')).toEqual({ s1: { items: [{ category: 'props', name: 'Ok' }], notes: '' } });
  });
  test('two people adding to the same sheet at once both keep their additions', () => {
    const a = new Y.Doc();
    const b = new Y.Doc();
    addManualItem(a, 'd', 's', { category: 'props', name: 'Lamp' });
    addManualItem(b, 'd', 's', { category: 'wardrobe', name: 'Coat' });
    setSceneNotes(b, 'd', 's', 'From B');
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    for (const y of [a, b]) {
      const r = readSceneRecords(y, 'd').s;
      expect(r.items.map((i) => i.name)).toEqual(['Lamp', 'Coat']);
      expect(r.notes).toBe('From B');
    }
  });
  test('the record of a deleted scene can be moved to another scene or discarded', () => {
    const y = new Y.Doc();
    addManualItem(y, 'd', 'old', { category: 'props', name: 'Lamp' });
    setSceneNotes(y, 'd', 'old', 'Old note');
    setSceneSnapshot(y, 'd', 'old', { number: '2', heading: 'X', hash: 'h' });
    addManualItem(y, 'd', 'new', { category: 'props', name: 'Rug' });
    setSceneNotes(y, 'd', 'new', 'New note');
    setSceneSnapshot(y, 'd', 'new', { number: '3', heading: 'Y', hash: 'k' });
    moveSceneRecord(y, 'd', 'old', 'new');
    const r = readSceneRecords(y, 'd');
    expect(r.old).toBeUndefined();
    expect(r.new.items.map((i) => i.name)).toEqual(['Lamp', 'Rug']);
    expect(r.new.notes).toBe('New note\nOld note');
    expect(r.new.snapshot).toEqual({ number: '3', heading: 'Y', hash: 'k' });
    moveSceneRecord(y, 'd', 'new', 'new');
    expect(readSceneRecords(y, 'd').new.items).toHaveLength(2);
    removeSceneRecord(y, 'd', 'new');
    expect(readSceneRecords(y, 'd')).toEqual({});
  });
  test('moving never cuts notes short: two full notes fit, and a move that cannot fit moves nothing', () => {
    const y = new Y.Doc();
    setSceneNotes(y, 'd', 'a', 'A'.repeat(MAX_NOTE));
    setSceneNotes(y, 'd', 'b', 'B'.repeat(MAX_NOTE));
    setSceneNotes(y, 'd', 'c', 'SOURCE');
    addManualItem(y, 'd', 'c', { category: 'props', name: 'Lamp' });
    expect(moveSceneRecord(y, 'd', 'a', 'b')).toBe(true);
    expect(readSceneRecords(y, 'd').b.notes).toBe(`${'B'.repeat(MAX_NOTE)}\n${'A'.repeat(MAX_NOTE)}`);
    expect(moveSceneRecord(y, 'd', 'c', 'b')).toBe(false);
    const r = readSceneRecords(y, 'd');
    expect(r.c).toEqual({ items: [{ category: 'props', name: 'Lamp' }], notes: 'SOURCE' });
    expect(r.b.items).toEqual([]);
    expect(r.b.notes).toHaveLength(MAX_NOTE * 2 + 1);
  });
  test('duplicating a project carries breakdown data to the copied documents', () => {
    const y = new Y.Doc();
    addManualItem(y, 'old-doc', 's', { category: 'props', name: 'Lamp' });
    addManualItem(y, 'other', 's', { category: 'props', name: 'Rug' });
    remapBreakdownDocs(y, new Map([['old-doc', 'new-doc']]));
    expect(readSceneRecords(y, 'old-doc')).toEqual({});
    expect(readSceneRecords(y, 'new-doc').s.items[0].name).toBe('Lamp');
    expect(readSceneRecords(y, 'other').s.items[0].name).toBe('Rug');
  });
  test('tagged elements become entity records without overwriting existing ones', () => {
    const y = new Y.Doc();
    y.getMap('elements').set('props:red umbrella', { name: 'Red umbrella', category: 'props', status: 'Sourced' });
    y.getMap('characters').set('c1', { id: 'c1', name: 'Maya', actor: 'A. Stone' });
    y.getMap('detectionIgnored').set('character:GRANDPA', true);
    expect(ensureEntity(y, 'Props', 'red umbrella')).toBe('element:props:red umbrella');
    expect(y.getMap('elements').get('props:red umbrella')).toMatchObject({ status: 'Sourced' });
    expect(ensureEntity(y, 'cast', 'maya')).toBe('character:MAYA');
    expect(y.getMap('characters').size).toBe(1);
    expect(ensureEntity(y, 'cast', 'Grandpa')).toBe('character:GRANDPA');
    expect(y.getMap('characters').get('auto-character:GRANDPA')).toEqual({ id: 'auto-character:GRANDPA', name: 'GRANDPA' });
    expect(y.getMap('detectionIgnored').has('character:GRANDPA')).toBe(false);
    expect(ensureEntity(y, 'locations', 'the docks')).toBe('location:THE DOCKS');
    expect(y.getMap('locations').size).toBe(1);
    expect(ensureEntity(y, 'vfx', 'Rain')).toBe(entityNodeId('vfx', 'Rain'));
    expect(y.getMap('elements').get('vfx:rain')).toEqual({ name: 'Rain', category: 'vfx' });
    expect(ensureEntity(y, 'props', '  ')).toBeNull();
  });
});

describe('breakdown survives a Final Draft round trip', () => {
  test('tag definitions travel with the tagged text, odd characters included', () => {
    const d = parseFountain('INT. ROOM - DAY\n\nA lamp and a "big" <car> wait.\n', { genId: seqIds() });
    d.meta.tags = [
      { id: 'p1', name: 'Hero lamp', color: '#a371f7', category: 'Props', element: true },
      { id: 'v&1', name: 'The "big" <car>', color: '#e5534b', category: 'Vehicles', element: true },
      { id: 'n1', name: 'Plain tag', color: '#57ab5a' },
    ];
    const action = d.blocks[1] as Line;
    action.runs = [{ text: 'A ' }, { text: 'lamp', tags: ['p1'] }, { text: ' and a ' }, { text: '"big" <car>', tags: ['v&1'] }, { text: ' wait.' }];
    const back = parseFdx(writeFdx(d), { genId: seqIds() });
    expect(back.meta.tags).toEqual(d.meta.tags);
    const names = (b: typeof d) => computeBreakdown(b).elements.map((e) => `${e.category}:${e.name}:${e.occurrences}`);
    expect(names(back)).toEqual(names(d));
    expect(names(back)).toContain('vehicles:The "big" <car>:1');
  });
  test('a file without tag definitions imports with none', () => {
    const back = parseFdx(writeFdx(parseFountain('INT. ROOM - DAY\n\nQuiet.\n', { genId: seqIds() })));
    expect(back.meta.tags || []).toEqual([]);
  });
});

describe('names from imported files are data, not object keys', () => {
  test('categories named after Object.prototype members fall back to Other', () => {
    for (const c of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) expect(categoryOf(c)).toBe('other');
  });
  test('a scene whose id is "constructor" keeps its own record and nothing else', () => {
    const y = new Y.Doc();
    expect(readSceneRecords(y, 'd1').constructor).toBeUndefined();
    setSceneNotes(y, 'd1', 'constructor', 'Real note');
    const r = readSceneRecords(y, 'd1');
    expect(r.constructor).toEqual({ items: [], notes: 'Real note' });
    expect(notesOf(r).constructor).toBe('Real note');
    expect(manualItemsOf(r).constructor).toBeUndefined();
  });
});

describe('printable sheets', () => {
  test('leave out omitted scenes and scenes cut in a revision, like the shared view', () => {
    const d = parseFountain('INT. GONE - DAY\n\nCut.\n\nINT. OMIT - DAY\n\nOmitted.\n\nINT. KEPT - DAY\n\nStays.\n', { genId: seqIds() });
    const lines = d.blocks as Line[];
    const heads = lines.filter((l) => l.type === 'scene');
    heads[0].runs = heads[0].runs.map((r) => ({ ...r, del: true }));
    heads[1].omitted = true;
    const html = writeBreakdownHtml(d);
    expect(html.match(/<article class="sheet">/g)).toHaveLength(1);
    expect(html).toContain('<td>KEPT</td>');
    expect(html).not.toContain('<td>GONE</td>');
    expect(html).not.toContain('<td>OMIT</td>');
  });
});

describe('the breakdown kept outside the text travels in JSON and Final Draft files', () => {
  const setup = () => {
    const d = parseFountain('INT. ROOM - DAY\n\nA lamp.\n\nEXT. YARD - NIGHT\n\nRain.\n', { genId: seqIds() });
    const [s1, s2] = (d.blocks as Line[]).filter((l) => l.type === 'scene').map((l) => l.id);
    const y = new Y.Doc();
    addManualItem(y, 'old', s1, { category: 'props', name: 'Manual hero lamp' });
    setSceneNotes(y, 'old', s2, 'Keep continuity <photo> & "rain" ]]>');
    y.getMap('elements').set('props:manual hero lamp', { name: 'Manual hero lamp', category: 'props', status: 'Sourced' });
    y.getMap('elements').set('vfx:unrelated', { name: 'Unrelated', category: 'vfx' });
    return { d, y };
  };
  for (const [fmt, write, read] of [['json', writeJson, parseJson], ['fdx', writeFdx, (x: string) => parseFdx(x, { genId: () => Math.random().toString(36).slice(2) })]] as const) {
    test(`${fmt}: hand-added elements, notes and element records come back on new scene ids`, () => {
      const { d, y } = setup();
      const file = write(withProduction(d, collectProduction(y, 'old', d)));
      const back = read(file);
      const prod = takeProduction(back);
      expect(back.meta.production).toBeUndefined();
      const target = new Y.Doc();
      target.getMap('elements').set('props:manual hero lamp', { name: 'Manual hero lamp', category: 'props', status: 'Ready' });
      restoreProduction(target, 'new', back, prod);
      const [n1, n2] = (back.blocks as Line[]).filter((l) => l.type === 'scene').map((l) => l.id);
      const r = readSceneRecords(target, 'new');
      expect(r[n1].items).toEqual([{ category: 'props', name: 'Manual hero lamp' }]);
      expect(r[n2].notes).toBe('Keep continuity <photo> & "rain" ]]>');
      // the project's own record wins; unrelated records are not exported
      expect(target.getMap('elements').get('props:manual hero lamp')).toMatchObject({ status: 'Ready' });
      expect(target.getMap('elements').has('vfx:unrelated')).toBe(false);
    });
  }
  test('nothing to carry means no block in the file', () => {
    const d = parseFountain('INT. ROOM - DAY\n\nQuiet.\n', { genId: seqIds() });
    expect(collectProduction(new Y.Doc(), 'x', d)).toBeNull();
    expect(writeFdx(withProduction(d, null))).not.toContain('InkwellProduction');
  });
  test('malformed data is dropped, out-of-range scenes are skipped, existing notes are kept', () => {
    expect(readProduction(null)).toBeNull();
    expect(readProduction([1, 2])).toBeNull();
    expect(readProduction({ scenes: [{ scene: -1, notes: 'x' }, { scene: 1.5, notes: 'x' }, { scene: 0, items: [{ name: 5 }, null, { category: 'props', name: '  ' }] }] })).toBeNull();
    const d = parseFountain('INT. ROOM - DAY\n\nQuiet.\n', { genId: seqIds() });
    const id = (d.blocks as Line[])[0].id;
    const y = new Y.Doc();
    setSceneNotes(y, 'doc', id, 'Mine');
    restoreProduction(y, 'doc', d, readProduction({ scenes: [{ scene: 0, notes: 'Theirs', items: [{ category: 'constructor', name: 'Odd' }] }, { scene: 7, notes: 'Nowhere' }], elements: { a: { name: 'Odd', category: 'constructor', status: 1 } } }));
    expect(readSceneRecords(y, 'doc')[id]).toMatchObject({ notes: 'Mine', items: [{ category: 'other', name: 'Odd' }] });
    expect(y.getMap('elements').get('other:odd')).toEqual({ name: 'Odd', category: 'other' });
  });
  test('a script written into a document never stores the carried block', () => {
    const d = parseFountain('INT. ROOM - DAY\n\nQuiet.\n', { genId: seqIds() });
    const y = new Y.Doc();
    replaceScriptInYdoc(y, withProduction(d, { version: 1, scenes: [{ scene: 0, notes: 'x' }] }));
    expect(readMeta(y).production).toBeUndefined();
  });
});

describe('exports count only scenes still in the shoot', () => {
  test('breakdown CSV, elements and printable sheets leave out omitted and cut scenes', () => {
    const d = parseFountain('INT. GONE - DAY\n\nCut.\n\nINT. KEPT - DAY\n\nStays.\n', { genId: seqIds() });
    const heads = (d.blocks as Line[]).filter((l) => l.type === 'scene');
    heads[0].runs = heads[0].runs.map((r) => ({ ...r, del: true }));
    const b = computeBreakdown(d, undefined, { manual: { [heads[0].id]: [{ category: 'props', name: 'Only in cut' }], [heads[1].id]: [{ category: 'props', name: 'Kept prop' }] }, notes: { [heads[0].id]: 'cut note' } });
    expect(b.elements.map((e) => e.name)).toEqual(['Kept prop']);
    const csvOut = writeBreakdownCsv(d, b);
    expect(csvOut).toContain('KEPT');
    expect(csvOut).not.toContain('GONE');
    expect(csvOut).not.toContain('Notes');
    // the cut scene's sheet still has its items, for when it comes back
    expect(b.scenes[0].items.props?.map((i) => i.name)).toEqual(['Only in cut']);
  });
});

describe('imported files are cleaned before they are stored', () => {
  const enc = (s: string) => new TextEncoder().encode(s);
  const jsonFile = (doc: unknown) => JSON.stringify({ format: 'inkwell-screenplay', version: 1, document: doc });
  test('ids holding separators, repeated ids and undefined tag ids are replaced, and the carried breakdown follows', () => {
    const d = importFile('x.json', enc(jsonFile({
      meta: { template: 'feature', tags: [{ id: 'a,b', name: 'Lamp', color: '#fff', category: 'Props', element: true }, { id: 'a,b', name: 'Dup', color: '#fff' }], production: { version: 1, scenes: [{ scene: 0, notes: 'Kept' }] } },
      blocks: [
        { kind: 'line', id: 'scene|part', type: 'scene', runs: [{ text: 'INT. ROOM - DAY' }] },
        { kind: 'line', id: 'scene|part', type: 'action', runs: [{ text: 'A ' }, { text: 'lamp', tags: ['a,b', 'nope'] }] },
      ],
    })));
    const [h, a] = d.blocks as Line[];
    expect(h.id).toMatch(SAFE_ID);
    expect(a.id).toMatch(SAFE_ID);
    expect(h.id).not.toBe(a.id);
    expect(d.meta.tags).toHaveLength(1);
    expect(a.runs[1].tags).toEqual([d.meta.tags![0].id]);
    const y = new Y.Doc();
    restoreProduction(y, 'doc', d, takeProduction(d));
    expect(readSceneRecords(y, 'doc')[h.id].notes).toBe('Kept');
    expect(computeBreakdown(d).elements.map((e) => e.name)).toEqual(['Lamp']);
  });
  test('line types and templates named like Object.prototype members fall back, and Final Draft export works', () => {
    const d = importFile('x.json', enc(jsonFile({ meta: { template: 'constructor' }, blocks: [{ kind: 'line', id: 'l1', type: '__proto__', runs: [{ text: 'Hi' }] }, { kind: 'line', id: 'l2', type: 'constructor', runs: [] }] })));
    expect(d.meta.template).toBe('feature');
    expect((d.blocks as Line[]).map((l) => l.type)).toEqual(['action', 'action']);
    expect(writeFdx(d)).toContain('Type="Action"');
  });
  test('a title page field named "constructor" does not stop the script from being stored', () => {
    const d = importFile('x.fountain', enc('Title: Lamp\nconstructor: Me\n\nINT. ROOM - DAY\n\nHi.\n'));
    const y = new Y.Doc();
    replaceScriptInYdoc(y, d);
    expect(readMeta(y).titlePage?.title).toBe('Lamp');
  });
  test('the key escaping leaves keys of ordinary ids unchanged', () => {
    const y = new Y.Doc();
    setSceneNotes(y, 'd1', 's1', 'n');
    setSceneNotes(y, 'd|1', 's%7C', 'odd');
    expect([...y.getMap(BREAKDOWN_MAP).keys()].sort()).toEqual(['d%7C1|s%257C|n', 'd1|s1|n']);
    expect(readSceneRecords(y, 'd|1')['s%7C'].notes).toBe('odd');
  });
});

describe('collaborative storage of notes and tags', () => {
  test('a text change next to an emoji never splits it', () => {
    const y = new Y.Doc();
    const t = y.getText('x');
    t.insert(0, 'a🎬b');
    for (const next of ['a🎥b', 'a🎬🎬b', 'ab', '🎬', 'a🎬', '🎬b']) {
      applyTextDiff(t, next);
      expect(t.toString()).toBe(next);
      applyTextDiff(t, 'a🎬b');
      expect(t.toString()).toBe('a🎬b');
    }
  });
  test('an older single tag list is read, and moves to one key per tag on the first change', () => {
    const y = new Y.Doc();
    y.getMap('meta').set('tags', [{ id: 'a', name: 'A', color: '#fff' }, { id: 'b', name: 'B', color: '#fff' }]);
    expect(readMeta(y).tags!.map((t) => t.id)).toEqual(['a', 'b']);
    setTagDef(y, { id: 'c', name: 'C', color: '#000' });
    removeTagDef(y, 'a');
    expect(y.getMap('meta').has('tags')).toBe(false);
    expect(readMeta(y).tags!.map((t) => t.id)).toEqual(['b', 'c']);
    writeMeta(y, { tags: [{ id: 'c', name: 'C2', color: '#000' }] });
    expect(readMeta(y).tags).toEqual([{ id: 'c', name: 'C2', color: '#000' }]);
  });
  test('an older plain-string note is read, kept when edited, and follows a duplicated script', () => {
    const y = new Y.Doc();
    y.getMap(BREAKDOWN_MAP).set('d1|s1|n', 'Old note');
    expect(readSceneRecords(y, 'd1').s1.notes).toBe('Old note');
    setSceneNotes(y, 'd1', 's1', 'Old note, edited');
    expect(readSceneRecords(y, 'd1').s1.notes).toBe('Old note, edited');
    remapBreakdownDocs(y, new Map([['d1', 'd2']]));
    expect(readSceneRecords(y, 'd2').s1.notes).toBe('Old note, edited');
    expect(readSceneRecords(y, 'd1').s1).toBeUndefined();
  });
  test('restoring a backup puts a script’s sheets back exactly, and leaves other scripts alone', () => {
    const d = parseFountain('INT. A - DAY\n\nOne.\n\nINT. B - DAY\n\nTwo.\n', { genId: seqIds() });
    const [s1, s2] = sceneIdsInOrder(d);
    const y = new Y.Doc();
    addManualItem(y, 'doc', s1, { category: 'props', name: 'Kept' });
    setSceneNotes(y, 'doc', s1, 'Saved note');
    const saved = collectProduction(y, 'doc', d);
    addManualItem(y, 'doc', s1, { category: 'props', name: 'Added later' });
    addManualItem(y, 'doc', s2, { category: 'props', name: 'Also later' });
    setSceneNotes(y, 'doc', s1, 'Changed after backup');
    setSceneNotes(y, 'other', s1, 'Other script');
    replaceProduction(y, 'doc', d, saved);
    const r = readSceneRecords(y, 'doc');
    expect(r[s1]).toMatchObject({ notes: 'Saved note', items: [{ category: 'props', name: 'Kept' }] });
    expect(r[s2]).toBeUndefined();
    expect(readSceneRecords(y, 'other')[s1].notes).toBe('Other script');
  });
});
