import { useEffect, useRef, useState } from 'react';
import type { Doc } from 'yjs';
import type { FieldVersion } from '@inkwell/shared/kernel';
import { readCallSheetRegisters, type CallSheetMap } from '@inkwell/shared/modules/call-sheets';
import { capitalizeLabel, FieldConflicts, formatConflictValue, humanFieldLabel } from '../../kernel/ui/ConflictResolution.js';

const guardedFields = new Set([
  'source', 'sourceWarnings', 'weather', 'weatherMode', 'weatherSite',
  'approval', 'approved', 'contactId', 'contactSnapshotHash', 'sheetId', 'dayId', 'placement', 'exists',
]);

export function FieldHistory({ doc, map, id, fields: liveFields, resolve }: {
  doc: Doc; map: CallSheetMap; id: string; fields?: ReadonlyMap<string, FieldVersion[]>;
  resolve?: (field: string, value: unknown) => void;
}) {
  const [shown, show] = useState(false);
  const receipt = useRef(new Map<string, string>());
  const fields = liveFields ?? (shown ? readCallSheetRegisters(doc).maps.get(map)?.get(id) : undefined);
  useEffect(() => {
    const observe = () => {
      const now = new Date().toLocaleString();
      const current = readCallSheetRegisters(doc).maps.get(map)?.get(id);
      for (const entries of current?.values() ?? []) for (const version of entries) {
        if (!receipt.current.has(version.operationId)) receipt.current.set(version.operationId, now);
      }
    };
    observe();
    doc.on('update', observe);
    return () => { doc.off('update', observe); };
  }, [doc, id, map]);
  return <>
    <FieldConflicts
      fields={liveFields}
      receipt={operationId => receipt.current.get(operationId)}
      resolve={resolve}
      canResolve={field => !guardedFields.has(field)}
    />
    <details onToggle={event => show(event.currentTarget.open)}>
      <summary>Field history</summary>
      {fields && [...fields].filter(([, entries]) => entries.length > 1).map(([field, entries]) => <details key={field}>
        <summary>{capitalizeLabel(humanFieldLabel(field))} · {entries.length} versions</summary>
        <ol>{entries.slice(0, 100).map((entry, index) => <li key={entry.operationId}>
          <strong>{index === 0 ? 'Current' : 'Earlier version'}</strong>
          <p>{formatConflictValue(entry.v)}</p>
          <small>Writer {entry.writer} · Logical time {entry.t} · Seen on this device {receipt.current.get(entry.operationId) ?? 'just now'}</small>
        </li>)}</ol>
      </details>)}
      {fields && ![...fields.values()].some(entries => entries.length > 1) && <p>No earlier versions.</p>}
    </details>
  </>;
}
