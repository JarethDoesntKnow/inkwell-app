import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { canonicalJson, compareBytewise, registerHeads, type FieldVersion } from '@inkwell/shared/kernel';

const useIsoLayoutEffect = typeof document !== 'undefined' ? useLayoutEffect : useEffect;

const defaultFieldLabels: Readonly<Record<string, string>> = {
  displayName: 'display name',
  company: 'company',
  workPhone: 'work phone',
  workEmail: 'work email',
  archived: 'archived status',
  allowPublicPhone: 'public phone permission',
  allowPublicEmail: 'public email permission',
  name: 'name',
  job: 'job',
  kind: 'role',
  personId: 'person',
  departmentId: 'department',
  characterId: 'character',
  startDate: 'start date',
  endDate: 'end date',
  placement: 'order',
  exists: 'removal status',
  title: 'title',
  generalCall: 'general call',
  weather: 'weather',
  weatherMode: 'weather mode',
  weatherSite: 'weather location',
  source: 'day snapshot',
  phone: 'phone',
  email: 'email',
  department: 'department',
  address: 'address',
  directions: 'directions',
  label: 'label',
  approved: 'public approval',
  approval: 'approval record',
  primaryLocationId: 'primary location',
  segmentLabel: 'segment label',
  pageEighthsOverride: 'page allocation',
  estimateMinutes: 'estimated minutes',
  review: 'scene review',
  sceneRef: 'scene',
  timezone: 'timezone',
  date: 'date',
  unit: 'unit',
};

export function humanFieldLabel(field: string, overrides?: Readonly<Record<string, string>>): string {
  const mapped = (overrides && Object.hasOwn(overrides, field) ? overrides[field] : undefined)
    ?? (Object.hasOwn(defaultFieldLabels, field) ? defaultFieldLabels[field] : undefined);
  if (mapped) return mapped;
  return field.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
}

export function capitalizeLabel(text: string): string {
  return text ? text[0].toUpperCase() + text.slice(1) : text;
}

export function formatConflictWarning(warning: string, overrides?: Readonly<Record<string, string>>): string {
  if (!warning.startsWith('Conflicting ')) return warning;
  const field = warning.slice('Conflicting '.length);
  return 'Conflicting ' + humanFieldLabel(field, overrides);
}

export function distinctConflictHeads(versions: readonly FieldVersion[] | undefined): FieldVersion[] {
  if (!versions?.length) return [];
  const heads = registerHeads(versions);
  const seen = new Set<string>();
  const unique: FieldVersion[] = [];
  for (const head of heads) {
    const key = canonicalJson(head.v);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(head);
  }
  return unique.length > 1 ? unique : [];
}

export function formatConflictValue(value: unknown, depth = 0): string {
  if (value === null || value === undefined || value === '') return 'Blank';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value)) {
    return value.length ? value.map(item => formatConflictValue(item, depth + 1)).join(', ') : 'None';
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.minute === 'number') {
      const hh = String(Math.floor(obj.minute / 60)).padStart(2, '0');
      const mm = String(obj.minute % 60).padStart(2, '0');
      return `${hh}:${mm}`;
    }
    if (typeof obj.rank === 'string') return 'Order updated';
    if (typeof obj.heading === 'string' && typeof obj.number === 'string') {
      return [obj.number ? 'Scene ' + obj.number : '', obj.heading, obj.omitted === true ? 'Omitted' : ''].filter(Boolean).join(' · ');
    }
    if (typeof obj.summary === 'string' && typeof obj.forecastDate === 'string') {
      return [obj.summary, obj.forecastDate, obj.stale === true ? 'Stale' : ''].filter(Boolean).join(' · ');
    }
    if (typeof obj.latitude === 'number' && typeof obj.longitude === 'number') {
      return `${obj.latitude}, ${obj.longitude}`;
    }
    if (typeof obj.dayLabel === 'string' && Array.isArray(obj.scenes)) {
      return [obj.dayLabel, typeof obj.date === 'string' ? obj.date : '', typeof obj.timezone === 'string' ? obj.timezone : ''].filter(Boolean).join(' · ');
    }
    const entries = Object.entries(obj);
    if (!entries.length) return '{}';
    if (depth >= 2) return entries.map(([key]) => key).join(', ');
    return entries.map(([key, item]) => `${key}: ${formatConflictValue(item, depth + 1)}`).join(', ');
  }
  return String(value);
}

export function formatOrdinalPosition(index: number, total: number, groupName?: string): string | undefined {
  if (index < 0 || total <= 0 || index >= total) return undefined;
  const n = index + 1;
  const mod100 = n % 100;
  const suffix = mod100 >= 11 && mod100 <= 13 ? 'th' : n % 10 === 1 ? 'st' : n % 10 === 2 ? 'nd' : n % 10 === 3 ? 'rd' : 'th';
  const base = `${n}${suffix} of ${total}`;
  return groupName ? `${base} in ${groupName}` : base;
}

function buttonValue(formatted: string) {
  return formatted.length > 48 ? formatted.slice(0, 45) + '…' : formatted;
}

const focusSelector = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex="0"]';

