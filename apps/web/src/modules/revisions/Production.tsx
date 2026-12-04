import { documentPresentation } from '../../kernel/document/presentation.js';
import { useMemo, useState } from 'react';
import { GitBranch, Check, X } from 'lucide-react';
import { REVISION_SEQUENCE } from '@inkwell/shared/modules/revisions';
import { allLines, lineText } from '@inkwell/shared/kernel';
import { writeMeta } from '@inkwell/shared/kernel';
import { useDoc } from '../../kernel/sync/useDoc.js';
import { useMeta } from '../../lib/hooks.js';
import { useModel } from '../../kernel/document/useModel.js';
import { useStore } from '../../lib/store.js';
import { api } from '../../lib/api.js';
import { ActionHost } from '../../core/modules/hosts.js';
import { decideRevisions, resumeTracking, startRevision, stopTracking } from './actions.js';
import { focusLine, viewsFor } from '../../kernel/editor/registry.js';
import { plural } from '../../lib/format.js';

export function RevisionsPanel({ docId }: { docId: string }) {
  const conn = useModel(useDoc(`doc:${docId}`));
  const [meta] = useMeta(conn?.ydoc);
  const prefs = useStore((s) => s.prefs);
  const project = useStore((s) => s.projects.find((p) => p.id === s.projectId));
  const admin = !!project?.revisionAdmin || project?.role === 'owner';
  if (!conn || !meta) return null;
  const drafts = meta.revisions?.drafts || [];
  const current = drafts.find((d) => d.id === meta.revisions?.current);
  const next = REVISION_SEQUENCE[Math.min(drafts.length + 1, REVISION_SEQUENCE.length - 1)];
  const revised = new Map<string, number>();
  let scene = '';
  for (const l of allLines(conn.script)) {
    if (l.type === 'scene') scene = l.id;
    if (l.runs.some((r) => r.rev)) revised.set(scene || l.id, (revised.get(scene || l.id) || 0) + 1);
  }
  const scenes = conn.script.blocks.filter((b) => b.kind === 'line' && b.type === 'scene');
  const layout = documentPresentation().revisionLayout(conn.script);
  const revisedPages = layout.pages.filter((p) => p.revisions.length).map((p) => p.label);
  return (
    <div className="col" style={{ padding: 10, gap: 12 }}>
      <div className="card col">
        <div className="row">
          <GitBranch size={16} />
          <strong className="grow">{current ? `Tracking: ${current.name}` : 'Not tracking changes'}</strong>
          {current && <span className="dot" style={{ background: current.color, width: 12, height: 12 }} />}
        </div>
        <p className="muted" style={{ margin: 0, fontSize: 12 }}>
          {current ? 'New and changed text is marked in this color with an asterisk in the margin; deletions are kept until accepted.' : 'Start a revision to mark changes with the next color in the industry sequence.'}
        </p>
        {admin ? (
          <div className="row wrap">
            <button className="btn small primary" onClick={() => void startRevision()}>
              <span className="dot" style={{ background: next.color }} /> Start {next.name} revision
            </button>
            {current ? <button className="btn small" onClick={stopTracking}>Pause tracking</button> : drafts.length > 0 && <button className="btn small" onClick={() => void resumeTracking()}>Resume {drafts[drafts.length - 1].name}</button>}
          </div>
        ) : (
          <p className="faint" style={{ margin: 0, fontSize: 12 }}>Only revision admins can start revisions or accept/reject changes. Ask the project owner for revision-admin permission.</p>
        )}
      </div>
      <div>
        <div className="section-title" style={{ padding: '0 0 6px' }}>Drafts</div>
        <div className="row" style={{ gap: 6 }}>
          <span className="dot" style={{ background: '#fff', border: '1px solid var(--border-strong)' }} /> <span className="grow">White (original)</span>
        </div>
        {drafts.map((d) => (
          <div key={d.id} className="row" style={{ gap: 6, padding: '4px 0' }}>
            <span className="dot" style={{ background: d.color }} />
            <span className="grow">
              {d.name} <span className="faint">{d.date}</span>
            </span>
            {admin && (
              <>
                <button className="icon-btn" data-tooltip={`Accept ${d.name} changes`} aria-label={`Accept ${d.name}`} onClick={() => void decideRevisions('accept', d.id)}>
                  <Check size={14} />
                </button>
                <button className="icon-btn" data-tooltip={`Reject ${d.name} changes`} aria-label={`Reject ${d.name}`} onClick={() => void decideRevisions('reject', d.id)}>
                  <X size={14} />
                </button>
              </>
            )}
          </div>
        ))}
        {admin && drafts.length > 0 && (
          <div className="row" style={{ marginTop: 6 }}>
            <button className="btn small" onClick={() => void decideRevisions('accept')}>Accept all</button>
            <button className="btn small danger" onClick={() => void decideRevisions('reject')}>Reject all</button>
          </div>
        )}
      </div>
      <label className="check">
        <input type="checkbox" className="toggle" checked={prefs.showDeleted} onChange={(e) => useStore.getState().setPrefs({ showDeleted: e.target.checked })} /> Show deleted text
      </label>
      <label className="check">
        <input type="checkbox" className="toggle" checked={!!meta.revisions?.headerAllPages} disabled={!admin} onChange={(e) => writeMeta(conn.ydoc, { revisions: { drafts, ...meta.revisions, headerAllPages: e.target.checked } })} /> Revision header on every page
      </label>
      <ActionHost slot="revisions.controls" docId={docId} quiet />
      {revised.size > 0 && (
        <div>
          <div className="section-title" style={{ padding: '0 0 6px' }}>Revised scenes</div>
          {[...revised.entries()].map(([id, n]) => {
            const s = scenes.find((x) => x.id === id);
            return (
              <div key={id} className="outline-item" onClick={() => focusLine(docId, id)} role="button" tabIndex={0}>
                <span className="num">{layout.sceneNumbers.get(id)}</span>
                <span className="label">{s && s.kind === 'line' ? lineText(s) : 'Before first scene'}</span>
                <span className="len">{n} line{n === 1 ? '' : 's'}</span>
              </div>
            );
          })}
          <p className="faint" style={{ fontSize: 12 }}>Revised pages: {revisedPages.join(', ')}</p>
        </div>
      )}
    </div>
  );
}
