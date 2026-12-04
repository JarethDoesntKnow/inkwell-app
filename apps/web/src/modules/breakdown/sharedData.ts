export interface SharedBreakdown {
  title: string;
  categories: { id: string; label: string; color: string }[];
  scenes: { id: string; number: string; heading: string; page: string; length: string; synopsis: string; notes: string; items: Record<string, { name: string; count: number; status: string; notes: string }[]> }[];
}


const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const strings = (value: Record<string, unknown>, keys: readonly string[]) =>
  keys.every(key => typeof value[key] === 'string');

export function parseSharedBreakdown(raw: unknown): SharedBreakdown {
  if (!record(raw) || typeof raw.title !== 'string' ||
      !Array.isArray(raw.categories) || !raw.categories.every(category => record(category) && strings(category, ['id', 'label', 'color'])) ||
      !Array.isArray(raw.scenes) || !raw.scenes.every(scene => record(scene) &&
        strings(scene, ['id', 'number', 'heading', 'page', 'length', 'synopsis', 'notes']) &&
        record(scene.items) && Object.values(scene.items).every(items =>
          Array.isArray(items) && items.every(item => record(item) && strings(item, ['name', 'status', 'notes']) && Number.isFinite(item.count))))) {
    throw new Error('Invalid breakdown sheets');
  }
  return raw as unknown as SharedBreakdown;
}
