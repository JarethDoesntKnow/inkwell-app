import type { ModuleDefinition } from '@inkwell/shared/extensions';
import type { SharedModules } from '../../extensions/sharedModules.js';
import { moodMaps, parseMoodText, type MoodMap } from './schema.js';

export const moodRestoreScope = 'moodboards:private-project-archive';
export const module: ModuleDefinition<SharedModules> = {
  id: 'moodboards',
  register(api) {
    api.add('moodboards', { id: 'moodboards', label: 'Mood Boards' });
    api.projectScopes.add('moodboards', {
      id: 'moodboards.scopes',
      scopes: () => (root, key) => (key === null ? parseMoodText(root) : moodMaps.includes(root as MoodMap)) ? moodRestoreScope : null,
    });
  },
};

export { isMoodCrop, isMoodSource, isMoodTarget, maxBoardCards, moodMaps, moodSchema, moodText, parseMoodText,
  readMoodRegisters, type MoodCrop, type MoodMap, type MoodPlacement, type MoodTarget } from './schema.js';
export { compareMoodOrder, moodTargetKey, projectMoodBoards, type MoodBoard, type MoodCard, type MoodHiddenConflict,
  type MoodLink, type MoodSource } from './projection.js';
export { addMoodCard, addMoodLink, createMoodBoard, editMoodBoards, editMoodText, finishMoodUpload, moodBoardReleaseVersion,
  moodOrderBasis, moodUploadBasis, moveMoodBoard, moveMoodCard, repairMoodOrder, restoreMoodCard, updateMoodFields } from './edits.js';
export { collectMoodBoards, duplicateMoodBoards, moodAssetIds, parseMoodBoardsArchive, remapMoodArchive, restoreMoodBoardsArchive,
  type PortableMoodBoards } from './portable.js';
export { moodCsv, moodView, type MoodView, type MoodViewCard } from './output.js';
export { moodPdf } from './pdf.js';
export { moodSources } from './sources.js';
