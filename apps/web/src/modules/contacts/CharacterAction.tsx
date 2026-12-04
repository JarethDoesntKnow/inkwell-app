import type { GraphNode } from '@inkwell/shared/extensions';
import { useStore } from '../../lib/store.js';
import { mayEditContacts, useContacts } from './model.js';
import { openContacts } from './navigation.js';

export default function CharacterAction({ context }: { docId: string; context?: unknown }) {
  const project = useStore(state => state.projectId);
  const { conn, directory } = useContacts(project);
  const node = context as GraphNode | undefined;
  if (!node?.recordId || !directory?.characters.has(node.recordId) || !mayEditContacts(conn)) return null;
  const characterId = node.recordId;
  return <button className="btn" onClick={() => openContacts({ action: 'assignCast', characterId })}>Assign cast for {node.label}</button>;
}
