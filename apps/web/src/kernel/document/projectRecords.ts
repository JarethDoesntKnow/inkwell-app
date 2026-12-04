import * as Y from 'yjs';
import { acquire, peek } from '../sync/connections.js';

import type { CharacterEntry, LocationEntry } from '@inkwell/shared/kernel/document/namedRecords';
export type { CharacterEntry, LocationEntry } from '@inkwell/shared/kernel/document/namedRecords';

const held = new Set<string>();

/** Per-project characters/locations database (a shared Y.Doc). */
export function projectDb(projectId: string | null) {
  const name = projectId ? `project:${projectId}` : null;
  const conn = name ? peek(name) || (held.has(name) ? peek(name) : (held.add(name), acquire(name))) : null;
  const ydoc: Y.Doc | null = conn?.ydoc || null;
  const chars = ydoc?.getMap<CharacterEntry>('characters');
  const locs = ydoc?.getMap<LocationEntry>('locations');
  return {
    ydoc,
    conn,
    characters: () => (chars ? [...chars.values()].filter((c) => !!c && typeof c.name === 'string') : []),
    locations: () => (locs ? [...locs.values()].filter((c) => !!c && typeof c.name === 'string') : []),
    characterNames: () => (chars ? [...chars.values()].flatMap((c) => (c && typeof c.name === 'string' ? [c.name.toUpperCase()] : [])) : []),
    locationNames: () => (locs ? [...locs.values()].flatMap((c) => (c && typeof c.name === 'string' ? [c.name.toUpperCase()] : [])) : []),
    upsertCharacter: (c: CharacterEntry) => chars?.set(c.id, c),
    removeCharacter: (id: string) => chars?.delete(id),
    upsertLocation: (l: LocationEntry) => locs?.set(l.id, l),
    removeLocation: (id: string) => locs?.delete(id),
  };
}
