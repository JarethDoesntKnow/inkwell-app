import type { GraphNode } from '@inkwell/shared/extensions';
import { moodTargetKey } from '@inkwell/shared/modules/moodboards';
import { useStore } from '../../lib/store.js';
import { targetForNode } from './graph.js';
import { mayEditMood, useMoodBoards } from './model.js';
import { openMood } from './navigation.js';

export default function EntityLinks({ context }: { docId: string; context?: unknown }) {
  const projectId = useStore(state => state.projectId);
  const { conn, projection } = useMoodBoards(projectId);
  const target = context ? targetForNode(context as GraphNode) : undefined;
  if (!target) return null;
  const key = moodTargetKey(target);
  const boards = projection?.boards.filter(board => board.links.some(link => link.target && moodTargetKey(link.target) === key));
  if (!boards?.length && !mayEditMood(conn)) return null;
  return <div className="row wrap">
    {boards?.map(board => <button key={board.id} className="btn" onClick={() => openMood({ boardId: board.id })}>
      Mood board · {board.name || 'Unnamed board'}
    </button>)}
    {mayEditMood(conn) && <button className="btn" onClick={() => openMood({ target, action: 'linkEntity' })}>Link to a mood board</button>}
  </div>;
}
