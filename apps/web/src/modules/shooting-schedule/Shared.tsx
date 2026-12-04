import { scheduleDate, schedulePages, type PublicSchedule } from '@inkwell/shared/modules/shooting-schedule';
import './schedule.css';

export default function SharedSchedule({ data }: { data: PublicSchedule }) {
  return <div className="schedule-shared">
    <h2>{data.name}</h2>
    <p className="muted">Live read-only schedule. Reload to see changes.</p>
    {data.days.map(day => <section key={day.id}>
      <h3>{day.label}</h3>
      <p>{[scheduleDate(day), day.unit, day.timezone].filter(Boolean).join(' · ')}</p>
      {day.call && <p>{day.call}</p>}
      {day.warnings.map(warning => <p key={warning}>{warning}</p>)}
      <p>{day.summary}</p>
      <ol>{day.strips.map(strip => <li key={strip.id}>
        <strong>{strip.name}</strong>
        {strip.kind === 'scene' && <span> · {[strip.script, schedulePages(strip.eighths), strip.minutes === null ? null : `${strip.minutes} min`, ...strip.cast, strip.changes.length ? 'Review needed: ' + strip.changes.join(', ') : 'Reviewed'].filter(Boolean).join(' · ')}</span>}
        {strip.kind === 'banner' && strip.minutes !== null && <span> · {strip.minutes} min</span>}
      </li>)}</ol>
    </section>)}
  </div>;
}
