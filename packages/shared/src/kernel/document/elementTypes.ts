export type BuiltinElementType =
  | 'scene'
  | 'action'
  | 'character'
  | 'parenthetical'
  | 'dialogue'
  | 'transition'
  | 'shot'
  | 'centered'
  | 'note'
  | 'lyrics'
  | 'section'
  | 'synopsis'
  | 'pagebreak'
  // A/V two-column script cells
  | 'video'
  | 'audio'
  // generic text for multi-column documents
  | 'text';

/** Custom line types are arbitrary string ids defined in the document format. */
export type ElementType = BuiltinElementType | (string & {});

export type ColumnsVariant = 'dual' | 'av' | 'multi';
