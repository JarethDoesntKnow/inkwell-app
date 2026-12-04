import { useRef } from 'react';
import { PanelHost } from '../core/modules/hosts.js';
import { webModules } from '../core/modules/current.js';
import { useStore, type LeftTab } from '../lib/store.js';

export function LeftSidebar({ openedByUser }: { openedByUser: boolean }) {
  const tabs = webModules().panels.list().filter(panel => panel.side === 'left');
  const tab = useStore((s) => s.leftTab);
  const initialTab = useRef(tab);
  const openedAfterMount = useRef(openedByUser);
  const focusLoading = tab !== initialTab.current || openedAfterMount.current;
  return (
    <>
      <div className="sidebar-tabs" role="tablist" aria-label="Left sidebar views">
        {tabs.map((t) => (
          <button key={t.alias} role="tab" aria-selected={tab === t.alias} className={`icon-btn ${tab === t.alias ? 'on' : ''}`} data-tooltip={t.label} aria-label={t.label} onClick={() => useStore.setState({ leftTab: t.alias as LeftTab })}>
            {t.icon}
          </button>
        ))}
      </div>
      <div className="sidebar-body">
        <PanelHost id={tab} side="left" focusLoading={focusLoading} />
      </div>
    </>
  );
}
