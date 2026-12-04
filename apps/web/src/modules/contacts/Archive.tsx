import { parseProjectContactsArchive } from '@inkwell/shared/modules/contacts';
import { useRef, useState } from 'react';
import { ContactDialog } from './Dialog.js';
import { api } from '../../lib/api.js';

export default function Archive({ endpoint, projectId, owner, close }: { endpoint: string; projectId: string; owner: boolean; close(): void }) {
  const [review, setReview] = useState<{ name: string; body: ReturnType<typeof parseProjectContactsArchive> }>();
  const [reading, setReading] = useState(false);
  const selection = useRef(0);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  return <ContactDialog title="Private Contacts archive" onClose={close}>
    <p>Private archives include work details, production notes, archived people and assignments.</p>
    <a className="btn" href={endpoint + 'archive'} download="contacts.json">Download private archive</a>
    {owner && <>
      <h2>Restore Contacts</h2>
      <p>Restoring replaces the directory with a private archive from this project.</p>
      <label className="field" onClick={event => { if (busy) event.preventDefault(); }}>Contacts archive<input type="file" accept=".json,application/json"
        aria-disabled={busy}
        onClick={event => { if (busy) event.preventDefault(); }}
        onKeyDown={event => { if (busy && (event.key === 'Enter' || event.key === ' ')) event.preventDefault(); }}
        onChange={async event => {
          if (busy) return;
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          const request = ++selection.current;
          setReview(undefined); setError(''); setMessage('');
          setReading(!!file);
          if (!file) return;
          try {
            if (file.size > 64 * 1024 * 1024) throw new Error('The archive exceeds the size limit.');
            const body = parseProjectContactsArchive(JSON.parse(await file.text()), projectId);
            if (selection.current === request) setReview({ name: file.name, body });
          } catch (error) {
            if (selection.current === request) setError(file.name + ' could not be restored. ' + (error as Error).message);
          } finally {
            if (selection.current === request) setReading(false);
          }
        }} /></label>
      {review && <p>Selected archive: {review.name}</p>}
      <button className="btn" aria-disabled={!review || reading || busy} onClick={async () => {
        if (!review || reading || busy) return;
        setBusy(true);
        setMessage('Restoring Contacts…');
        setError('');
        try {
          await api(endpoint + 'archive', { method: 'POST', body: review.body });
          setMessage('Contacts restored.');
          setReview(undefined);
        } catch (error) { setMessage(''); setError(review.name + ' could not be restored. ' + (error as Error).message); }
        finally { setBusy(false); }
      }}>Restore Contacts from archive</button>
      <p role="status">{reading ? 'Checking archive…' : message}</p>
      {error && <p role="alert">{error}</p>}
    </>}
  </ContactDialog>;
}
