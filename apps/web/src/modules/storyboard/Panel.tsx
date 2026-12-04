import type { ViewContext } from '../../core/modules/api.js';
import View from './View.js';

export default function Panel({ docId, projectId }: { docId?: string; projectId?: string }) {
  if (!docId || !projectId) return <p className="empty">Open a script to see its storyboard.</p>;
  const context: ViewContext<{ docId: string }> = { docId, projectId, payload: { docId }, canEdit: false, activeTab: null };
  return <View key={docId} {...context} />;
}
