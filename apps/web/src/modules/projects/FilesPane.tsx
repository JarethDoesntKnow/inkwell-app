import { useMenuFocus } from '../../kernel/ui/useMenuFocus.js';
import { newDocument } from '../../kernel/document/createDocument.js';
import { refreshProject, refreshProjects } from '../../kernel/document/refreshProject.js';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, FilePlus2, FileText, Folder, FolderPlus, Network, NotebookPen, Pencil, Plus, StickyNote, Trash2, Upload, Users, ArrowLeft, Copy } from 'lucide-react';
import { useStore, type DocSummary } from '../../lib/store.js';
import { api } from '../../lib/api.js';
import { navigate } from '../../kernel/navigation/location.js';
import { deleteDocument, deleteProject } from './actions.js';
import { newId } from '@inkwell/shared/kernel';

function docIcon(d: DocSummary, open: boolean) {
  if (d.kind === 'folder') return open ? <ChevronDown size={14} /> : <ChevronRight size={14} />;
  if (d.kind === 'notes') return <StickyNote size={14} />;
  if (d.kind === 'mindmap') return <Network size={14} />;
  return <FileText size={14} />;
}

export function FilesPane() {
  const projectId = useStore((s) => s.projectId);
  const projects = useStore((s) => s.projects);
  const project = projects.find((p) => p.id === projectId);
  if (!project) return <ProjectList />;
  return <ProjectTree />;
}

