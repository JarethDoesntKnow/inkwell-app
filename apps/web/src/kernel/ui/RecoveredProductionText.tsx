export function RecoveredProductionText({ entries }: { entries?: readonly { root: string; text: string }[] }) {
  if (!entries?.length) return null;
  return <details>
    <summary>Notes needing recovery ({entries.length})</summary>
    <ul>{entries.map(({ root, text }) => <li key={root} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{text}</li>)}</ul>
  </details>;
}
