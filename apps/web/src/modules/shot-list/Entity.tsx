import { parseKey } from '@inkwell/shared/modules/shot-list';
import type { EntityContext } from '../../core/modules/api.js';
import { ActionHost } from '../../core/modules/hosts.js';
import { openShots } from './selection.js';

export default function ShotEntity({ node, links, showGraph }: EntityContext) {
  const parts = node.recordId && parseKey(node.recordId, 2);
  return <div className="panel entity-page" data-shot-id={parts ? parts[1] : undefined}><div className="view-body"><div className="entity-inner">
    <header><h1 className="grow">{node.label}</h1>
      {parts && <button className="btn small" onClick={() => openShots(parts[0], parts[1])}>Open shot inspector</button>}
      {parts && <ActionHost slot="shot-list.entity-actions" docId={parts[0]} quiet />}
      {showGraph}
    </header>
    {node.description && <p>{node.description}</p>}
    {parts && <ActionHost slot="shot-list.entity-sections" docId={parts[0]} quiet />}
    {links}
  </div></div></div>;
}
