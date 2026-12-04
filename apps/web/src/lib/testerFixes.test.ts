import { describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { seqIds, FRAGMENT, type Line } from '@inkwell/shared/kernel';
import { addDetectedCatalog, detectCatalogNames } from '../modules/entities/catalog.js';
import { buildProjectGraph, filterProjectGraph, matchesGraphQuery } from '../../test/breakdown-graph-fixture.js';
import { cardTransaction, scriptHistory } from '../kernel/editor/undo.js';
const script = (text: string) => parseFountain(text, { genId: seqIds() });
const sample = () => script('INT. STATION - NIGHT\n\nMAYA\nHello.\n\nEXT. PARK - DAY\n\nMAYA (V.O.)\nGoodbye.');
const show = {
  character: true,
  scene: true,
  location: true,
  note: true,
  tag: true,
  element: true,
  document: true,
};
describe('project catalog', () => {
  test('normalizes cue extensions, skips the active draft cue and deleted entries', () => {
    const doc = sample(),
      cue = doc.blocks.find((b) => b.kind === 'line' && b.type === 'character')!;
    expect(detectCatalogNames(doc)).toEqual({
      characters: ['MAYA'],
      locations: ['STATION', 'PARK'],
    });
    const only = script('INT. STATION - NIGHT\n\nMAYA\nHello.');
    expect(detectCatalogNames(only, cue.id).characters).toEqual([]);
    (only.blocks.find((b) => b.kind === 'line' && b.type === 'character') as Line).runs = [{ text: 'MAYA', del: true }];
    expect(detectCatalogNames(only).characters).toEqual([]);
  });
  test('discovery never overwrites actor metadata or resurrects removed records', () => {
    const doc = new Y.Doc(),
      map = doc.getMap<any>('characters');
    map.set('manual', {
      id: 'manual',
      name: 'Maya',
      actor: 'Avery',
      notes: 'Keep this',
    });
    addDetectedCatalog(doc, {
      characters: ['MAYA', 'Jonas', ' JONAS '],
      locations: ['PARK'],
    });
    expect(map.size).toBe(2);
    expect(map.get('manual').actor).toBe('Avery');
    expect(map.get('manual').notes).toBe('Keep this');
    map.delete('auto-character:JONAS');
    doc.getMap('detectionIgnored').set('character:JONAS', true);
    addDetectedCatalog(doc, { characters: ['JONAS'], locations: [] });
    expect(map.size).toBe(1);
    doc.destroy();
  });
  test('concurrent discovery merges into one entry', () => {
    const a = new Y.Doc(),
      b = new Y.Doc();
    for (const doc of [a, b]) addDetectedCatalog(doc, { characters: ['MAYA'], locations: ['PARK'] });
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    expect(a.getMap('characters').size).toBe(1);
    expect(b.getMap('locations').size).toBe(1);
    a.destroy();
    b.destroy();
  });
});
describe('relationship graph', () => {
  test('scene identities include the document and updates retain stable identities', () => {
    const a = sample(),
      b = sample();
    const graph = buildProjectGraph([
      { id: 'a', name: 'One', kind: 'script', script: a },
      { id: 'b', name: 'Two', kind: 'script', script: b },
    ]);
    expect(graph.nodes.filter((n) => n.kind === 'scene')).toHaveLength(4);
    expect(new Set(graph.nodes.map((n) => n.id)).size).toBe(graph.nodes.length);
    expect(graph.nodes.filter((n) => n.kind === 'character')).toHaveLength(1);
    const changed = structuredClone(a);
    (changed.blocks[0] as Line).runs = [{ text: 'INT. PLATFORM - DAY' }];
    const next = buildProjectGraph([{ id: 'a', name: 'One', kind: 'script', script: changed }]);
    expect(next.nodes.find((n) => n.kind === 'scene')?.id).toBe(graph.nodes.find((n) => n.kind === 'scene')?.id);
    expect(next.nodes.some((n) => n.label === 'PLATFORM')).toBe(true);
  });
  test('wiki links resolve to files and entities; unresolved links and tags can be filtered', () => {
    const graph = buildProjectGraph(
      [
        { id: 's', name: 'Draft', kind: 'script', script: sample() },
        {
          id: 'n',
          name: 'Story',
          kind: 'notes',
          markdown: '[[MAYA]] [[Missing|alias]] [[Draft#Opening]] #research `[[Ignored]]`',
        },
      ],
      [{ id: 'm', name: 'MAYA', actor: 'Avery Stone' }],
    );
    expect(graph.edges.filter((e) => e.kind === 'wikilink')).toHaveLength(3);
    expect(graph.nodes.some((n) => n.label === 'Ignored')).toBe(false);
    const maya = graph.nodes.find((n) => n.kind === 'character')!;
    expect(matchesGraphQuery(maya, 'type:character actor:"Avery Stone" -villain')).toBe(true);
    expect(matchesGraphQuery(maya, 'type:location OR actor:other')).toBe(false);
    const filtered = filterProjectGraph(graph, {
      show,
      query: '',
      orphans: true,
      existingOnly: true,
    });
    expect(filtered.nodes.some((n) => !n.exists)).toBe(false);
    const local = filterProjectGraph(graph, {
      show,
      query: '',
      orphans: true,
      existingOnly: false,
      root: maya.id,
      depth: 1,
    });
    expect(local.nodes.some((n) => n.kind === 'location')).toBe(false);
    expect(local.nodes.some((n) => n.kind === 'scene')).toBe(true);
    const bridged = filterProjectGraph(graph, {
      show: { ...show, scene: false },
      query: '',
      orphans: false,
      existingOnly: true,
    });
    expect(bridged.edges.some((e) => e.source === maya.id || e.target === maya.id)).toBe(true);
  });
});
describe('card undo history', () => {
  test('each card action is separate and remote changes are not undone', () => {
    const doc = new Y.Doc(),
      fragment = doc.getXmlFragment(FRAGMENT),
      history = scriptHistory(doc);
    const add = (name: string) => {
      const node = new Y.XmlElement('line');
      node.setAttribute('id', name);
      fragment.push([node]);
    };
    cardTransaction(doc, () => add('first'));
    cardTransaction(doc, () => add('second'));
    doc.transact(() => add('remote'), 'remote-peer');
    history.undo();
    expect(fragment.toArray().map((n) => (n as Y.XmlElement).getAttribute('id'))).toEqual(['first', 'remote']);
    history.undo();
    expect(fragment.length).toBe(1);
    history.redo();
    expect(fragment.length).toBe(2);
    expect(scriptHistory(doc)).toBe(history);
    doc.destroy();
  });
});
