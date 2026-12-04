import { useEffect, useRef, useState } from 'react';

/**
 * An editable stored value: it shows the current stored value (following remote
 * changes until the person types) and saves on blur only what they changed.
 */
export function useFieldDraft(value: string, onSave: (v: string) => void) {
  const [draft, setDraft] = useState(value);
  const edited = useRef(false);
  useEffect(() => {
    if (!edited.current) setDraft(value);
  }, [value]);
  return {
    value: draft,
    onChange: (e: { target: { value: string } }) => { edited.current = true; setDraft(e.target.value); },
    onBlur: () => {
      const was = edited.current;
      edited.current = false;
      if (was && draft !== value) onSave(draft);
      else setDraft(value);
    },
  };
}
