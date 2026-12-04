import { collectProduction, readProduction, restoreProduction, replaceProduction } from './portable.js';
import { scriptWithElementNames } from './breakdownStore.js';
import { ALIAS_KEY, aliasResolver } from './aliases.js';
import { categoryOf, elementKey, elementName } from './breakdown.js';
import type { ModuleDefinition } from '../../extensions/index.js';
import type { SharedModules } from '../../extensions/sharedModules.js';
export const module: ModuleDefinition<SharedModules> = {
  id: 'breakdown', requires: ['entities', 'share'],
  register(api) { api.add('breakdown', { id: 'breakdown', label: 'Breakdown' });
    api.metadata.add('breakdown', { id: 'breakdown.metadata', carried: ['production'], retainedPrefixes: [ALIAS_KEY] });
    api.portable.add('breakdown', {
      id: 'breakdown.production', version: 1, metaKey: 'production', xmlKey: 'InkwellProduction',
      collect: (ctx, replace) => collectProduction(ctx.project, ctx.docId, ctx.script) ?? (replace ? { version: 1, scenes: [] } : null),
      parse(raw) {
        const value = raw as Partial<NonNullable<ReturnType<typeof readProduction>>> | null;
        if (!value || !Array.isArray(value.scenes) || (value.version !== undefined && value.version !== 1)) {
          throw new Error('Invalid portable breakdown.');
        }
        return readProduction(value);
      },
      prepare: ctx => scriptWithElementNames(ctx.project, ctx.script),
      applies: script => !!script.meta.tags?.some(t => t.elementId),
      restore: (ctx, value, mode) => (mode === 'replace' ? replaceProduction : restoreProduction)(ctx.project, ctx.docId, ctx.script, value as ReturnType<typeof readProduction>),
    });
    api.tagResolvers.add('breakdown', { id: 'breakdown.aliases', resolve(tag, entries) {
      if (!tag.element || !entries.length) return tag;
      const c = categoryOf(tag.category);
      const aliases = entries.filter(([key]) => key.startsWith(ALIAS_KEY)).map(([key, value]) => [key.slice(ALIAS_KEY.length), value] as [string, unknown]);
      const to = aliasResolver(aliases)(elementKey(c, elementName(c, tag.name)));
      return to ? { ...tag, name: to.name } : tag;
    } }); },
};

export {
  type BreakdownCategory,
  BREAKDOWN_CATEGORIES,
  categoryOf,
  categoryLabel,
  breakdownRecord,
  type BreakdownItem,
  type ManualItem,
  type BreakdownOptions,
  type SceneBreakdown,
  type ElementSummary,
  type Breakdown,
  elementKey,
  tagElement,
  elementName,
  sceneItems,
  computeBreakdown,
  writeBreakdownCsv,
  type ElementDetails,
  writeElementsCsv,
  writeBreakdownHtml,
} from './breakdown.js';
export {
  type SceneSnapshot,
  type SceneChangeKind,
  textHash,
  sceneContentHash,
  sceneSnapshots,
  sceneChanges,
  describeSceneChanges,
} from './sceneRefs.js';
export {
  BREAKDOWN_MAP,
  REMOVED_ORIGINS_MAP,
  IMPORTED_SCENE_IDS_MAP,
  IMPORTED_SCENE_DATA_MAP,
  type SceneRecord,
  readSceneRecords,
  manualItemsOf,
  notesOf,
  MAX_NOTE,
  MAX_NOTE_STORED,
  MAX_ELEMENT_NAME,
  sceneNoteText,
  safeNoteText,
  applyTextDiff,
  setSceneNotes,
  addManualItem,
  removeManualItem,
  setSceneSnapshot,
  removeSceneRecord,
  moveSceneRecord,
  remapBreakdownDocs,
  type ElementRecord,
  ELEMENT_FIELDS_MAP,
  ELEMENT_ALIASES_MAP,
  ELEMENT_FORMER_NAMES_MAP,
  ELEMENT_ALLOCATIONS_MAP,
  ELEMENT_ORIGINS_MAP,
  MAX_ELEMENT_ID,
  ELEMENT_FIELDS,
  type ElementField,
  fieldCounter,
  resolveAlias,
  elementRecordsById,
  type ElementResolver,
  elementResolver,
  elementRefOf,
  type ElementUsageRow,
  elementUsage,
  resolveElement,
  resolveElementName,
  readElementRecords,
  readElementRecord,
  newElementOrigin,
  elementIdentityTaken,
  newElementIdentity,
  allocateElement,
  createElement,
  patchElement,
  removeElement,
  moveElement,
  freeElementName,
  entityNodeId,
  ensureEntity,
  readAllSceneRecords,
  scriptWithElementNames,
  tagRecord,
} from './breakdownStore.js';
export {
  type PortableScene,
  type PortableProduction,
  type PortableFormerName,
  type PortableRemoved,
  type EntityRecord,
  sceneIdsInOrder,
  collectProduction,
  withProduction,
  readProduction,
  takeProduction,
  restoreProduction,
  replaceProduction,
} from './portable.js';
export {
  ALIAS_KEY,
  ALIAS_SEP,
  aliasEntryKey,
  type Resolved,
  aliasResolver,
  projectAliases,
  addForward,
  dropForwards,
} from './aliases.js';

import { publicFields } from '../../production/publicFields.js';

export const breakdownItemShareFields = publicFields({
  name: 'breakdown items', count: 'item counts', status: 'item status', notes: 'item notes',
});
export const breakdownSceneShareFields = publicFields({
  id: '', number: 'active scene headings and numbers', heading: 'active scene headings and numbers',
  intExt: 'interior and exterior labels', location: 'scene locations', time: 'story times', page: 'page numbers',
  length: 'page estimates', synopsis: 'synopses', notes: 'scene notes', items: breakdownItemShareFields,
});
export const breakdownShareFields = publicFields({
  title: 'the script title', categories: 'breakdown categories', scenes: breakdownSceneShareFields,
});
