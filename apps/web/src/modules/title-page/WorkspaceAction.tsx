import { ScrollText } from 'lucide-react';
import { useStore } from '../../lib/store.js';

/** The Title page button beside Export in the tab bar, for scripts. */
export default function TitlePageAction({ docId, context }: { docId: string; context?: unknown }) {
  const doc = context as { kind?: string; name?: string } | undefined;
  if (doc?.kind !== 'script') return null;
  return (
    <button className="btn small workspace-export" aria-label="Title page" data-tooltip={`Edit the title page of ${doc.name}`}
      onClick={() => useStore.getState().set({ modal: { kind: 'titlepage', docId } })}>
      <ScrollText size={14} /> <span className="workspace-export-label">Title page</span>
    </button>
  );
}
