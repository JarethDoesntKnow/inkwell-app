import { revealLine } from '../../editor/navigation.js';
import type { EntityNavigation } from './contracts.js';
import { useStore } from '../../lib/store.js';
import type { GraphNode } from '@inkwell/shared/extensions';
import type { WebRegistries } from '../modules/api.js';
import { entityFor } from './registry.js';

export function openEntity(ref: string) {
  useStore.getState().openTab({ kind: 'entity', ref });
}

const navigation: EntityNavigation = {
  openPage: openEntity,
  openDocument: (kind, docId) => useStore.getState().openTab({ kind, docId }),
  openRecord(kind, name) {
    useStore.setState({ databaseFocus: { kind, name } });
    useStore.getState().openTab({ kind: 'characters' });
  },
  revealScene: (docId, lineId) => { void revealLine(docId, lineId); },
};

export function openGraphNode(registries: WebRegistries, node: GraphNode, from: 'graph' | 'links') {
  const spec = entityFor(registries, node.kind);
  if (node.exists && spec?.open?.(node, from, navigation)) return true;
  if (from === 'links' && node.exists) {
    openEntity(node.id);
    return true;
  }
  return false;
}
