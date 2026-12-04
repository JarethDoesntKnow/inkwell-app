import type { EdgeKindSpec, EntitySpec, GraphKindSpec } from './contracts.js';

export const coreGraphKinds: readonly GraphKindSpec[] = [
  { id: 'core.character', alias: 'character', label: 'Characters', singular: 'Character', color: '#db61a2', show: true, order: 10, linkOrder: 20 },
  { id: 'core.scene', alias: 'scene', label: 'Scenes', singular: 'Scene', color: '#8b7cf6', show: true, order: 20, linkOrder: 10 },
  { id: 'core.location', alias: 'location', label: 'Locations', singular: 'Location', color: '#3fb950', show: true, order: 30, linkOrder: 30 },
  { id: 'core.note', alias: 'note', label: 'Notes', singular: 'Note', color: '#58a6ff', show: true, order: 50, linkOrder: 50 },
  { id: 'core.tag', alias: 'tag', label: 'Tags', singular: 'Tag', color: '#d29922', show: false, order: 60, linkOrder: 70 },
  { id: 'core.document', alias: 'document', label: 'Scripts', singular: 'Script', color: '#a3a3ad', show: false, order: 70, linkOrder: 60 },
];

export const coreEdgeKinds: readonly EdgeKindSpec[] = ['scene', 'contains', 'wikilink', 'tag'].map(alias => ({ id: `core.${alias}`, alias }));

function namedEntity(kind: 'character' | 'location'): EntitySpec {
  const fallback = kind === 'character' ? 'Character' : 'Location';
  return {
    id: `core.${kind}`, nodeKind: kind,
    title: ref => ref.slice(kind.length + 1) || fallback,
    open(node, from, navigation) {
      if (from === 'links') navigation.openPage(node.id);
      else navigation.openRecord(kind, node.label);
      return true;
    },
  };
}

export const coreEntities: readonly EntitySpec[] = [
  namedEntity('character'),
  namedEntity('location'),
  { id: 'core.scene', nodeKind: 'scene', title: () => 'Scene',
    open(node, _from, navigation) {
      if (!node.docId || !node.lineId) return false;
      navigation.revealScene(node.docId, node.lineId);
      return true;
    },
  },
  documentEntity('note', 'notes', 'Note'),
  documentEntity('document', 'script', 'Script'),
  { id: 'core.tag', nodeKind: 'tag',
    title: ref => {
      const name = ref.slice('tag:'.length);
      return name ? `#${name}` : 'Tag';
    },
    open(node, _from, navigation) {
      navigation.openPage(node.id);
      return true;
    },
  },
];

function documentEntity(nodeKind: string, tab: 'notes' | 'script', fallback: string): EntitySpec {
  return {
    id: `core.${nodeKind}`, nodeKind,
    title: () => fallback,
    open(node, _from, navigation) {
      if (!node.docId) return false;
      navigation.openDocument(tab, node.docId);
      return true;
    },
  };
}
