import { useStore } from '../../lib/store.js';
import { useMoodBoards } from './model.js';
import { openMood } from './navigation.js';

export default function Panel() {
  const projectId = useStore(state => state.projectId);
  const { projection } = useMoodBoards(projectId);
  return <section aria-label="Mood Boards sidebar">
    <button className="btn" onClick={() => openMood()}>Open Mood Boards</button>
    {projection?.boards.slice(0, 25).map(board => <div key={board.id}>
      <button className="btn" onClick={() => openMood({ boardId: board.id })}>{board.name || 'Unnamed board'}</button>
    </div>)}
  </section>;
}
