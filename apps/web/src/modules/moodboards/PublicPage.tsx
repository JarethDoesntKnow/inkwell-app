import { useEffect, useState } from 'react';
import type { MoodView } from '@inkwell/shared/modules/moodboards';
import { ReleaseCard } from './ReleaseCard.js';
import './moodboards.css';

export default function PublicPage({ token }: { token: string }) {
  const [view, setView] = useState<MoodView | null>();
  const path = '/api/public/moodboards/' + encodeURIComponent(token);
  useEffect(() => {
    const controller = new AbortController();
    setView(undefined);
    document.title = 'Mood board';
    document.documentElement.dataset.theme = matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    fetch(path + '/view', { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error('Unavailable');
        const result = await response.json() as { data: MoodView };
        if (!controller.signal.aborted) {
          setView(result.data);
          document.title = result.data.name ? `${result.data.name} — Mood board` : 'Mood board';
        }
      }).catch(() => { if (!controller.signal.aborted) setView(null); });
    return () => controller.abort();
  }, [path]);
  return <main className="mb-public">
    <h1>{view?.name || 'Mood board'}</h1>
    {view ? <>
      {!!view.targets.length && <ul className="mb-targets">{view.targets.map((label, i) => <li key={i}>{label}</li>)}</ul>}
      <div className="mb-grid">{view.cards.map(card =>
        <ReleaseCard key={card.id} card={card} imageUrl={id => path + '/media/' + encodeURIComponent(id)} />)}</div></> :
      <p role="status">{view === undefined ? 'Loading mood board…' : 'This mood board is unavailable.'}</p>}
  </main>;
}
