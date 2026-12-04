import { cleanNamedRecords } from '@inkwell/shared/kernel/document/namedRecords';
import type { Doc } from 'yjs';

export function projectRecords(project: Doc) {
  return {
    characters: Object.values(cleanNamedRecords(project.getMap('characters').toJSON())),
    locations: Object.values(cleanNamedRecords(project.getMap('locations').toJSON())),
  };
}

export function subscribe(project: Doc, invalidate: () => void) {
  const maps = ['characters', 'locations'].map(name => project.getMap(name));
  maps.forEach(map => map.observeDeep(invalidate));
  return () => maps.forEach(map => map.unobserveDeep(invalidate));
}
