import type { FieldVersion } from '@inkwell/shared/kernel';
import { capitalizeLabel, FieldConflicts, formatConflictValue, humanFieldLabel } from '../../kernel/ui/ConflictResolution.js';

const guardedFields = new Set(['placement', 'review', 'sceneRef', 'exists', 'scheduleId', 'kind', 'duplicateOrder']);

export function FieldHistory({ fields, receipt, omitPlacement, orderSummary, resolve }: {
  fields?: ReadonlyMap<string, FieldVersion[]>;
  receipt: ReadonlyMap<string, string>;
  omitPlacement?: boolean;
  orderSummary?: string;
  resolve?: (field: string, value: unknown) => void;
}) {
  const history = [...fields ?? []].filter(([name, versions]) => versions.length > 1 && (!omitPlacement || name !== 'placement'));
  if (!history.length) return null;
  return <>
    <FieldConflicts
      fields={fields}
      exclude={omitPlacement ? new Set(['placement']) : undefined}
      orderSummary={orderSummary}
      receipt={operationId => receipt.get(operationId)}
      resolve={resolve}
      canResolve={field => !guardedFields.has(field)}
    />
    <details>
      <summary>Field history</summary>
      {history.map(([name, versions]) => <details key={name}>
        <summary>{capitalizeLabel(humanFieldLabel(name))}</summary>
        <ol>{versions.map(({ operationId, writer, t, v }, index) => <li key={operationId}>
          <strong>{index === 0 ? 'Current' : 'Earlier'}</strong> · {v === null ? 'Empty' : formatConflictValue(v)}
          <div>Writer {writer} · Logical time {t}</div>
          <div>Seen on this device {receipt.get(operationId) ?? 'just now'}</div>
        </li>)}</ol>
      </details>)}
    </details>
  </>;
}
