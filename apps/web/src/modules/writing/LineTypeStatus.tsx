import { useMenuFocus } from '../../kernel/ui/useMenuFocus.js';
import { useLayoutEffect, useState } from 'react';
import { resolveFormat } from '@inkwell/shared/modules/formatting';
import type { StatusContext } from '../../core/modules/api.js';
import { useStore } from '../../lib/store.js';
import { setLineType } from '../../kernel/editor/setLineType.js';

export default function LineTypeStatus({ docId, meta }: StatusContext) {
  const cursor = useStore(s => s.cursor);
  const role = useStore(s => s.projects.find(project => project.id === s.projectId)?.role);
  const view = useStore(s => s.activeView);
  const canEdit = (role === 'owner' || role === 'editor') && !!view?.editable;

  const [typeMenu, setTypeMenu] = useState<HTMLButtonElement | null>(null);
  const menuFocus = useMenuFocus(typeMenu, () => setTypeMenu(null));
  useLayoutEffect(() => {
    if (!canEdit && typeMenu) menuFocus.dismiss();
  }, [canEdit, typeMenu]);
  if (!cursor || cursor.docId !== docId || !meta) return null;
  const fmt = resolveFormat(meta);
  return <>
    {(
      <div style={{ position: 'relative' }}>
        <button className="item" onClick={event => { if (canEdit) setTypeMenu(typeMenu ? null : event.currentTarget); }} aria-disabled={!canEdit} aria-expanded={canEdit && !!typeMenu} data-tooltip="Element type (Tab to cycle)" aria-haspopup="menu">
          {fmt.elements[cursor.lineType]?.label || cursor.lineType}
        </button>
        {canEdit && typeMenu && (
          <div ref={menuFocus.ref} onKeyDown={menuFocus.onKeyDown} className="context-menu" style={{ bottom: 26, top: 'auto', position: 'absolute' }} role="menu" onMouseLeave={menuFocus.dismiss}>
            {fmt.order.map((t) => (
              <button
                key={t}
                className="menu-item"
                role="menuitem"
                onClick={() => {
                  menuFocus.dismiss();
                  if (view?.editable) {
                    setLineType(t)(view.state, view.dispatch);
                    view.focus();
                  }
                }}
              >
                {fmt.elements[t].label}
                {fmt.elements[t].key && <kbd style={{ marginLeft: 'auto' }}>⌥{fmt.elements[t].key}</kbd>}
              </button>
            ))}
          </div>
        )}
      </div>
    )}
  </>;
}
