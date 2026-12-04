import { allLines, isLineDeleted, lineText, type ScriptDoc } from '@inkwell/shared/kernel';
import { sceneContentHash, sceneSnapshots } from '@inkwell/shared/modules/breakdown';
import { sceneList } from '@inkwell/shared/modules/pagination';
import { limits } from './registers.js';

export function shotSources(script: ScriptDoc) {
  const lines = new Map(Array.from(allLines(script), line => [line.id, line] as const));
  const scenes = sceneList(script);
  const snapshots = sceneSnapshots(script, scenes);
  const printable = new Map<string, { sceneId: string; type: string; hash: string; text: string; order: number }>();
  const owners = new Map<string, string>();
  for (const scene of scenes) {
    let order = 0;
    for (const id of scene.lineIds) {
      owners.set(id, scene.id);
      const line = lines.get(id);
      const text = line && lineText(line);
      if (!line || line.type === 'note' || isLineDeleted(line) || !text?.trim()) continue;
      printable.set(id, { sceneId: scene.id, type: line.type, hash: sceneContentHash([line]), text, order: order++ });
    }
  }
  return { scenes, snapshots, printable, owners, lines };
}

export type ShotSources = ReturnType<typeof shotSources>;

export function shotSelection(source: ShotSources, selectionIds: readonly string[], locked: (lineId: string) => boolean) {
  const ids = [...new Set(selectionIds)];
  const scenes = new Set(ids.map(id => source.owners.get(id)).filter(Boolean));
  if (scenes.size > 1) throw new Error('Create separate shots for each scene.');
  const lineIds = ids.filter(id => source.printable.has(id));
  const sceneId = source.printable.get(lineIds[0])?.sceneId;
  if (!sceneId || source.snapshots.get(sceneId)?.omitted) throw new Error('Select printable text in an active scene.');
  if (lineIds.length > limits.selection) throw new Error('Select at most 100 printable lines.');
  if (lineIds.some(locked)) throw new Error('A selected line is locked. Ask its editor to unlock it.');
  lineIds.sort((a, b) => source.printable.get(a)!.order - source.printable.get(b)!.order);
  return { sceneId, lineIds };
}
