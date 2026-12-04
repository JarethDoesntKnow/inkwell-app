export type FilterSpec =
  | { kind: 'none' }
  | { kind: 'characters'; names: string[]; mode: 'dialogue' | 'scenes' }
  | { kind: 'nonDialogue' }
  | { kind: 'shots' }
  | { kind: 'hide'; types: string[] }
  | { kind: 'types'; types: string[] }
  | { kind: 'tags'; tags: string[] };