function ProjectList() {
  const projects = useStore((s) => s.projects);
  const groups = useMemo(() => {
    const m = new Map<string, typeof projects>();
    for (const p of projects) m.set(p.folder || '', [...(m.get(p.folder || '') || []), p]);
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [projects]);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  return (
    <div>
      <div className="sidebar-head">
        <span className="grow">Projects</span>
        <button className="icon-btn" aria-label="New project" data-tooltip="New project" onClick={() => useStore.setState({ modal: { kind: 'newproject' } })}>
          <Plus size={15} />
        </button>
      </div>
      <div className="tree">
        {!projects.length && <div className="empty">No projects yet.</div>}
        {groups.map(([folder, ps]) => (
          <div key={folder}>
            {folder && (
              <div className="tree-item" onClick={() => setOpen({ ...open, [folder]: !open[folder] })}>
                {open[folder] === false ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                <Folder size={14} />
                <span className="name">{folder}</span>
              </div>
            )}
            {open[folder] !== false && (
              <div className={folder ? 'tree-children' : ''}>
                {ps.map((p) => (
                  <div key={p.id} className="tree-item" onClick={() => navigate(`/p/${p.id}`)}>
                    <NotebookPen size={14} />
                    <span className="name" role="button" tabIndex={0} aria-label={`Open project ${p.name}`}>{p.name}</span>
                    <span className="faint" style={{ fontSize: 11 }}>{p.role}</span>
                    {p.role === 'owner' && (
                      <span className="actions">
                        <button className="icon-btn" aria-label={`Delete project ${p.name}`} data-tooltip="Delete project" onClick={(e) => { e.stopPropagation(); deleteProject(p); }}>
                          <Trash2 size={13} />
                        </button>
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function ProjectTree() {
  const project = useStore((s) => s.projects.find((p) => p.id === s.projectId))!;
  const activeDocId = useStore((s) => s.activeDocId);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => JSON.parse(localStorage.getItem(`inkwell:tree:${project.id}`) || '{}'));
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<null | { x: number; y: number; doc: DocSummary; opener: HTMLElement }>(null);
  const menuFocus = useMenuFocus(menu?.opener ?? null, () => setMenu(null), menu);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const dragDoc = useRef<string | null>(null);
  const canEdit = project.role === 'owner' || project.role === 'editor';
  const previouslyEditable = useRef(canEdit);
  useLayoutEffect(() => {
    if (previouslyEditable.current && !canEdit && menu) menuFocus.dismiss();
    previouslyEditable.current = canEdit;
  }, [canEdit, menu]);
  useEffect(() => {
    localStorage.setItem(`inkwell:tree:${project.id}`, JSON.stringify(collapsed));
  }, [collapsed, project.id]);
  const children = (parent: string | null) => project.documents.filter((d) => (d.parentId || null) === parent).sort((a, b) => (a.kind === 'folder' ? 0 : 1) - (b.kind === 'folder' ? 0 : 1) || a.sort - b.sort || a.name.localeCompare(b.name));
  const open = (d: DocSummary) => {
    if (d.kind === 'folder') return setCollapsed({ ...collapsed, [d.id]: !collapsed[d.id] });
    useStore.getState().openTab({ kind: d.kind === 'notes' ? 'notes' : d.kind === 'mindmap' ? 'mindmap' : 'script', docId: d.id });
    if (window.innerWidth < 760) useStore.setState({ leftOpen: false });
  };
  const rename = async (d: DocSummary, name: string) => {
    setRenaming(null);
    if (!name.trim() || name === d.name) return;
    await api(`docs/${d.id}`, { method: 'PATCH', body: { name } });
    await refreshProject();
  };
  const remove = deleteDocument;
  const move = async (docId: string, parentId: string | null) => {
    if (docId === parentId) return;
    await api(`docs/${docId}`, { method: 'PATCH', body: { parentId } });
    await refreshProject();
  };
  const render = (parent: string | null): React.ReactNode =>
    children(parent).map((d) => (
      <div key={d.id}>
        <div
          className={`tree-item ${activeDocId === d.id ? 'active' : ''} ${dropTarget === d.id ? 'drop-target' : ''}`}
          role="treeitem"
          aria-expanded={d.kind === 'folder' ? !collapsed[d.id] : undefined}
          tabIndex={0}
          draggable={canEdit && renaming !== d.id}
          onDragStart={(e) => {
            dragDoc.current = d.id;
            e.dataTransfer.setData('text/plain', d.name);
          }}
          onDragOver={(e) => {
            if (d.kind === 'folder' && dragDoc.current) {
              e.preventDefault();
              setDropTarget(d.id);
            }
          }}
          onDragLeave={() => setDropTarget(null)}
          onDrop={(e) => {
            e.preventDefault();
            setDropTarget(null);
            if (dragDoc.current) void move(dragDoc.current, d.id);
            dragDoc.current = null;
          }}
          onClick={() => open(d)}
          onDoubleClick={() => canEdit && setRenaming(d.id)}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget) return;
            if (e.key === 'Enter') open(d);
            if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
              e.preventDefault();
              const { left, bottom } = e.currentTarget.getBoundingClientRect();
              setMenu({ x: left, y: bottom, doc: d, opener: e.currentTarget });
            }
            if (e.key === 'F2' && canEdit) setRenaming(d.id);
            if (e.key === 'Delete' && canEdit) remove(d);
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            setMenu({ x: e.clientX, y: e.clientY, doc: d, opener: e.currentTarget });
          }}
        >
          {docIcon(d, !collapsed[d.id])}
          {d.kind === 'folder' && <Folder size={14} />}
          {renaming === d.id ? (
            <input autoFocus defaultValue={d.name} aria-label="Rename" onBlur={(e) => rename(d, e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setRenaming(null); }} onClick={(e) => e.stopPropagation()} />
          ) : (
            <span className="name">{d.name}</span>
          )}
          {canEdit && renaming !== d.id && (
            <span className="actions">
              {d.kind === 'folder' && (
                <button className="icon-btn" aria-label="New script in folder" data-tooltip="New script here" onClick={(e) => { e.stopPropagation(); void newDocument('script', d.id); }}>
                  <FilePlus2 size={13} />
                </button>
              )}
              <button className="icon-btn" aria-label={`Rename ${d.name}`} data-tooltip="Rename (F2)" onClick={(e) => { e.stopPropagation(); setRenaming(d.id); }}>
                <Pencil size={13} />
              </button>
              <button className="icon-btn" aria-label={`Delete ${d.name}`} data-tooltip="Delete (Del)" onClick={(e) => { e.stopPropagation(); remove(d); }}>
                <Trash2 size={13} />
              </button>
            </span>
          )}
        </div>
        {d.kind === 'folder' && !collapsed[d.id] && <div className="tree-children">{render(d.id)}</div>}
      </div>
    ));
  return (
    <div onClick={() => setMenu(null)}>
      <div className="sidebar-head" style={{ textTransform: 'none', letterSpacing: 0, fontSize: 13 }}>
        <button className="icon-btn" aria-label="All projects" data-tooltip="All projects" onClick={() => navigate('/')}>
          <ArrowLeft size={15} />
        </button>
        <span className="grow" style={{ color: 'var(--text)', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} data-tooltip={project.name}>
          {project.name}
        </span>
      </div>
      {canEdit && (
        <div className="row wrap" style={{ padding: '0 8px 4px', gap: 2 }}>
          <button className="icon-btn" aria-label="New script" data-tooltip="New script" onClick={() => void newDocument('script')}>
            <FilePlus2 size={15} />
          </button>
          <button className="icon-btn" aria-label="New note" data-tooltip="New note" onClick={() => void newDocument('notes')}>
            <StickyNote size={15} />
          </button>
          <button className="icon-btn" aria-label="New mind map" data-tooltip="New mind map" onClick={() => void newDocument('mindmap')}>
            <Network size={15} />
          </button>
          <button className="icon-btn" aria-label="New folder" data-tooltip="New folder" onClick={() => useStore.setState({ modal: { kind: 'prompt', title: 'New folder', label: 'Folder name', value: 'New folder', onSubmit: (n) => void newDocument('folder', null, undefined, n) } })}>
            <FolderPlus size={15} />
          </button>
          <button className="btn small import-trigger" aria-label="Import file" data-tooltip="Import a file from your computer (Fountain, FDX, PDF, DOCX, RTF, Celtx…)" onClick={() => window.dispatchEvent(new CustomEvent('inkwell:import'))}>
            <Upload size={15} /> Import
          </button>
          <button className="icon-btn" aria-label="Share" data-tooltip="Share & invite" onClick={() => useStore.setState({ modal: { kind: 'share' } })}>
            <Users size={15} />
          </button>
        </div>
      )}
      <div
        className="tree"
        role="tree"
        aria-label="Project files"
        onDragOver={(e) => dragDoc.current && e.preventDefault()}
        onDrop={(e) => {
          if ((e.target as HTMLElement).closest('.tree-item')) return;
          if (dragDoc.current) void move(dragDoc.current, null);
          dragDoc.current = null;
        }}
        style={{ minHeight: 200 }}
      >
        {render(null)}
        {!project.documents.length && <div className="empty">This project is empty.</div>}
      </div>
      {menu && (
        <div ref={menuFocus.ref} onKeyDown={menuFocus.onKeyDown} className="context-menu" role="menu">
          <button className="menu-item" onClick={() => { if (menu.doc.kind === 'folder') menuFocus.dismiss(); open(menu.doc); }}>Open</button>
          {menu.doc.kind === 'script' && <button className="menu-item" onClick={() => useStore.getState().openTab({ kind: 'script', docId: menu.doc.id }, { split: 'row' })}>Open to the right</button>}
          {menu.doc.kind === 'script' && <button className="menu-item" onClick={() => useStore.getState().openTab({ kind: 'cards', docId: menu.doc.id })}>Open as cards</button>}
          {canEdit && <button className="menu-item" onClick={() => setRenaming(menu.doc.id)}><Pencil size={13} /> Rename</button>}
          {canEdit && menu.doc.parentId && <button className="menu-item" onClick={() => { menuFocus.dismiss(); void move(menu.doc.id, null); }}>Move to top level</button>}
          {canEdit && <div className="menu-sep" />}
          {canEdit && <button className="menu-item danger-text" onClick={() => remove(menu.doc, menu.opener)}><Trash2 size={13} /> Delete</button>}
        </div>
      )}
      <ProjectActions />
    </div>
  );
}

function ProjectActions() {
  const project = useStore((s) => s.projects.find((p) => p.id === s.projectId))!;
  return (
    <div style={{ padding: '8px 12px', borderTop: '1px solid var(--border)', marginTop: 8 }} className="col">
      <button className="link" style={{ textAlign: 'left' }} onClick={() => useStore.getState().openTab({ kind: 'characters' })}>
        Characters & locations database
      </button>
      <button className="link" style={{ textAlign: 'left' }} onClick={() => useStore.getState().openTab({ kind: 'backups' })}>
        Local backups on this device
      </button>
      <button
        className="link"
        style={{ textAlign: 'left' }}
        onClick={async () => {
          const r = await api<{ project: { id: string } }>(`projects/${project.id}/duplicate`, { body: {} });
          await refreshProjects();
          navigate(`/p/${r.project.id}`);
        }}
      >
        <Copy size={12} /> Duplicate project
      </button>
    </div>
  );
}
