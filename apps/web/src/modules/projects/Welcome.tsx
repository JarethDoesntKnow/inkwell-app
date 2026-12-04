import { newDocument } from '../../kernel/document/createDocument.js';
import { FilePlus2, FileText, FolderPlus, Network, StickyNote, Trash2, Upload, Users, Keyboard } from 'lucide-react';
import { useStore } from '../../lib/store.js';
import { plural, screenTime } from '../../lib/format.js';
import { deleteDocument, deleteProject } from './actions.js';
import { navigate } from '../../kernel/navigation/location.js';

export function Welcome() {
  const projectId = useStore((s) => s.projectId);
  const projects = useStore((s) => s.projects);
  const me = useStore((s) => s.me);
  const project = projects.find((p) => p.id === projectId);
  if (!project)
    return (
      <div className="view-body">
        <div className="welcome">
          <div className="row">
            <h1 className="grow">Welcome back{me ? `, ${me.name.split(' ')[0]}` : ''}</h1>
            <button className="btn primary" onClick={() => useStore.setState({ modal: { kind: 'newproject' } })}>
              <FilePlus2 size={15} /> New project
            </button>
          </div>
          {!projects.length && (
            <div className="card">
              <p style={{ marginTop: 0 }}>Projects hold your scripts, notes, mind maps, characters and locations. Start one from a template: feature, multi-cam or single-cam TV, stage play, A/V or multi-column.</p>
              <button className="btn primary" onClick={() => useStore.setState({ modal: { kind: 'newproject' } })}>Create your first project</button>
            </div>
          )}
          <div className="project-grid">
            {projects.map((p) => (
              <div key={p.id} className="project-card-wrap">
                <button className="project-card" onClick={() => navigate(`/p/${p.id}`)}>
                  <strong>{p.name}</strong>
                  <span className="muted" style={{ fontSize: 12 }}>
                    {plural(p.documents.filter((d) => d.kind !== 'folder').length, 'document')} · {p.role}
                    {p.folder ? ` · ${p.folder}` : ''}
                  </span>
                  <span className="faint" style={{ fontSize: 12 }}>Updated {new Date(p.updatedAt).toLocaleDateString()}</span>
                </button>
                {p.role === 'owner' && (
                  <button className="icon-btn card-delete" aria-label={`Delete project ${p.name}`} data-tooltip="Delete project" onClick={() => deleteProject(p)}>
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            ))}
          </div>
          <p className="faint" style={{ fontSize: 13 }}>
            <Keyboard size={13} /> <kbd>Ctrl/⌘ P</kbd> command palette · <kbd>Ctrl/⌘ O</kbd> quick switcher · <kbd>Ctrl/⌘ /</kbd> shortcuts
          </p>
        </div>
      </div>
    );
  const canEdit = project.role === 'owner' || project.role === 'editor';
  const docs = project.documents.filter((d) => d.kind !== 'folder').sort((a, b) => b.updatedAt - a.updatedAt);
  const open = (d: (typeof docs)[number]) => useStore.getState().openTab({ kind: d.kind === 'notes' ? 'notes' : d.kind === 'mindmap' ? 'mindmap' : 'script', docId: d.id });
  return (
    <div className="view-body">
      <div className="welcome">
        <h1>{project.name}</h1>
        {canEdit && (
          <div className="row wrap">
            <button className="btn primary" onClick={() => void newDocument('script')}><FilePlus2 size={15} /> New script</button>
            <button className="btn" onClick={() => void newDocument('notes')}><StickyNote size={15} /> New note</button>
            <button className="btn" onClick={() => void newDocument('mindmap')}><Network size={15} /> New mind map</button>
            <button className="btn" onClick={() => useStore.setState({ modal: { kind: 'prompt', title: 'New folder', label: 'Folder name', value: 'New folder', onSubmit: (n) => void newDocument('folder', null, undefined, n) } })}><FolderPlus size={15} /> Folder</button>
            <button className="btn" onClick={() => window.dispatchEvent(new CustomEvent('inkwell:import'))}><Upload size={15} /> Import</button>
            <button className="btn" onClick={() => useStore.setState({ modal: { kind: 'share' } })}><Users size={15} /> Share</button>
            {project.role === 'owner' && <button className="btn danger" onClick={() => deleteProject(project)}><Trash2 size={15} /> Delete project</button>}
          </div>
        )}
        <div className="section-title" style={{ padding: 0 }}>Recent documents</div>
        <div className="project-grid">
          {docs.map((d) => (
            <div key={d.id} className="project-card-wrap">
              <button className="project-card" onClick={() => open(d)}>
                <span className="row">
                  {d.kind === 'notes' ? <StickyNote size={14} /> : d.kind === 'mindmap' ? <Network size={14} /> : <FileText size={14} />}
                  <strong>{d.name}</strong>
                </span>
                <span className="faint" style={{ fontSize: 12 }}>Edited {new Date(d.updatedAt).toLocaleString()}</span>
              </button>
              {canEdit && (
                <button className="icon-btn card-delete" aria-label={`Delete ${d.name}`} data-tooltip="Delete" onClick={() => deleteDocument(d)}>
                  <Trash2 size={14} />
                </button>
              )}
            </div>
          ))}
          {!docs.length && <div className="muted">No documents yet.</div>}
        </div>
      </div>
    </div>
  );
}
