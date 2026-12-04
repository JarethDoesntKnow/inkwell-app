/**
 * A plain JSON copy Yjs can store. Yjs reads `value.constructor` to tell types
 * apart, so an object with its own `constructor` key (a title page field of
 * that name, say) cannot be stored: such keys are dropped, with `__proto__`.
 */
export function toYValue<T>(v: T): T {
  return JSON.parse(JSON.stringify(v), (k, val) => (k === 'constructor' || k === '__proto__' ? undefined : val));
}
