import { useFieldDraft } from '../../lib/useFieldDraft.js';

export function Field({ value = '', onSave, disabled, label, width, maxLength = 500 }: { value?: string; onSave: (v: string) => void; disabled?: boolean; label: string; width?: number; maxLength?: number }) {
  const field = useFieldDraft(value, onSave);
  return <input {...field} maxLength={maxLength} disabled={disabled} aria-label={label} style={width ? { width } : undefined} />;
}
