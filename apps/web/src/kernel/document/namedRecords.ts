import { useMemo } from 'react';
import type { Doc } from 'yjs';
import { cleanNamedRecords } from '@inkwell/shared/kernel/document/namedRecords';
import { useYJson } from '../../lib/hooks.js';

/** Character or location records, live, well-formed ones only (see cleanNamedRecords). */
export function useNamedRecords<T extends { id: string; name: string }>(ydoc: Doc | null | undefined, map: 'characters' | 'locations'): Record<string, T> {
  const raw = useYJson<Record<string, unknown>>(ydoc?.getMap(map), {});
  return useMemo(() => cleanNamedRecords<T>(raw), [raw]);
}
