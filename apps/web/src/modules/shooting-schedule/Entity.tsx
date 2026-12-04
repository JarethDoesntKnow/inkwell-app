import type { EntityContext } from '../../core/modules/api.js';
import { openSchedule } from './navigation.js';

export default function ShootDayEntity({ node, links, showGraph }: EntityContext) {
  return <section>
    <h1>{node.label}</h1>
    <p>{node.description}</p>
    <button className="btn" onClick={() => openSchedule(undefined, node.recordId)}>Open in stripboard</button>
    {showGraph}
    {links}
  </section>;
}
