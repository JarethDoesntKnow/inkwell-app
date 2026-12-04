import { lineText, type ScriptDoc } from '@inkwell/shared/kernel';
import { langStrings } from '@inkwell/shared/modules/formatting';
import { computeSceneNumbers, type Layout } from '@inkwell/shared/modules/pagination';
import type { ExportRange } from '../../lib/store.js';

export type { ExportRange };

export interface RangeOption {
  value: string;
  label: string;
}

export function pageOptions(layout: Layout): RangeOption[] {
  return layout.pages.map(({ label }) => ({ value: label, label }));
}

export function sceneOptions(script: ScriptDoc) {
  const numbers = computeSceneNumbers(script.blocks, !!script.meta.sceneNumbers?.locked);
  return script.blocks.flatMap((block, index) => {
    if (block.kind !== 'line' || block.type !== 'scene') return [];
    const number = numbers.get(block.id)!;
    const heading = block.omitted ? langStrings(script.meta.lang).omitted : lineText(block, { includeDeleted: true }).trim();
    return [{ value: block.id, label: heading ? `${number} · ${heading}` : number, index, number }];
  });
}

export function rangeBounds(options: RangeOption[], range: ExportRange) {
  const start = options.findIndex((option) => option.value === range.from);
  const end = options.findIndex((option) => option.value === range.through);
  return start >= 0 && end >= start ? { start, end } : null;
}

export function exportPageIndices(layout: Layout, range: ExportRange) {
  const bounds = rangeBounds(pageOptions(layout), range);
  if (!bounds) throw new Error('The selected page range is no longer available.');
  return layout.pages.slice(bounds.start, bounds.end + 1).map((page) => page.index);
}

export function exportSceneExcerpt(script: ScriptDoc, range: ExportRange): ScriptDoc {
  const scenes = sceneOptions(script);
  const bounds = rangeBounds(scenes, range);
  if (!bounds) throw new Error('The selected scene range is no longer available.');
  const excerpt = script.blocks.slice(scenes[bounds.start].index, scenes[bounds.end + 1]?.index);
  const lockedNumbers = script.meta.sceneNumbers?.locked
    ? new Map(scenes.slice(bounds.start, bounds.end + 1).map((scene) => [scene.value, scene.number]))
    : null;
  return {
    meta: { ...script.meta, lockedPages: undefined },
    blocks: lockedNumbers
      ? excerpt.map((block) => block.kind === 'line' && block.type === 'scene' ? { ...block, sceneNumber: lockedNumbers.get(block.id) } : block)
      : excerpt,
  };
}
