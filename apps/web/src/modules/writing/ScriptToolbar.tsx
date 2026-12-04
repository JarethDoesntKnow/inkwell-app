import { Bold, ChevronDown, Eye, EyeOff, HardDriveDownload, Italic, LayoutTemplate, Underline } from 'lucide-react';
import type { Command } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { screenplaySchema as schema } from '@inkwell/shared/kernel';
import type { Format } from '@inkwell/shared/modules/formatting';
import { currentLine } from '../../kernel/editor/lines.js';
import { setLineType } from '../../kernel/editor/setLineType.js';
import type { ReactNode } from 'react';
import { toggleDualDialogue, toggleMarkCmd } from './commands.js';

const MARKS = [
  { name: 'bold', label: 'Bold', Icon: Bold },
  { name: 'italic', label: 'Italic', Icon: Italic },
  { name: 'underline', label: 'Underline', Icon: Underline },
] as const;
const QUICK_ELEMENTS = [
  { id: 'scene', label: 'Scene' },
  { id: 'action', label: 'Action' },
  { id: 'character', label: 'Char' },
  { id: 'dialogue', label: 'Dial' },
  { id: 'parenthetical', label: 'Paren' },
] as const;
const DUAL_DIALOGUE = ':dual-dialogue';

/** Line type, text formatting, other modules' tools, script format and backup. */
export function ScriptToolbar({ view, format, canEdit, showNotes, onToggleNotes, tools, onSaveCopy, onFormat }: {
  view: EditorView;
  format: Format;
  canEdit: boolean;
  showNotes: boolean;
  onToggleNotes: () => void;
  /** Buttons contributed by other modules (the 'editor.toolbar' action slot). */
  tools?: ReactNode;
  onSaveCopy: () => void;
  onFormat: () => void;
}) {
  const line = currentLine(view.state);
  const { from, to, empty, $from } = view.state.selection;
  const isDual = !!line?.inColumns && $from.node(line.depth - 2).attrs.variant === 'dual';
  const type = line?.node.attrs.type as string | undefined;
  const quickElements = QUICK_ELEMENTS.filter((el) => !!format.elements[el.id]);
  const run = (command: Command) => {
    if (!canEdit || view.isDestroyed) return;
    command(view.state, (tr) => view.dispatch(tr), view);
    view.focus();
  };

  return (
    <div className="editor-toolbar" role="group" aria-label="Script tools">
      {canEdit && quickElements.length > 0 && (
        <div className="kb-only kb-quick-elements" role="group" aria-label="Quick line type">
          {quickElements.map((el) => (
            <button
              key={el.id}
              type="button"
              className={`btn small kb-el-btn${type === el.id ? ' on' : ''}`}
              disabled={!line}
              aria-pressed={type === el.id}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => run(setLineType(el.id))}
            >
              {el.label}
            </button>
          ))}
        </div>
      )}
      <select
        aria-label="Line type"
        value={type || ''}
        disabled={!canEdit || !line}
        onChange={(event) => run(event.target.value === DUAL_DIALOGUE ? toggleDualDialogue : setLineType(event.target.value))}
      >
        {(!type || !format.elements[type] || type === 'pagebreak') && <option value={type || ''} disabled>{type === 'pagebreak' ? 'Page Break' : 'Line type'}</option>}
        {Object.values(format.elements).filter((element) => element.id !== 'pagebreak').map((element) => (
          <option key={element.id} value={element.id}>{element.label}</option>
        ))}
        <optgroup label="Layout">
          <option value={DUAL_DIALOGUE} disabled={line?.inColumns && !isDual}>{isDual ? 'Remove dual dialogue' : 'Dual dialogue'}</option>
        </optgroup>
      </select>
      <div className="editor-mark-tools" role="group" aria-label="Text formatting">
        {MARKS.map(({ name, label, Icon }) => (
          <button
            key={name}
            type="button"
            className="icon-btn"
            disabled={!canEdit || !line}
            aria-label={label}
            aria-pressed={empty ? !!schema.marks[name].isInSet(view.state.storedMarks || $from.marks()) : view.state.doc.rangeHasMark(from, to, schema.marks[name])}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => run(toggleMarkCmd(name))}
          >
            <Icon size={15} />
          </button>
        ))}
      </div>
      {tools}
      <button type="button" className={`btn small editor-notes-btn${showNotes ? ' on' : ''}`} aria-pressed={showNotes} aria-label="Synopses" data-tooltip="Show or hide synopses, notes and sections for a clean read-through" onMouseDown={(e) => e.preventDefault()} onClick={onToggleNotes}>
        {showNotes ? <Eye size={14} /> : <EyeOff size={14} />} <span>Synopses</span>
      </button>
      <button type="button" className="btn small editor-format-btn" aria-label={`Script format: ${format.name}`} data-tooltip="Script format: screenplay, TV, stage play, A/V… Click to change" onClick={onFormat}>
        <LayoutTemplate size={14} /> <span>{format.name}</span>
      </button>
      <button type="button" className="btn small editor-save-btn" aria-label="Save a copy" data-tooltip="Download a script backup you can import into Inkwell" onClick={onSaveCopy}>
        <HardDriveDownload size={14} /> <span>Save a copy</span>
      </button>
      <button
        type="button"
        className="btn small kb-only kb-done-btn"
        aria-label="Hide keyboard"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          if (!view.isDestroyed) (view.dom as HTMLElement).blur();
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        }}
      >
        <ChevronDown size={15} /> <span>Done</span>
      </button>
    </div>
  );
}
