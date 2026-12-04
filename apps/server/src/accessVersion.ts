// SQLite triggers call this for every access-table write, including cascades.
let version = 0;
const listeners = new Set<() => void>();
let pending = false;
export const accessVersion = () => version;
export function bumpAccessVersion() {
  version++;
  // re-check live connections once the writing statement (and its transaction) is done
  if (!pending && listeners.size) {
    pending = true;
    setImmediate(() => {
      pending = false;
      for (const listener of listeners) {
        try { listener(); } catch (error) { console.error('access re-check failed', error); }
      }
    });
  }
  return version;
}
/** Called (batched) after every access version bump. */
export function onAccessChange(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
