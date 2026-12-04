import { useStore } from '../../lib/store.js';
import { useCallSheets } from './model.js';
import { openSheet } from './navigation.js';

export default function SheetPanel() {
  const projectId = useStore(state => state.projectId);
  const { projection } = useCallSheets(projectId);
  return <section aria-label="Call Sheets sidebar">
    <button className="btn" onClick={() => openSheet()}>Open Call Sheets</button>
    <ul>{projection?.sheets.filter(sheet => sheet.status === 'draft').map(sheet =>
      <li key={sheet.id}><button className="btn" onClick={() => openSheet(sheet.id)}>{sheet.title || 'Untitled call sheet'}</button></li>)}</ul>
  </section>;
}
