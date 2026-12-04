/** One way to show counts everywhere in the UI. */
export const plural = (n: number, one: string, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`;
/** Screen time: about one page per minute, never shown as 0 for a non-empty script. */
export const screenTime = (minutes: number) => `≈ ${Math.max(1, Math.round(minutes))} min`;
