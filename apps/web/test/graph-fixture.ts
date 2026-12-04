import { buildGraphSnapshot as build } from '../src/core/graph/snapshot.js';
import { finalize } from '../src/modules/notes/graphLinks.js';


// Older synchronous callers always included note links.
export const buildGraphSnapshot: typeof build = (input, builders, kinds) =>
  build(input, [...builders, { finalize }], kinds);