function moveConflictFocus(root: HTMLElement | null, host: HTMLElement | null) {
  if (typeof document === 'undefined') return;
  const active = document.activeElement;
  if (active && active !== document.body && active !== document.documentElement && active.isConnected) return;
  const target =
    root?.querySelector<HTMLElement>('button[data-conflict-action]')
    ?? host?.querySelector<HTMLElement>('button[data-conflict-action]')
    ?? root?.closest<HTMLElement>('details, section, [role="region"], [role="dialog"]')?.querySelector<HTMLElement>(focusSelector)
    ?? host?.querySelector<HTMLElement>(focusSelector)
    ?? host;
  target?.focus();
}

export function FieldConflicts({
  fields,
  labels,
  exclude,
  formatValue,
  renderValue,
  orderSummary,
  receipt,
  resolve,
  canResolve,
  currentOperation,
}: {
  fields?: ReadonlyMap<string, FieldVersion[]>;
  labels?: Readonly<Record<string, string>>;
  exclude?: ReadonlySet<string>;
  formatValue?: (field: string, value: unknown) => string;
  renderValue?: (field: string, value: unknown) => ReactNode;
  orderSummary?: string;
  receipt?: (operationId: string) => string | undefined;
  resolve?: (field: string, value: unknown, version: FieldVersion) => boolean | void;
  canResolve?: (field: string) => boolean;
  currentOperation?: (field: string) => string | undefined;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const id = useId();
  const pendingFocus = useRef<{ host: HTMLElement | null; button: HTMLButtonElement; beforeKey: string } | null>(null);
  const [status, setStatus] = useState<{ seq: number; text: string }>({ seq: 0, text: '' });

  const conflicts = fields
    ? [...fields.entries()]
        .filter(([field]) => !exclude?.has(field))
        .map(([field, versions]) => {
          const operation = currentOperation?.(field);
          const heads = distinctConflictHeads(versions);
          const current = versions.find(version => version.operationId === operation);
          return [field, current ? [current, ...heads.filter(head => canonicalJson(head.v) !== canonicalJson(current.v))] : heads] as const;
        })
        .filter(([, heads]) => heads.length > 1)
        .sort(([a], [b]) => compareBytewise(a, b))
    : [];

  const conflictsKey = conflicts.map(([field, heads]) => field + ':' + heads.map(h => h.operationId).join(',')).join(';');

  useIsoLayoutEffect(() => {
    const pending = pendingFocus.current;
    if (!pending) return;
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    if (conflictsKey === pending.beforeKey && active === pending.button && pending.button.isConnected) return;
    pendingFocus.current = null;
    moveConflictFocus(rootRef.current, pending.host);
  }, [conflictsKey, status.seq]);

  useEffect(() => () => {
    if (!pendingFocus.current) return;
    const { host } = pendingFocus.current;
    pendingFocus.current = null;
    queueMicrotask(() => moveConflictFocus(null, host));
  }, []);

  if (!conflicts.length && !status.text) return null;

  return <div ref={rootRef} className="conflict-region">
    {status.text && <p className="sr-only" role="status" aria-live="polite">{status.text}</p>}
    {conflicts.length > 0 && <div className="conflict-list">
      {conflicts.map(([field, heads]) => {
        const label = humanFieldLabel(field, labels);
        if (field === 'placement') {
          return <div key={field} className="conflict-item">
            <p><strong>Conflicting {label}</strong></p>
            <p>Order changed by two people{orderSummary ? ` · Currently ${orderSummary}` : ''}.</p>
          </div>;
        }
        const allowResolve = !!resolve && (canResolve ? canResolve(field) : true);
        return <div key={field} className="conflict-item">
          <p><strong>Conflicting {label}</strong></p>
          <ul>
            {heads.map((head, index) => {
              const display = formatValue ? formatValue(field, head.v) : formatConflictValue(head.v);
              const seen = receipt?.(head.operationId);
              const rendered = renderValue?.(field, head.v);
              const valueId = rendered == null ? undefined : id + '-' + head.operationId;
              return <li key={head.operationId}>
                <span id={valueId}>{index === 0 ? 'Current' : 'Alternative'}: {rendered ?? display}</span>
                {' · '}
                <small>Writer {head.writer} · Logical time {head.t}{seen ? ' · First seen on this device ' + seen : ''}</small>
                {allowResolve && <div>
                  <button
                    type="button"
                    className="btn"
                    data-conflict-action=""
                    aria-describedby={valueId}
                    onClick={event => {
                      const button = event.currentTarget;
                      const host = button.closest<HTMLElement>('.contacts-shell, .cs-shell, .schedule-view, [role="dialog"], [role="region"], main');
                      const applied = resolve(field, head.v, head);
                      if (applied === false) return;
                      pendingFocus.current = { host, button, beforeKey: conflictsKey };
                      const nextText = index === 0
                        ? `Kept current ${label}: ${buttonValue(display)}`
                        : `Used ${label}: ${buttonValue(display)}`;
                      setStatus(prev => ({ seq: prev.seq + 1, text: prev.text === nextText ? nextText + '\u00A0' : nextText }));
                    }}
                  >
                    {index === 0 ? `Keep current ${label}: ${buttonValue(display)}` : `Use ${label}: ${buttonValue(display)}`}
                  </button>
                </div>}
              </li>;
            })}
          </ul>
        </div>;
      })}
    </div>}
  </div>;
}
