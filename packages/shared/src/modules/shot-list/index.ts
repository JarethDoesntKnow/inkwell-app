import { collectShots, parseShots, restoreShots, type PortableShots } from './portable.js';
import type { ModuleDefinition } from '../../extensions/index.js';
import type { SharedModules } from '../../extensions/sharedModules.js';

export const module: ModuleDefinition<SharedModules> = {
  id: 'shot-list', requires: ['breakdown'],
  register(api) {
    api.add('shot-list', { id: 'shot-list', label: 'Shot List' });
    api.metadata.add('shot-list', { id: 'shot-list.metadata', carried: ['shotList'], retainedPrefixes: [] });
    api.portable.add('shot-list', {
      id: 'shot-list.entries', version: 1, metaKey: 'shotList', xmlKey: 'InkwellShotList',
      collect: collectShots, parse: parseShots,
      assets(value) {
        return { store: 'production-media.assets', ids: (value as PortableShots).records.flatMap(row => row.map === 'shotImageFields'
          ? row.fields.flatMap(([key, value]) => key === 'assetId' && typeof value === 'string' ? [value] : []) : []) };
      },
      remapAssets(value, remap) {
        const block = value as PortableShots;
        return { ...block, records: block.records.map(row => row.map === 'shotImageFields' ? {
          ...row, fields: row.fields.map(([key, value]) => [key, key === 'assetId' && typeof value === 'string' ? remap(value) : value]),
        } : row) };
      },
      restore: (ctx, value, mode) => { restoreShots(ctx, value as PortableShots, mode); },
    });
  },
};

export {
  shotMaps, productionMaps, presets, equipment, limits, compare, key, parseKey, parseProvenanceKey, isId, isUuid, positionBetween,
  jitteredPositionBetween, reorderPositions, spacePositionsAt,
  validField, readFieldEnvelope, readRegisters, writeFields, MAX_PRODUCTION_TEXT, productionTextKinds, textRoot,
  isProductionTextPrefix, parseProductionText, isProductionText, productionText, readText,
  type FieldWrite, type ProductionMap, type ProductionText, type Scalar,
} from './registers.js';
export { shotSources, shotSelection, type ShotSources } from './lineRefs.js';
export { projectShots, anchorShot, reviewShot, summarizeShots, publicShots, shotShareFields, shotsCsv, type Shot } from './shots.js';
export { collectShots, parseShots, restoreShots, removeShotScope, remapImportedShotIds, shotScopeIds, type PortableShots } from './portable.js';
export { shotPdfFonts, shotsPdf } from './pdf.js';
