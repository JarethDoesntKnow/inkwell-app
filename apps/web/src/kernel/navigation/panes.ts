import { useStore, type TabKind, type RightTab } from '../../lib/store.js';

const s = useStore.getState;

export function openRight(tab: RightTab) {
  useStore.setState({ rightOpen: true, rightTab: tab, rightPayload: { version: 1, payload: {} } });
}
export function openView(kind: TabKind, id = s().activeDocId || undefined, split = false) {
  if (!id && !['graph', 'backups', 'admin', 'welcome', 'characters', 'locations'].includes(kind)) return s().toast('Open a script first.');
  s().openTab({ kind, docId: id }, split ? { split: 'row' } : {});
}
