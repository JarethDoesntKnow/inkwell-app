import * as Y from 'yjs';
import { allLines, characterName, lineText, parseHeading, type ScriptDoc } from '@inkwell/shared/kernel';
import { canonicalName, type CharacterEntry, type LocationEntry } from '@inkwell/shared/kernel/document/namedRecords';

export { canonicalName };
export function detectCatalogNames(script: ScriptDoc, editingLine?: string) {
  const characters = new Set<string>(),
    locations = new Set<string>();
  const lines = [...allLines(script)];
  lines.forEach((line, i) => {
    if (line.id === editingLine || line.omitted || line.revLine?.endsWith(':deleted')) return;
    const text = lineText(line).trim();
    if (!text) return;
    if (line.type === 'character' && lines[i + 1] && ['dialogue', 'parenthetical', 'lyrics'].includes(lines[i + 1].type)) {
      const name = canonicalName(characterName(text));
      if (name) characters.add(name);
    }
    if (line.type === 'scene') {
      const heading = parseHeading(text);
      if (heading.intExt && heading.location && (heading.time || i < lines.length - 1)) locations.add(canonicalName(heading.location));
    }
  });
  return { characters: [...characters], locations: [...locations] };
}

/** Deterministic keys prevent duplicate records from two editors discovering a name together. Never overwrite metadata. */
export function addDetectedCatalog(project: Y.Doc, names: { characters: string[]; locations: string[] }) {
  const ignored = project.getMap<boolean>('detectionIgnored');
  project.transact(() => {
    const add = <T extends CharacterEntry | LocationEntry>(kind: 'character' | 'location', values: string[], map: Y.Map<T>) => {
      const known = new Set([...map.values()].flatMap((entry) => (entry && typeof entry.name === 'string' ? [canonicalName(entry.name)] : [])));
      for (const raw of values) {
        const name = canonicalName(raw);
        if (!name || known.has(name) || ignored.get(`${kind}:${name}`)) continue;
        const id = `auto-${kind}:${name}`;
        map.set(id, { id, name } as T);
        known.add(name);
      }
    };
    add('character', names.characters, project.getMap<CharacterEntry>('characters'));
    add('location', names.locations, project.getMap<LocationEntry>('locations'));
  }, 'catalog-detection');
}
