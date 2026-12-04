import { useEffect, useRef, useState } from 'react';
import type { LocalTime } from '@inkwell/shared/kernel';

export function changedField(before: string, after: string) { return before !== after ? after : undefined; }

export function TextField({ label, value, max = 120, save, type = 'text', conflicted = false, fieldVersion, onSkipped }: {
  label: string; value: string; max?: number; save?: (value: string) => void; type?: 'text' | 'tel' | 'email'; conflicted?: boolean;
  fieldVersion?: string; onSkipped?: () => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const previous = useRef(value);
  const seenVersion = useRef(fieldVersion);
  const seenConflicted = useRef(conflicted);
  const cancel = useRef(false);
  const confirm = useRef(false);
  return <label className="field">{label}<input type={type} value={editing ?? value} readOnly={!save} maxLength={max}
    onFocus={() => {
      previous.current = value;
      seenVersion.current = fieldVersion;
      seenConflicted.current = conflicted;
      cancel.current = false;
      confirm.current = false;
    }}
    onChange={event => {
      if (editing === null) {
        previous.current = value;
        seenVersion.current = fieldVersion;
        seenConflicted.current = conflicted;
      }
      setEditing(event.currentTarget.value);
    }}
    onKeyDown={event => {
      if (event.key === 'Escape') { cancel.current = true; event.currentTarget.blur(); }
      if (event.key === 'Enter') {
        event.preventDefault();
        if (conflicted) confirm.current = true;
        event.currentTarget.blur();
      }
    }}
    onBlur={() => {
      if (!cancel.current) {
        const sameOps = fieldVersion === undefined || fieldVersion === seenVersion.current;
        if (editing !== null) {
          const diff = changedField(previous.current, editing);
          if (diff !== undefined) save?.(diff);
          else if (seenConflicted.current && conflicted && sameOps) save?.(editing);
          else if (seenConflicted.current && !sameOps) onSkipped?.();
        } else if (confirm.current) {
          if (seenConflicted.current && conflicted && sameOps) save?.(value);
          else if (seenConflicted.current && !sameOps) onSkipped?.();
        }
      }
      confirm.current = false;
      setEditing(null);
    }} /></label>;
}

export function parseTimeInput(value: string, offset: string, fold: string): LocalTime | null {
  if (!value) return null;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value) || !/^(?:-1|[0-7])$/.test(offset) ||
    !['', 'earlier', 'later'].includes(fold)) throw new Error('Enter a local time and a day offset from −1 to 7.');
  const [hour, minute] = value.split(':').map(Number);
  return { minute: hour * 60 + minute, dayOffset: Number(offset), fold: fold === 'earlier' || fold === 'later' ? fold : null };
}

export function TimeField({ label, value, save, inherited, conflicted = false, fieldVersion, onSkipped }: {
  label: string; value: LocalTime | null; save?: (value: LocalTime | null) => void; inherited?: string; conflicted?: boolean;
  fieldVersion?: string; onSkipped?: () => void;
}) {
  const hhmm = value ? [Math.floor(value.minute / 60), value.minute % 60].map(n => String(n).padStart(2, '0')).join(':') : '';
  const [time, setTime] = useState(hhmm);
  const [offset, setOffset] = useState(String(value?.dayOffset ?? 0));
  const [fold, setFold] = useState(value?.fold ?? '');
  const [touched, edit] = useState(false);
  const [error, setError] = useState('');
  const original = useRef<LocalTime | null>(value);
  const seenVersion = useRef(fieldVersion);
  const seenConflicted = useRef(conflicted);
  useEffect(() => {
    if (!touched) {
      setTime(hhmm); setOffset(String(value?.dayOffset ?? 0)); setFold(value?.fold ?? '');
      original.current = value;
      seenVersion.current = fieldVersion;
      seenConflicted.current = conflicted;
    }
  }, [hhmm, value, touched, fieldVersion, conflicted]);
  return <fieldset className="cs-time">
    <legend>{label}</legend>
    <label className="field">Time<input aria-label={label} type="time" value={time} disabled={!save}
      onChange={event => { setTime(event.currentTarget.value); edit(true); }} /></label>
    <label className="field">Day offset<input aria-label={label + ' day offset'} type="number" min={-1} max={7} value={offset} disabled={!save}
      onChange={event => { setOffset(event.currentTarget.value); edit(true); }} /></label>
    <label className="field">Clock change<select aria-label={label + ' clock change'} value={fold} disabled={!save}
      onChange={event => { setFold(event.currentTarget.value as typeof fold); edit(true); }}>
      <option value="">Automatic</option><option value="earlier">Earlier</option><option value="later">Later</option>
    </select></label>
    {inherited && !time && <small>{inherited}</small>}
    {(touched || conflicted) && save && <button className="btn" onClick={() => {
      try {
        const next = parseTimeInput(time, offset, fold), before = original.current;
        const diff = next?.minute !== before?.minute || next?.dayOffset !== before?.dayOffset || next?.fold !== before?.fold;
        const sameOps = fieldVersion === undefined || fieldVersion === seenVersion.current;
        if (diff) save(next);
        else if (seenConflicted.current && conflicted && sameOps) save(next);
        else if (seenConflicted.current && !sameOps) {
          setError('This field changed elsewhere and was kept as updated.');
          onSkipped?.();
          edit(false);
          return;
        }
        edit(false); setError('');
      } catch (error) { setError((error as Error).message); }
    }}>Save {label}</button>}
    {error && <p role="alert">{error}</p>}
  </fieldset>;
}
