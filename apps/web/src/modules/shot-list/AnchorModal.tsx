import { useState } from 'react';
import { anchorShot, presets, shotSelection } from '@inkwell/shared/modules/shot-list';
import { lineText, ydocToScript } from '@inkwell/shared/kernel';
import { shotSources } from '@inkwell/shared/modules/shot-list';
import { ModalFrame } from '../../kernel/ui/ModalFrame.js';
import { useStore } from '../../lib/store.js';
import { mayEdit, useShots } from './data.js';
import { edit } from './history.js';
import { openShots } from './selection.js';

export interface AnchorPayload { docId: string; sceneId: string; lineIds: string[]; shotId?: string; preview?: string }

export default function AnchorModal({ value, onClose }: { value: AnchorPayload; onClose: () => void }) {
  const projectId = useStore(state => state.projectId);
  const { source, project, script, projection } = useShots(projectId, value.docId);
  const [ids, setIds] = useState(value.lineIds);
  const choosing = !!value.shotId && !value.lineIds.length;
  const [fields, setFields] = useState({ size: 'unspecified', angle: 'unspecified', movement: 'unspecified' });
  const [title, setTitle] = useState('');
  const [error, setError] = useState('');
  const scene = source?.snapshots.get(value.sceneId);
  function save() {
    if (!project || !script || !mayEdit(project) || script.readOnly) return setError('Editing access has changed.');
    const user = useStore.getState().me?.id;
    try {
      const latest = shotSources(ydocToScript(script.ydoc));
      const locked = (id: string) => !!latest.lines.get(id)?.lockedBy && latest.lines.get(id)?.lockedBy !== user;
      const verified = shotSelection(latest, ids, locked);
      if (verified.lineIds.length !== ids.length || verified.sceneId !== value.sceneId) {
        throw new Error('The source changed. Select the shot’s lines again.');
      }
      let id = '';
      edit(project.ydoc, value.docId, origin => {
        id = anchorShot(project.ydoc, value.docId, latest, ids, locked, value.shotId ? { shotId: value.shotId } : { title, fields }, origin);
      });
      onClose();
      openShots(value.docId, id);
    } catch (exception) { setError((exception as Error).message); }
  }
  const ordinal = (projection?.shots.filter(shot => shot.sceneId === value.sceneId && !shot.deleted).length ?? 0) + 1;
  const saveBlocked = !scene || !ids.length || !mayEdit(project);
  return <ModalFrame title={value.shotId ? 'Relink shot' : 'Create shot from selection'} onClose={onClose}>
    <form className="modal-body col shot-anchor" onSubmit={event => { event.preventDefault(); if (!saveBlocked) save(); }}>
      {scene ? <h2 className="mono">{scene.number}{value.shotId ? '' : '-' + ordinal} {scene.heading}</h2> : <p>Loading source…</p>}
      {value.preview && <blockquote>{value.preview}</blockquote>}
      {choosing ? <fieldset><legend>Source lines</legend><div className="shot-line-picker">
        {source?.scenes.find(scene => scene.id === value.sceneId)?.lineIds.filter(id => source.printable.has(id)).map(id => (
          <label className="check" key={id}><input type="checkbox" checked={ids.includes(id)} onChange={event => {
            setIds(event.target.checked ? [...ids, id] : ids.filter(item => item !== id));
          }} /> {lineText(source.lines.get(id)!)}</label>
        ))}
      </div></fieldset> : <ul>{ids.map(id => {
        const line = source?.lines.get(id);
        return <li key={id}>{line ? lineText(line) : 'Source line unavailable'}</li>;
      })}</ul>}
      {value.shotId ? <p>Relinking records this selection as the reviewed source.</p>
        : <div className="shot-fields"><label>Title <input value={title} maxLength={120} onChange={event => setTitle(event.target.value)} /></label>
          {Object.entries(presets).map(([field, choices]) => <label key={field}>{field[0].toUpperCase() + field.slice(1)}
            <select value={fields[field as keyof typeof fields]} onChange={event => setFields({ ...fields, [field]: event.target.value })}>
              {choices.map(choice => <option key={choice}>{choice}</option>)}</select></label>)}
        </div>}
      {error && <p role="alert">{error}</p>}
      <div className="row"><button className="btn primary" aria-disabled={saveBlocked}>{value.shotId ? 'Relink' : 'Save shot'}</button>
        <button className="btn" type="button" onClick={onClose}>Cancel</button></div>
    </form>
  </ModalFrame>;
}
