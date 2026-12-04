export interface CharacterEntry {
  id: string;
  name: string;
  gender?: string;
  age?: string;
  actor?: string;
  description?: string;
  notes?: string;
  color?: string;
  voice?: string;
}
export interface LocationEntry {
  id: string;
  name: string;
  description?: string;
  notes?: string;
  address?: string;
}

/** The canonical record key of a name: trimmed, single-spaced, upper case. */
export const canonicalName = (name: string) => name.normalize('NFKC').trim().replace(/\s+/g, ' ').toUpperCase();

/**
 * Character or location records as stored, keeping only well-formed ones (an
 * id and a name) and only their text fields: anyone editing the project can
 * write any value, and no view should break on it.
 */
export function cleanNamedRecords<T extends { id: string; name: string }>(raw: Record<string, unknown>): Record<string, T> {
  const out: Record<string, T> = Object.create(null);
  for (const [k, v] of Object.entries(raw || {})) {
    if (!v || typeof v !== 'object') continue;
    const r = v as Record<string, unknown>;
    if (typeof r.name !== 'string' || !r.name.trim()) continue;
    const rec: Record<string, string> = {};
    for (const [f, x] of Object.entries(r)) if (typeof x === 'string' && f !== '__proto__' && f !== 'constructor') rec[f] = x.slice(0, 20000);
    rec.id = typeof r.id === 'string' && r.id ? r.id : k;
    out[k] = rec as unknown as T;
  }
  return out;
}
