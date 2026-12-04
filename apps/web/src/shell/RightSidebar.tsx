import { useRef } from 'react';
import { PanelHost } from '../core/modules/hosts.js';
import { webModules } from '../core/modules/current.js';
import { Link2 } from 'lucide-react';
import { useStore, type RightTab } from '../lib/store.js';

type SidebarTab = { id: RightTab; label: string; icon: React.ReactNode; order: number };

export function RightSidebar({ openedByUser }: { openedByUser: boolean }) {
  const tabs: SidebarTab[] = [
    ...webModules().panels.list().filter(p => p.side !== 'left').map(p => ({
      id: p.alias as RightTab, label: p.label, icon: p.icon ?? <Link2 size={16} />, order: p.order ?? 80,
    })),
  ].sort((a, b) => a.order - b.order);
  const tab = useStore((s) => s.rightTab);
  const docId = useStore((s) => s.activeDocId);
  const projectId = useStore((s) => s.projectId);
  const initialTab = useRef(tab);
  const openedAfterMount = useRef(openedByUser);
  const focusLoading = tab !== initialTab.current || openedAfterMount.current;
  const needsDoc = !webModules().panels.list().some(p => p.side !== 'left' && (p.id === tab || p.alias === tab) && p.scope !== 'document');
  return (
    <>
      <div className="sidebar-tabs" role="tablist" aria-label="Right sidebar views">
        {tabs.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={`icon-btn ${tab === t.id ? 'on' : ''}`} data-tooltip={t.label} aria-label={t.label} onClick={() => useStore.setState({ rightTab: t.id })}>
            {t.icon}
          </button>
        ))}
      </div>
      <div className="sidebar-head">
        <span className="grow">{tabs.find((t) => t.id === tab)?.label}</span>
      </div>
      <div className="sidebar-body">
        {!projectId ? (
          <div className="empty">Open a project.</div>
        ) : needsDoc && !docId ? (
          <div className="empty">Open a script to see its {tabs.find((t) => t.id === tab)?.label.toLowerCase()}.</div>
        ) : (
          <PanelHost id={tab} docId={docId || undefined} projectId={projectId} focusLoading={focusLoading} />
        )}
      </div>
    </>
  );
}
