import type { StatusContext } from '../../core/modules/api.js';
import { useStore } from '../../lib/store.js';

export default function RevisionStatus({ meta }: StatusContext) {
  const rev = meta?.revisions?.drafts?.find(d => d.id === meta.revisions?.current);
  return <>
    {rev ? (
      <button className="item" onClick={() => useStore.setState({ rightOpen: true, rightTab: 'revisions' })} data-tooltip="Revision tracking is on">
        <span className="dot" style={{ background: rev.color }} /> {rev.name}
      </button>
    ) : (
      meta?.revisions?.drafts?.length ? (
        <button className="item" onClick={() => useStore.setState({ rightOpen: true, rightTab: 'revisions' })}>Revisions paused</button>
      ) : null
    )}
  </>;
}
