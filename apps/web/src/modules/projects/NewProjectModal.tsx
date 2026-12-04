import { refreshProjects } from '../../kernel/document/refreshProject.js';
import { useState } from 'react';
import { TEMPLATE_LIST } from '@inkwell/shared/modules/formatting';
import { ModalFrame } from '../../kernel/ui/ModalFrame.js';
import { navigate } from '../../kernel/navigation/location.js';
import { useStore } from '../../lib/store.js';
import { api } from '../../lib/api.js';

export function NewProjectModal({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const [template, setTemplate] = useState('feature');
  const [folder, setFolder] = useState('');
  const [busy, setBusy] = useState(false);
  const create = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await api<{ project: { id: string; documents: { id: string }[] } }>('projects', { body: { name: name || 'Untitled Project', template, folder } });
      await refreshProjects();
      onClose();
      navigate(`/p/${r.project.id}${r.project.documents[0] ? `/d/${r.project.documents[0].id}` : ''}`);
    } catch (e) {
      useStore.getState().toast((e as Error).message, 'error');
      setBusy(false);
    }
  };
  return (
    <ModalFrame title="New project" onClose={onClose} className="wide" foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={create} aria-disabled={busy} aria-busy={busy}>Create project</button></>}>
      <div className="modal-body">
        <div className="row wrap">
          <label className="field grow">
            <span>Title</span>
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="My Screenplay" onKeyDown={(e) => e.key === 'Enter' && create()} />
          </label>
          <label className="field">
            <span>Folder (optional)</span>
            <input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="e.g. Features" />
          </label>
        </div>
        <div className="field">
          <span>Template</span>
          <div className="template-grid" role="radiogroup" aria-label="Template">
            {TEMPLATE_LIST.map((t) => (
              <button key={t.id} role="radio" aria-checked={template === t.id} className={`template-opt ${template === t.id ? 'selected' : ''}`} onClick={() => setTemplate(t.id)}>
                <strong>{t.name}</strong>
                <small>{t.description}</small>
              </button>
            ))}
          </div>
        </div>
      </div>
    </ModalFrame>
  );
}
