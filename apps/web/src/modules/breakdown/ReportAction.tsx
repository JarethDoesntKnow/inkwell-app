import { useStore } from '../../lib/store.js';
export default function ReportAction({ docId }: { docId: string }) { return <button className="chip" aria-pressed={false} onClick={() => useStore.getState().openTab({ kind: 'breakdown', docId })}>Production breakdown</button>; }
