import { createPortal } from 'react-dom';
import { useState, type FormEvent, type ReactNode } from 'react';
import { ModalFrame } from '../../kernel/ui/ModalFrame.js';
import type { LocalTime, LocationEntry } from '@inkwell/shared/kernel';
import type { ScheduleBoard, ShootDay } from '@inkwell/shared/modules/shooting-schedule';

export const formText = (form: FormData, field: string) => String(form.get(field) ?? '');
export const textField = (title: string, name: string, max: number, value = '', required = false) =>
  <label className="field">{title}<input name={name} defaultValue={value} maxLength={max} required={required} /></label>;

export function ScheduleModal({ title, dismiss, children }: { title: string; dismiss(): void; children: ReactNode }) {
  return createPortal(<ModalFrame title={title} onClose={dismiss}>{children}</ModalFrame>, document.body);
}

export function ScheduleForm({ title, dismiss, save, children, submit = 'Save' }: {
  title: string; dismiss(): void; save(data: FormData): void; children: ReactNode; submit?: string;
}) {
  const [error, setError] = useState('');
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try { save(new FormData(event.currentTarget)); dismiss(); }
    catch (error) { setError((error as Error).message); }
  }
  return <ScheduleModal title={title} dismiss={dismiss}>
    <form className="modal-body schedule-form" onSubmit={apply}>
      {children}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="schedule-actions">
        <button type="button" className="btn" onClick={dismiss}>Cancel</button>
        <button type="submit" className="btn primary">{submit}</button>
      </div>
    </form>
  </ScheduleModal>;
}

export function DayFields({ day, locations }: { day?: ShootDay; locations: LocationEntry[] }) {
  const minute = day?.generalCall?.minute;
  const time = minute === undefined ? '' : `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
  return <>
    {textField('Day label', 'name', 120, day?.label, true)}
    <label className="field">Shoot date<input type="date" name="date" defaultValue={day?.date ?? ''} /></label>
    {textField('Unit', 'unit', 120, day?.unit)}
    {textField('IANA timezone', 'timezone', 120, day?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone, true)}
    <label className="field">General call<input type="time" name="call" defaultValue={time} /></label>
    <label className="field">Call day offset<input type="number" name="offset" min={-1} max={7} defaultValue={day?.generalCall?.dayOffset ?? 0} /></label>
    <label className="field">Repeated local time<select name="fold" defaultValue={day?.generalCall?.fold ?? ''}>
      <option value="">Choose if needed</option><option value="earlier">Earlier occurrence</option><option value="later">Later occurrence</option>
    </select></label>
    <label className="field">Primary location<select name="location" defaultValue={day?.primaryLocationId ?? ''}>
      <option value="">No location</option>{day?.primaryLocationId && !locations.some(loc => loc.id === day.primaryLocationId) && <option value={day.primaryLocationId}>Location removed</option>}{locations.map(loc => <option key={loc.id} value={loc.id}>{loc.name}</option>)}
    </select></label>
  </>;
}

export function dayValues(form: FormData) {
  const call = formText(form, 'call'), fold = formText(form, 'fold');
  const [hours, minutes] = call.split(':').map(Number);
  const generalCall: LocalTime | null = call ? {
    minute: hours * 60 + minutes, dayOffset: Number(formText(form, 'offset')),
    fold: fold === 'earlier' || fold === 'later' ? fold : null,
  } : null;
  return {
    label: formText(form, 'name').trim(), timezone: formText(form, 'timezone').trim(),
    date: formText(form, 'date') || null, unit: formText(form, 'unit').trim(),
    primaryLocationId: formText(form, 'location') || null, generalCall,
  };
}

export function DayChoice({ board, day, tray }: { board: ScheduleBoard; day?: string | null; tray?: boolean }) {
  return <label className="field">Destination<select name="day" defaultValue={day ?? ''} required={!tray}>
    <option value="">{tray ? 'Unscheduled tray' : 'Choose a day'}</option>
    {board.days.filter(day => day.live).map(day => <option key={day.id} value={day.id}>{day.label} · {day.unit || day.date || 'Unscheduled date'}</option>)}
  </select></label>;
}
