import { useFieldDraft } from './useFieldDraft.js';

/** A record field: shows the stored value (live) and writes only what the person changed. */
export function RecordInput({ value = '', onSave, disabled, label, width }: { value?: string; onSave: (value: string) => void; disabled: boolean; label: string; width: number }) {
  const field = useFieldDraft(value, onSave);
  return <input {...field} disabled={disabled} aria-label={label} style={{ width }} />;
}
