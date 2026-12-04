import { useEffect, useState } from 'react';
import { Flame } from 'lucide-react';
import { api } from '../../lib/api.js';
import { useStore } from '../../lib/store.js';
import { ModalFrame } from '../../kernel/ui/ModalFrame.js';

export default function GoalsModal({ onClose }: { value: Record<string, never>; onClose: () => void }) {
  const [data, setData] = useState<null | { goal: { unit: string; dailyTarget: number; deadline?: string; totalTarget?: number }; today: { words: number; pages: number }; history: { day: string; words: number; pages: number }[]; streak: number; best: number }>(null);
  const [unit, setUnit] = useState('words');
  const [target, setTarget] = useState(500);
  const load = () =>
    api<NonNullable<typeof data>>('goals').then((d) => {
      setData(d);
      setUnit(d.goal.unit);
      setTarget(d.goal.dailyTarget);
    });
  useEffect(() => {
    void load();
  }, []);
  if (!data) return null;
  const val = (r?: { words: number; pages: number }) => (r ? (unit === 'pages' ? r.pages : r.words) : 0);
  const today = val(data.today);
  const days = Array.from({ length: 28 }, (_, i) => {
    const d = new Date(Date.now() - (27 - i) * 86400000).toISOString().slice(0, 10);
    return { d, v: val(data.history.find((h) => h.day === d)) };
  });
  const max = Math.max(target, ...days.map((x) => x.v));
  const save = async () => {
    await api('goals', { method: 'PUT', body: { unit, dailyTarget: target } });
    void load();
    useStore.getState().toast('Goal saved.', 'success');
  };
  return (
    <ModalFrame title="Writing goals" onClose={onClose} className="wide">
      <div className="modal-body">
        <div className="stat-grid" style={{ padding: 0 }}>
          <div className="stat">
            <div className="v">{Math.round(today * 10) / 10}</div>
            <div className="k">Today ({unit})</div>
          </div>
          <div className="stat">
            <div className="v">{Math.min(100, Math.round((today / Math.max(1, target)) * 100))}%</div>
            <div className="k">of daily goal</div>
          </div>
          <div className="stat">
            <div className="v">
              <Flame size={18} style={{ color: data.streak ? 'var(--warning)' : 'var(--text-faint)' }} /> {data.streak}
            </div>
            <div className="k">Day streak</div>
          </div>
          <div className="stat">
            <div className="v">{data.best}</div>
            <div className="k">Best streak (90 days)</div>
          </div>
        </div>
        <div className="bar" style={{ height: 12 }} role="progressbar" aria-valuemin={0} aria-valuemax={target} aria-valuenow={Math.min(today, target)} aria-label={`Progress ${today} of ${target} ${unit}`}>
          <span style={{ width: `${Math.min(100, (today / Math.max(1, target)) * 100)}%`, background: today >= target ? 'var(--success)' : 'var(--accent)' }} />
        </div>
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 3, height: 120, borderBottom: '1px solid var(--border)', position: 'relative' }} role="group" aria-label="Last 28 days">
          <div style={{ position: 'absolute', left: 0, right: 0, bottom: `${(target / max) * 100}%`, borderTop: '1px dashed var(--text-faint)' }} />
          {days.map((x) => (
            <div key={x.d} data-tooltip={`${x.d}: ${Math.round(x.v)} ${unit}`} style={{ flex: 1, height: `${(x.v / max) * 100}%`, background: x.v >= target ? 'var(--success)' : 'var(--accent)', borderRadius: '3px 3px 0 0', minHeight: x.v ? 2 : 0 }} />
          ))}
        </div>
        <div className="row">
          <label className="field">
            <span>Daily target</span>
            <input type="number" min={1} value={target} onChange={(e) => setTarget(Number(e.target.value))} style={{ width: 110 }} />
          </label>
          <label className="field">
            <span>Unit</span>
            <select value={unit} onChange={(e) => setUnit(e.target.value)}>
              <option value="words">Words</option>
              <option value="pages">Pages</option>
            </select>
          </label>
          <span className="grow" />
          <button className="btn primary" onClick={save}>Save goal</button>
        </div>
        <p className="faint" style={{ margin: 0, fontSize: 12 }}>Words you type in any script count toward today's goal. Streaks count consecutive days that met the goal.</p>
      </div>
    </ModalFrame>
  );
}
