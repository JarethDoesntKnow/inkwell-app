/** Whether a line held by `holder` blocks edits by `me`. Editor, cards and outline share this rule. */
export function lockedByOther(holder: unknown, me: string): boolean {
  return !!holder && holder !== me;
}
