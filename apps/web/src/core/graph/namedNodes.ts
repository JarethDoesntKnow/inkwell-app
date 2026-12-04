import { canonicalName, type CharacterEntry, type LocationEntry } from '@inkwell/shared/kernel';
import type { GraphNode } from '@inkwell/shared/extensions';

export function namedNodeBuilders(characters: CharacterEntry[], locations: LocationEntry[]) {
  const records = new Map(characters.map(record => [canonicalName(record.name), record]));
  const places = new Map(locations.map(record => [canonicalName(record.name), record]));
  function node(kind: string, name: string, records: Map<string, CharacterEntry | LocationEntry>): GraphNode {
    const key = canonicalName(name);
    const record = records.get(key);
    return {
      id: `${kind}:${key}`, kind, label: record?.name || key,
      recordId: record?.id, description: record?.description || record?.notes,
      actor: record && 'actor' in record ? record.actor : undefined,
      exists: true, tags: [], order: 0,
    };
  }
  return {
    character: (name: string) => node('character', name, records),
    location: (name: string) => node('location', name, places),
  };
}
