import type { ModuleDefinition } from '@inkwell/shared/extensions';
import { callSheetMaps, parseSheetText, type CallSheetMap } from './schema.js';
import type { SharedModules } from '../../extensions/sharedModules.js';

export const callSheetRestoreScope = 'callsheets:private-project-archive';

export const module: ModuleDefinition<SharedModules> = {
  id: 'callsheets', requires: ['schedule'],
  register(api) {
    api.add('callsheets', { id: 'callsheets', label: 'Call Sheets' });
    api.projectScopes.add('callsheets', { id: 'callsheets.scopes',
      scopes: () => (root, key) => (key === null ? parseSheetText(root) : callSheetMaps.includes(root as CallSheetMap)) ? callSheetRestoreScope : null,
    });
  },
};

export { callSheetMaps, callSheetSchema, field, isDaySource, isWeather, parseSheetText, publicContactBasis, readCallSheetRegisters, sheetText,
  timeFields, type CallSheetMap, type DaySource, type Placement, type RowMap, type WeatherSnapshot } from './schema.js';
export { canonicalJson, daySource, legacyDayHash, sourceIsCurrent, draftDigest, draftPublicationBasis, projectCallSheets, sourceWarnings, timeError, weatherSite, type CallSheet } from './projection.js';
export { addSheetRow, createCallSheet, dayDiff, editCallSheet, moveSheetRow, refreshCallSheet } from './edits.js';
export { callSheetCsv, callSheetLines, formatSheetTime, generalCallSheetFields, memberRoster, publicCallSheet, recipientCallSheetFields,
  type PublicCallSheet } from './output.js';
export { callSheetPdf } from './pdf.js';
export { collectCallSheets, duplicateCallSheets, parseCallSheetArchive, restoreCallSheetArchive, type PortableCallSheets } from './portable.js';
