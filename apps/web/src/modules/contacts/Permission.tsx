import { useEffect, useRef, useState } from 'react';
import { openView } from '../../core/modules/navigation.js';
import { RetryButton } from '../../kernel/ui/RetryControl.js';
import { ContactDialog } from './Dialog.js';
import { api } from '../../lib/api.js';

export default function Permission({ projectId, allow, field, stale, blockedReason, close, confirm }: {
  projectId: string; allow: boolean; field: 'phone' | 'email'; stale: boolean; blockedReason?: string; close(): void; confirm(): void;
}) {
  type Impact = { count: number; releases: { id: string; sheetId: string; revision: number }[] };
  const [attempt, retry] = useState(0);
  const [retryingFor, setRetryingFor] = useState<string | null>(null);
  const [result, setResult] = useState<{ projectId: string; attempt: number; impact?: Impact }>();
  const confirmButton = useRef<HTMLButtonElement>(null);
  const current = result?.projectId === projectId && result.attempt === attempt ? result : undefined;
  const impact = current?.impact;
  const loading = !current;
  const failed = !!current && !impact;
  const showRetry = failed || (retryingFor === projectId && loading);
  useEffect(() => {
    let active = true;
    api<Impact>('projects/' + encodeURIComponent(projectId) + '/callsheets/releases').then(
      impact => { if (active) { setRetryingFor(null); setResult({ projectId, attempt, impact }); } },
      () => { if (active) { setRetryingFor(null); setResult({ projectId, attempt }); } });
    return () => { active = false; };
  }, [projectId, attempt]);
  return <ContactDialog title="Change public contact permission" onClose={close}>
    <p>{allow ? 'Allow' : 'Remove permission for'} the work {field} on approved public contact cards.</p>
    {stale && <p role="alert">The permission changed while you reviewed it. Close and reopen to review the current permission.</p>}
    {blockedReason && <p role="alert">{blockedReason}</p>}
    <p role="status">{impact ? `This project has ${impact.count} published ${impact.count === 1 ? 'release' : 'releases'}.` :
      current ? 'Release count is unavailable.' : 'Checking published releases…'}</p>
    <RetryButton
      visible={showRetry}
      busy={loading}
      label="Retry release count"
      fallbackRef={confirmButton}
      onRetry={() => { setRetryingFor(projectId); retry(attempt + 1); }}
    />
    <p>Existing releases and downloads may contain previously approved fields. You can revoke a release’s links in Call Sheets.</p>
    {!!impact?.releases.length && <details><summary>Open releases to manage links</summary>
      <ul>{impact.releases.map(release => <li key={release.id}>
        <button className="btn" onClick={() => {
          close();
          openView({ kind: 'callsheets.release', payload: { sheetId: release.sheetId, releaseId: release.id } });
        }}>Manage links for release {release.revision} · {release.sheetId.slice(0, 8)}</button>
      </li>)}</ul>
    </details>}
    <button ref={confirmButton} className="btn primary" aria-disabled={!impact || stale || !!blockedReason} onClick={() => { if (impact && !stale && !blockedReason) confirm(); }}>Confirm permission</button>
  </ContactDialog>;
}
