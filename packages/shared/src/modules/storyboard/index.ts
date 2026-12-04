import type { ModuleDefinition } from '../../extensions/index.js';
import type { SharedModules } from '../../extensions/sharedModules.js';
import {
  collectStoryboard, parseStoryboard, restoreStoryboard, validateStoryboardDependencies,
  type PortableStoryboard,
} from './portable.js';

export const module: ModuleDefinition<SharedModules> = {
  id: 'storyboard',
  requires: ['shot-list'],
  register(api) {
    api.add('storyboard', { id: 'storyboard', label: 'Storyboard' });
    api.metadata.add('storyboard', { id: 'storyboard.metadata', carried: ['storyboard'], retainedPrefixes: [] });
    api.portable.add('storyboard', {
      id: 'storyboard.entries',
      version: 1,
      metaKey: 'storyboard',
      xmlKey: 'InkwellStoryboard',
      collect: collectStoryboard,
      parse: parseStoryboard,
      validate: (value, present) => validateStoryboardDependencies(value as PortableStoryboard, present),
      assets(value) {
        return {
          store: 'production-media.assets',
          ids: (value as PortableStoryboard).records.flatMap(row => row.map === 'frameFields'
            ? row.fields.flatMap(([key, v]) => key === 'assetId' && typeof v === 'string' ? [v] : [])
            : []),
        };
      },
      remapAssets(value, remap) {
        const block = value as PortableStoryboard;
        return {
          ...block,
          records: block.records.map(row => row.map === 'frameFields'
            ? { ...row, fields: row.fields.map(([k, v]) => [k, k === 'assetId' && typeof v === 'string' ? remap(v) : v]) }
            : row),
        };
      },
      restore: (ctx, value, mode) => { restoreStoryboard(ctx, value as PortableStoryboard, mode); },
    });
  },
};

export {
  storyboardMaps, projectStoryboard, summarizeStoryboard, makeRecoveryGroups, publicStoryboard, storyboardShareFields,
  setStoryboardTitle, createFrame, dismissRecoveredFrame, moveFrame, reorderFrames, setFrameAsset, setFrameDeleted, duplicateFrame,
  type StoryboardMap, type FrameOwnerStatus, type Frame, type StoryboardGroup,
  type StoryboardProjection, type PublicStoryboard,
} from './storyboard.js';
export {
  collectStoryboard, parseStoryboard, validateStoryboardDependencies, restoreStoryboard, removeStoryboardScope,
  remapImportedFrameIds, type PortableStoryboard,
} from './portable.js';
export {
  storyboardPdf,
  type StoryboardLayout, type StoryboardPdfImage, type StoryboardPdfOptions,
} from './pdf.js';
