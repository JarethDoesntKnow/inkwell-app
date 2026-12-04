import { ImageChoice } from '../../kernel/ui/ImageChoice.js';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type * as Y from 'yjs';
import { canonicalJson, plainProductionText, productionLimits, registerHeads, type FieldVersion } from '@inkwell/shared/kernel';
import { isMoodCrop, isMoodSource, moodText, type MoodCard, type MoodCrop } from '@inkwell/shared/modules/moodboards';
import { CollaborativeTextInput } from '../../kernel/editor/CollaborativeTextInput.js';
import {
  capitalizeLabel, FieldConflicts, formatConflictValue, humanFieldLabel,
} from '../../kernel/ui/ConflictResolution.js';
import { history } from './history.js';
import { moodReceipt } from './model.js';

export function moodFieldVersion(fields: ReadonlyMap<string, FieldVersion[]>, key: string): string {
  return registerHeads(fields.get(key) ?? []).map(version => version.operationId).join(',');
}

export const moodFieldLabels: Readonly<Record<string, string>> = {
  name: 'board name',
  title: 'card title',
  alt: 'alt text',
  decorative: 'decorative setting',
  attribution: 'attribution',
  sourceUrl: 'source URL',
  crop: 'crop',
  assetId: 'image',
  placement: 'order',
  exists: 'removal status',
  boardId: 'board',
  kind: 'card type',
  target: 'linked entity',
  labelSnapshot: 'entity label',
  review: 'scene review',
};

export function formatMoodFieldValue(field: string, value: unknown): string {
  if (field === 'placement') return 'Order updated';
  if (field === 'exists') {
    if (value === true) return 'Active';
    if (value === false) return 'Deleted';
  }
  if (field === 'decorative') {
    if (value === true) return 'Decorative';
    if (value === false) return 'Requires alt text';
  }
  if (field === 'crop') {
    if (value === null || value === undefined) return 'Full image';
    if (typeof value === 'object' && value !== null) {
      const c = value as Record<string, unknown>;
      if (typeof c.x === 'number' && typeof c.y === 'number' && typeof c.w === 'number' && typeof c.h === 'number') {
        return `${Math.round(c.w * 100)}% × ${Math.round(c.h * 100)}% at (${Math.round(c.x * 100)}%, ${Math.round(c.y * 100)}%)`;
      }
    }
  }
  if (field === 'assetId') {
    if (!value) return 'No image';
    if (typeof value === 'string') return 'Image';
  }
  if (field === 'target' && value && typeof value === 'object') {
    const t = value as Record<string, unknown>;
    if (typeof t.kind === 'string') return t.kind + ' link';
  }
  return formatConflictValue(value);
}

export function Scalar({ label, value, version = '', max, save, undo }: {
  label: string; value: string; version?: string; max: number;
  save?: (value: string) => void; undo?: (redo: boolean) => void;
}) {
  const [draft, setDraft] = useState<string>();
  const inputRef = useRef<HTMLInputElement>(null);
  const baseline = useRef(value);
  const baselineVersion = useRef(version);
  const cancelled = useRef(false);
  const concurrent = draft !== undefined && baselineVersion.current !== version;

  return <div className="mb-scalar">
    <label className="field">{label}<input ref={inputRef} readOnly={!save} maxLength={max} value={draft ?? value}
      onFocus={() => { cancelled.current = false; }}
      onChange={event => {
        if (draft === undefined) {
          baseline.current = value;
          baselineVersion.current = version;
        }
        setDraft(event.currentTarget.value);
      }}
      onBlur={() => {
        if (cancelled.current) { setDraft(undefined); return; }
        if (draft === undefined) return;
        if (baselineVersion.current !== version) return;
        if (draft !== baseline.current) save?.(draft);
        setDraft(undefined);
      }}
      onKeyDown={event => {
        const key = event.key.toLowerCase();
        if (draft === undefined && undo && (event.ctrlKey || event.metaKey) && !event.altKey && (key === 'z' || key === 'y')) {
          event.preventDefault();
          event.stopPropagation();
          undo(key === 'y' || event.shiftKey);
        }
        if (key === 'escape') { cancelled.current = true; setDraft(undefined); event.currentTarget.blur(); }
        if (key === 'enter') event.currentTarget.blur();
      }} /></label>
    {concurrent && <div role="alert" className="mb-concurrent">
      <p>{label} changed while you were editing (latest: {value || 'Blank'}). Review before saving.</p>
      <div className="mb-toolbar">
        {save && <button type="button" className="btn" onClick={() => {
          const next = draft;
          setDraft(undefined);
          if (next !== undefined) save(next);
          requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
        }}>Keep my {label.toLowerCase()}</button>}
        <button type="button" className="btn" onClick={() => {
          setDraft(undefined);
          requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
        }}>Use latest {label.toLowerCase()}</button>
      </div>
    </div>}
  </div>;
}

