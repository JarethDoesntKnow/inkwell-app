import type { Doc } from 'yjs';
import { cleanNamedRecords, type CharacterEntry, type LocationEntry } from '@inkwell/shared/kernel';
import { sceneSources, type ScheduleSource } from '@inkwell/shared/modules/shooting-schedule';
import type { MoodSource } from './projection.js';
import type { MoodTarget } from './schema.js';

const sceneLabel = (script: string, number: string, heading: string) =>
  [script, number, heading].filter(Boolean).join(' · ').slice(0, 2000);

export function moodSources(
  doc: Doc,
  scripts: ReadonlyMap<string, ScheduleSource>,
  catalogReady: boolean,
  loadingScripts?: ReadonlySet<string>,
) {
  function named(root: string) {
    if (!doc.share.has(root)) return [];
    try {
      return Object.values(cleanNamedRecords<CharacterEntry | LocationEntry>(Object.fromEntries(doc.getMap(root))));
    } catch { return []; }
  }
  const characters = named('characters'), locations = named('locations');
  const scenes = sceneSources(doc, scripts);
  const choices: { target: MoodTarget; source: NonNullable<MoodSource> }[] = [];
  const people = new Map(characters.map(record => [record.id, { label: record.name }]));
  const places = new Map(locations.map(record => [record.id, { label: record.name }]));
  for (const [id, source] of people) choices.push({ target: { kind: 'character', id }, source });
  for (const [id, source] of places) choices.push({ target: { kind: 'location', id }, source });
  for (const [docId, records] of scenes) for (const [sceneId, { script, snapshot }] of records) {
    choices.push({
      target: { kind: 'scene', docId, sceneId },
      source: { label: sceneLabel(script, snapshot.number, snapshot.heading), snapshot },
    });
  }
  return {
    choices,
    resolve(target: MoodTarget): MoodSource {
      if (target.kind === 'scene') {
        if (loadingScripts?.has(target.docId)) return undefined;
        const entry = scripts.get(target.docId);
        if (entry && !entry.script && !entry.gone) return undefined;
        const script = scenes.get(target.docId);
        if (!script) return entry?.gone || (catalogReady && !scripts.has(target.docId)) ? null : undefined;
        const scene = script.get(target.sceneId);
        return scene ? { label: sceneLabel(scene.script, scene.snapshot.number, scene.snapshot.heading), snapshot: scene.snapshot } : null;
      }
      return (target.kind === 'character' ? people : places).get(target.id) ?? (catalogReady ? null : undefined);
    },
  };
}
