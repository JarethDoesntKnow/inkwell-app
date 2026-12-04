import { useState } from 'react';
import { ModalFrame } from '../../kernel/ui/ModalFrame.js';
import { navigate } from '../../kernel/navigation/location.js';
import { api } from '../../lib/api.js';

export function UnlockModal({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const submit = async () => {
    try {
      await api(`projects/${projectId}/unlock`, { body: { password: pw } });
      onClose();
      location.reload();
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <ModalFrame title="Password protected project" onClose={() => { onClose(); navigate('/'); }} foot={<button className="btn primary" onClick={submit}>Unlock</button>}>
      <div className="modal-body">
        <label className="field">
          <span>Project password</span>
          <input type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} />
        </label>
        {err && <div className="danger-text" role="alert">{err}</div>}
      </div>
    </ModalFrame>
  );
}