export function Note({ doc, historyDoc, scope, id, field, editable, canEdit, label }: {
  doc: Y.Doc; historyDoc?: Y.Doc | null; scope: string; id: string;
  field: 'description' | 'caption'; editable: () => boolean; canEdit: boolean; label: string;
}) {
  const root = moodText(id, field);
  if (doc.share.has(root) && !plainProductionText(doc, root)) return <p>Invalid {field}.</p>;
  const text = doc.getText(root);
  const manager = historyDoc ? history(historyDoc, scope) : undefined;
  return <label className="field">{field === 'description' ? 'Description' : 'Caption'}
    <CollaborativeTextInput
      text={text}
      history={manager}
      label={label}
      max={productionLimits.localNote}
      editable={editable}
      readOnly={!canEdit}
    />
  </label>;
}

const fallbackReceipts = new WeakMap<Y.Doc, Map<string, number>>();
function receiptTime(doc: Y.Doc, operationId: string): number {
  const recorded = moodReceipt(doc, operationId);
  if (recorded !== undefined) return recorded;
  let seen = fallbackReceipts.get(doc);
  if (!seen) fallbackReceipts.set(doc, seen = new Map());
  let at = seen.get(operationId);
  if (at === undefined) { at = Date.now(); seen.set(operationId, at); }
  return at;
}

export function FieldHistory({ doc, fields, assetOperation }: { doc: Y.Doc; fields: MoodCard['fields']; assetOperation?: string }) {
  const changes = [...fields].filter(([, versions]) => versions.length > 1);
  if (!changes.length) return null;
  return <details><summary>Field history</summary>{changes.map(([field, operations]) => <section key={field}>
    <h3>{capitalizeLabel(humanFieldLabel(field, moodFieldLabels))}</h3>
    <ol>{operations.slice(0, 30).map((operation, i) => <li key={operation.operationId}>
      {(field === 'assetId' && assetOperation ? operation.operationId === assetOperation : i === 0) ? 'Current' : 'Earlier'} · {formatMoodFieldValue(field, operation.v)}<br />
      Writer {operation.writer}, logical time {operation.t}<br />
      First seen on this device {new Date(receiptTime(doc, operation.operationId)).toLocaleString()}
    </li>)}</ol>
  </section>)}</details>;
}

type CropDraft = { x: string; y: string; w: string; h: string };
const cropToDraft = (crop: MoodCrop | null): CropDraft => {
  const c = crop ?? { x: 0, y: 0, w: 1, h: 1 };
  return { x: String(c.x), y: String(c.y), w: String(c.w), h: String(c.h) };
};

function CropEditor({ card, canEdit, save, error }: {
  card: MoodCard; canEdit: boolean; save: (value: MoodCrop | null) => void; error: (message: string) => void;
}) {
  const currentVersion = moodFieldVersion(card.fields, 'crop');
  const [values, setValues] = useState<CropDraft>(() => cropToDraft(card.crop));
  const [dirty, setDirty] = useState(false);
  const baselineVersion = useRef(currentVersion);
  const applyButton = useRef<HTMLButtonElement>(null);
  const concurrent = dirty && baselineVersion.current !== currentVersion;

  useEffect(() => {
    if (!dirty) {
      setValues(cropToDraft(card.crop));
      baselineVersion.current = currentVersion;
    }
  }, [dirty, card.crop, currentVersion]);

  function apply(force = false) {
    if (!canEdit) return;
    if (concurrent && !force) return;
    const next: MoodCrop = {
      x: Number(values.x), y: Number(values.y), w: Number(values.w), h: Number(values.h),
    };
    if (!isMoodCrop(next)) { error('Enter a crop that fits within the image.'); return; }
    const current = card.crop ?? { x: 0, y: 0, w: 1, h: 1 };
    setDirty(false);
    baselineVersion.current = currentVersion;
    if (canonicalJson(current) !== canonicalJson(next)) save(next);
  }

  return <details><summary>Crop image</summary>
    <form onSubmit={event => { event.preventDefault(); apply(false); }}>
      <div className="mb-crop-fields">{([['x', 'Left'], ['y', 'Top'], ['w', 'Width'], ['h', 'Height']] as const).map(([key, label]) =>
        <label className="field" key={key}>{label}<input
          name={key}
          type="number"
          min="0"
          max="1"
          step="any"
          readOnly={!canEdit}
          value={values[key]}
          onChange={event => {
            if (!dirty) {
              setDirty(true);
              baselineVersion.current = currentVersion;
            }
            const nextVal = event.currentTarget.value;
            setValues(prev => ({ ...prev, [key]: nextVal }));
          }}
          required
        /></label>)}</div>
      {concurrent && <div role="alert" className="mb-concurrent">
        <p>Crop changed while you were editing ({formatMoodFieldValue('crop', card.crop)}). Review before applying.</p>
        <div className="mb-toolbar">
          <button type="button" className="btn" aria-disabled={!canEdit} onClick={() => {
            apply(true);
            requestAnimationFrame(() => applyButton.current?.focus({ preventScroll: true }));
          }}>Apply my crop</button>
          <button type="button" className="btn" onClick={() => {
            setDirty(false);
            setValues(cropToDraft(card.crop));
            baselineVersion.current = currentVersion;
            requestAnimationFrame(() => applyButton.current?.focus({ preventScroll: true }));
          }}>Load latest crop</button>
        </div>
      </div>}
      <div className="mb-toolbar">
        <button ref={applyButton} className="btn" aria-disabled={!canEdit || concurrent}>Apply crop</button>
        <button type="button" className="btn" aria-disabled={!canEdit || !card.crop} onClick={() => {
          if (!canEdit || !card.crop) return;
          setDirty(false);
          save(null);
        }}>Reset crop</button>
      </div>
    </form>
  </details>;
}

