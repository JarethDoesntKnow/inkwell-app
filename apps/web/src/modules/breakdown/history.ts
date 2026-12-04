import * as Y from 'yjs';
import { elementRecordsById, elementKey, patchElement, BREAKDOWN_MAP, ELEMENT_ALIASES_MAP, ELEMENT_FIELDS, type ElementField, type ElementRecord } from '@inkwell/shared/modules/breakdown';

/** Origin of breakdown edits made in this window: only these are undone by this window's Undo. */
export const BREAKDOWN_ORIGIN = 'breakdown-edit';
/** Origin of the field writes Undo and Redo make (not recorded as steps). */
const HISTORY_ORIGIN = 'breakdown-history';

/** One element field a step changed: the value before and after (undefined: the element did not exist). */
type FieldChange = { id: string; field: ElementField; before?: string; after?: string };
/** `yjs`: the step has an item on the Y.UndoManager stack; `fields`: element field changes, undone by new writes. */
type Step = { yjs: boolean; fields: FieldChange[]; blocked?: boolean };
type Snapshot = Record<string, ElementRecord>;

/**
 * Per-person history for project-only breakdown edits, including renames.
 * Element fields are outside the Y.UndoManager: field entries only ever move
 * forward, so undoing or redoing a field edit writes the previous or next
 * value as a new write (never deleting a key other entries may have seen).
 */
export class BreakdownHistory {
  readonly manager: Y.UndoManager;
  readonly undoStack: Step[] = [];
  readonly redoStack: Step[] = [];
  /** Set while undoing or redoing, so those changes are not recorded as new steps. */
  applying = false;
  private editing = false;
  private added = false;

  constructor(private project: Y.Doc) {
    this.manager = new Y.UndoManager([project.getMap(BREAKDOWN_MAP), project.getMap('elements'), project.getMap(ELEMENT_ALIASES_MAP), project.getMap('elementFormerNames')], { trackedOrigins: new Set([BREAKDOWN_ORIGIN]) });
    this.manager.on('stack-item-added', (e: { type: 'undo' | 'redo' }) => {
      if (this.applying || e.type !== 'undo') return;
      if (this.editing) { this.added = true; return; }
      this.undoStack.push({ yjs: true, fields: [] });
      this.redoStack.length = 0;
    });
  }

  /** Run `fn` as one tracked step. */
  edit<T>(project: Y.Doc, fn: () => T): T {
    if (this.editing) return fn();
    this.manager.stopCapturing();
    const before = elementRecordsById(project, false);
    let out!: T;
    this.editing = true;
    this.added = false;
    try {
      project.transact(() => {
        out = fn();
        this.manager.addToScope(noteTexts(project));
      }, BREAKDOWN_ORIGIN);
    } finally {
      this.editing = false;
    }
    this.manager.stopCapturing();
    const fields = fieldChanges(before, elementRecordsById(project, false));
    if (this.added || fields.length) {
      this.undoStack.push({ yjs: this.added, fields });
      this.redoStack.length = 0;
    }
    return out;
  }

  undo() {
    const step = this.undoStack.pop();
    if (!step) return;
    this.applying = true;
    try {
      const before = duplicateNames(this.project);
      const prior = elementRecordsById(this.project, false);
      if (step.yjs) this.manager.undo();
      // a field goes back only if it still holds what this step wrote (a later edit by anyone stays)
      this.writeFields([...step.fields].reverse(), (c) => c.after, (c) => c.before);
      // A name reused by another element must remain theirs.
      if ([...duplicateNames(this.project)].some(name => !before.has(name))) {
        this.restoreFields(prior, step.fields);
        if (step.yjs) {
          this.manager.redo();
          this.manager.undoStack.pop();
        }
        step.blocked = true;
      }
    } finally {
      this.applying = false;
    }
    if (!step.blocked) this.redoStack.push(step);
  }

  redo() {
    const step = this.redoStack.pop();
    if (!step) return;
    this.applying = true;
    try {
      if (!step.blocked) {
        if (step.yjs) this.manager.redo();
        this.writeFields(step.fields, (c) => c.before, (c) => c.after);
      }
    } finally {
      this.applying = false;
    }
    this.undoStack.push(step);
  }

  /**
   * Write `to` for each change whose field still holds `from`. A change from or to a missing
   * element (created or removed by the step) is written whenever the element exists again.
   */
  private writeFields(changes: FieldChange[], from: (c: FieldChange) => string | undefined, to: (c: FieldChange) => string | undefined) {
    if (!changes.length) return;
    this.project.transact(() => {
      for (const c of changes) {
        const value = to(c), expected = from(c);
        const r = elementRecordsById(this.project, false)[c.id];
        if (!r || (expected !== undefined && r[c.field] !== expected)) continue;
        if (value === undefined && (c.field === 'name' || r[c.field] === undefined)) continue;
        patchElement(this.project, c.id, { name: r.name, category: r.category }, { [c.field]: value ?? '' });
      }
    }, HISTORY_ORIGIN);
  }

  /** Put the changed fields back to their values in `prior` (when an undo has to be withdrawn). */
  private restoreFields(prior: Snapshot, changes: FieldChange[]) {
    this.project.transact(() => {
      for (const c of changes) {
        const r = elementRecordsById(this.project, false)[c.id], value = prior[c.id]?.[c.field];
        if (!r || value === undefined || r[c.field] === value) continue;
        patchElement(this.project, c.id, { name: r.name, category: r.category }, { [c.field]: value });
      }
    }, HISTORY_ORIGIN);
  }

  stopCapturing() {
    this.manager.stopCapturing();
  }

  addToScope(types: Y.AbstractType<unknown>[]) {
    this.manager.addToScope(types as never);
  }
}

function fieldChanges(before: Snapshot, after: Snapshot): FieldChange[] {
  const out: FieldChange[] = [];
  for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
    for (const field of ELEMENT_FIELDS) {
      const b = before[id]?.[field], a = after[id]?.[field];
      if (b !== a) out.push({ id, field, before: b, after: a });
    }
  }
  return out;
}

const histories = new WeakMap<Y.Doc, BreakdownHistory>();

export function breakdownHistory(project: Y.Doc): BreakdownHistory {
  let h = histories.get(project);
  if (!h) {
    h = new BreakdownHistory(project);
    histories.set(project, h);
    project.on('destroy', () => {
      h!.manager.destroy();
      histories.delete(project);
    });
  }
  return h;
}

/** The shared texts holding sheet notes (one per sheet, created as notes are written). */
function noteTexts(project: Y.Doc): Y.Text[] {
  return [...project.share.keys()].filter((k) => k.startsWith('bdnote:')).flatMap((k) => {
    try {
      return [project.getText(k)];
    } catch {
      return [];
    }
  });
}

/**
 * Run a breakdown edit so it can be undone. Moving or discarding a sheet also
 * changes its notes, so the note texts touched are part of the same step.
 */
export function breakdownEdit<T>(project: Y.Doc, fn: () => T): T {
  return breakdownHistory(project).edit(project, fn);
}

function duplicateNames(project: Y.Doc): Set<string> {
  const seen = new Set<string>(), duplicates = new Set<string>();
  for (const r of Object.values(elementRecordsById(project, false))) {
    const name = elementKey(r.category, r.name);
    if (seen.has(name)) duplicates.add(name);
    seen.add(name);
  }
  return duplicates;
}
