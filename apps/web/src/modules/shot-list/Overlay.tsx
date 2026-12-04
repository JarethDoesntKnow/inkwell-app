import { useLayoutEffect, useState } from 'react';
import { Decoration, DecorationSet } from 'prosemirror-view';
import type { EditorOverlayContext } from '../../core/modules/api.js';
import { ActionHost } from '../../core/modules/hosts.js';
import { useStore } from '../../lib/store.js';
import { useShots } from './data.js';
import { openShots, requestShot, selectedLines } from './selection.js';
import './shots.css';

export default function Overlay({ docId, view, canEdit }: EditorOverlayContext) {
  const projectId = useStore(state => state.projectId);
  const { projection } = useShots(projectId, docId);
  const [show, setShow] = useState(false);
  const shots = projection?.active ?? [];
  useLayoutEffect(() => {
    const marked = new Set(shots.flatMap(shot => shot.refs.map(ref => ref.lineId)));
    if (view.isDestroyed) return;
    const previous = view.props.decorations;
    view.setProps({
      decorations(state) {
        const decorations: Decoration[] = [];
        state.doc.descendants((node, pos) => {
          if (node.type.name === 'line' && marked.has(node.attrs.id)) {
            decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: 'shot-mark' }));
          }
        });
        return DecorationSet.create(state.doc, decorations);
      },
    });
    return () => { if (!view.isDestroyed) view.setProps({ decorations: previous }); };
  }, [projection, view]);
  const lines = new Set(selectedLines(view));
  const linked = shots.filter(shot => shot.refs.some(ref => lines.has(ref.lineId)));
  return <div className="shot-overlay" onMouseDown={event => event.preventDefault()}>
    <button className="btn small" onClick={() => openShots(docId)}>Shot list</button>
    <ActionHost slot="shot-list.overlay-actions" docId={docId} quiet />
    {canEdit && <button className="btn small" onClick={() => requestShot(docId, view)}>Create shot from selection</button>}
    {linked.length > 0 && <button className="btn small" aria-expanded={show} onClick={() => setShow(value => !value)}>Shots on selection ({linked.length})</button>}
    {show && linked.map(shot => <button className="btn small" key={shot.id} onClick={() => openShots(docId, shot.id)}>{shot.label} {shot.title || 'Untitled'}</button>)}
  </div>;
}