export function Inspector({
  doc, historyDoc, scope, card, projectId, canEdit, editable, paneName, orderSummary, close, save, undo, error, children,
}: {
  doc: Y.Doc; historyDoc: Y.Doc | null; scope: string; card: MoodCard; projectId: string; canEdit: boolean; editable: () => boolean;
  paneName: string; orderSummary?: string; close: () => void; save: (field: string, value: unknown) => boolean | void;
  undo: (field: string, redo: boolean) => void; error: (message: string) => void; children: ReactNode;
}) {
  const back = useRef<HTMLButtonElement>(null);
  const input = (label: string, field: 'title' | 'alt' | 'attribution' | 'sourceUrl', limit: number) =>
    <Scalar
      label={label}
      value={card[field]}
      version={moodFieldVersion(card.fields, field)}
      max={limit}
      save={canEdit ? value => {
        if (field === 'sourceUrl' && !isMoodSource(value)) error('Enter a valid HTTP or HTTPS image source.');
        else save(field, value);
      } : undefined}
      undo={canEdit ? redo => undo(field, redo) : undefined}
    />;
  useLayoutEffect(() => { back.current?.focus({ preventScroll: true }); }, [card.id]);
  return <aside className="mb-inspector" aria-label={paneName + ' card details'}>
    <button type="button" className="btn mb-details-back" ref={back} onClick={close}>Back to cards</button>
    <h2>{card.title || (card.kind === 'section' ? 'Section details' : 'Image details')}</h2>
    <FieldConflicts
      fields={card.fields}
      currentOperation={field => field === 'assetId' ? card.assetOperation : undefined}
      labels={moodFieldLabels}
      formatValue={formatMoodFieldValue}
      renderValue={(field, value) => field === 'assetId' && typeof value === 'string'
        ? <ImageChoice projectId={projectId} assetId={value} /> : undefined}
      orderSummary={orderSummary}
      receipt={opId => new Date(receiptTime(doc, opId)).toLocaleString()}
      resolve={canEdit ? (field, value) => save(field, value) : undefined}
    />
    {input('Card title', 'title', 500)}
    <Note doc={doc} historyDoc={historyDoc} scope={scope} id={card.id} field="caption" label={paneName + ' caption'} editable={editable} canEdit={canEdit} />
    {card.kind === 'image' && <>
      {input('Alt text', 'alt', 2000)}
      <label className="mb-check" onClick={event => { if (!canEdit) event.preventDefault(); }}>
        <input
          type="checkbox"
          checked={card.decorative}
          aria-disabled={!canEdit}
          onClick={event => { if (!canEdit) event.preventDefault(); }}
          onKeyDown={event => { if (!canEdit && (event.key === ' ' || event.key === 'Enter')) event.preventDefault(); }}
          onChange={event => { if (canEdit) save('decorative', event.currentTarget.checked); }}
        /> Decorative image
      </label>
      {!card.decorative && !card.alt.trim() && <p>Add alt text or mark this image decorative.</p>}
      {input('Attribution', 'attribution', 2000)}
      {input('Source URL', 'sourceUrl', 2000)}
      {canEdit && <CropEditor card={card} canEdit={canEdit} save={value => save('crop', value)} error={error} />}
    </>}
    {children}
    <FieldHistory doc={doc} fields={card.fields} assetOperation={card.assetOperation} />
  </aside>;
}
