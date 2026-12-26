import { useEffect, useMemo, useState } from 'react';
import { Habit, HabitCadence, HabitLog, HabitStats } from '../types/contract';
import { formatHeaderDate, getLastNDays, toDayKey } from '../utils/dates';

interface HabitsViewProps {
  habits: Habit[];
  logs: HabitLog[];
  stats: HabitStats[];
  onToggleLog: (habitId: string, dayKey: string) => void;
  onCreateHabit: (data: {
    name: string;
    icon: string;
    color: string;
    cadence: HabitCadence;
  }) => void;
  onArchiveHabit: (habit: Habit) => void;
  onChangeCadence: (habit: Habit, cadence: HabitCadence) => void;
  onOpenMobileMenu: () => void;
}

const COLORS = ['#D4962A', '#34A853', '#4F7CAC', '#8B5CF6', '#E07A5F', '#0EA5E9'];
const ICONS = ['✍️', '🏃', '📖', '🎯', '🌙', '💧', '🧘', '🎸', '🍎', '💪'];

export function HabitsView({
  habits,
  logs,
  stats,
  onToggleLog,
  onCreateHabit,
  onArchiveHabit,
  onChangeCadence,
  onOpenMobileMenu,
}: HabitsViewProps) {
  const [modalOpen, setModalOpen] = useState(false);

  useEffect(() => {
    if (!modalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setModalOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modalOpen]);
  const [name, setName] = useState('');
  const [icon, setIcon] = useState('✨');
  const [color, setColor] = useState(COLORS[0]);
  const [cadence, setCadence] = useState<HabitCadence>('daily');

  const today = toDayKey();
  const last30 = useMemo(() => getLastNDays(today, 30), [today]);

  const activeHabits = habits.filter((h) => !h.deleted && !h.archived);

  const doneMap = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const log of logs) {
      if (log.deleted || log.count <= 0) continue;
      let set = map.get(log.habit_id);
      if (!set) {
        set = new Set();
        map.set(log.habit_id, set);
      }
      set.add(log.day_key);
    }
    return map;
  }, [logs]);

  const completedTodayCount = activeHabits.filter((h) =>
    doneMap.get(h.id)?.has(today)
  ).length;

  const submit = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    onCreateHabit({ name: trimmed, icon, color, cadence });
    setName('');
    setIcon('✨');
    setColor(COLORS[0]);
    setCadence('daily');
    setModalOpen(false);
  };

  return (
    <main className="content-pane">
      <div className="view-scroll">
        <div className="view-header">
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button className="icon-btn mobile-menu-btn" onClick={onOpenMobileMenu}>
                ☰
              </button>
              <h1 className="view-title">Habits</h1>
            </div>
            <p className="view-subtitle">
              {formatHeaderDate()} · {completedTodayCount} of {activeHabits.length} completed today
            </p>
          </div>
          <button className="primary-btn" onClick={() => setModalOpen(true)}>
            + New Habit
          </button>
        </div>

        <div className="habits-grid">
          {activeHabits.map((habit) => {
            const st = stats.find((s) => s.habit_id === habit.id);
            const days = doneMap.get(habit.id) ?? new Set<string>();
            const doneToday = days.has(today);
            const ratePct = Math.round((st?.completion_rate_30d ?? 0) * 100);

            return (
              <article key={habit.id} className="habit-card">
                <div className="habit-card-top">
                  <button
                    className={`habit-check-btn ${doneToday ? 'done' : ''}`}
                    style={doneToday ? { background: habit.color } : undefined}
                    onClick={() => onToggleLog(habit.id, today)}
                    title={doneToday ? 'Undo today' : 'Complete today'}
                  >
                    {doneToday ? '✓' : habit.icon}
                  </button>
                  <div className="habit-info">
                    <div className="habit-name">
                      {doneToday ? `${habit.icon} ` : ''}
                      {habit.name}
                    </div>
                    <select
                      className="habit-cadence-select"
                      value={habit.cadence}
                      onChange={(e) => onChangeCadence(habit, e.target.value as HabitCadence)}
                      aria-label={`${habit.name} cadence`}
                    >
                      <option value="daily">Daily cadence</option>
                      <option value="weekdays">Weekdays cadence</option>
                      <option value="weekly">Weekly cadence</option>
                    </select>
                  </div>
                  <button
                    className="icon-btn"
                    onClick={() => onArchiveHabit(habit)}
                    title="Archive habit"
                    style={{ fontSize: 13 }}
                  >
                    ✕
                  </button>
                </div>

                <div className="habit-stats-row">
                  <span
                    className="stat-badge"
                    style={{
                      background: st && st.current_streak > 0 ? `${habit.color}22` : undefined,
                      color: st && st.current_streak > 0 ? habit.color : undefined,
                    }}
                  >
                    🔥 {st?.current_streak ?? 0}d streak
                  </span>
                  <span className="stat-badge">🏆 Best {st?.best_streak ?? 0}d</span>
                  <span className="stat-badge">📊 {ratePct}% (30d)</span>
                </div>

                <div>
                  <div className="heatmap-row" title="Click any day to toggle completion">
                    {last30.map((dk) => {
                      const active = days.has(dk);
                      return (
                        <button
                          key={dk}
                          className="heatmap-cell"
                          title={`${dk}${active ? ' — Completed' : ''}`}
                          onClick={() => onToggleLog(habit.id, dk)}
                          style={
                            active
                              ? { background: habit.color, opacity: dk === today ? 1 : 0.82 }
                              : dk === today
                              ? { outline: `1.5px solid ${habit.color}`, outlineOffset: -1 }
                              : undefined
                          }
                        />
                      );
                    })}
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 10,
                      color: 'var(--text-tertiary)',
                      marginTop: 5,
                    }}
                  >
                    <span>30 days ago</span>
                    <span>Today</span>
                  </div>
                </div>
              </article>
            );
          })}
        </div>

        {activeHabits.length === 0 && (
          <div className="empty-state" style={{ marginTop: 60 }}>
            <div className="empty-state-icon">🌱</div>
            <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-primary)' }}>
              No habits tracked yet
            </div>
            <button className="primary-btn" onClick={() => setModalOpen(true)}>
              Create your first habit
            </button>
          </div>
        )}
      </div>

      {modalOpen && (
        <div className="modal-backdrop" onClick={() => setModalOpen(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span>New Habit</span>
              <button className="icon-btn" onClick={() => setModalOpen(false)}>
                ✕
              </button>
            </div>
            <div className="modal-body">
              <div className="form-field">
                <label>Name</label>
                <input
                  autoFocus
                  className="form-input"
                  placeholder="e.g. Morning walk"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') submit();
                  }}
                />
              </div>
              <div className="form-field">
                <label>Icon</label>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {ICONS.map((ic) => (
                    <button
                      key={ic}
                      className={`icon-btn ${icon === ic ? 'active' : ''}`}
                      style={{ fontSize: 17 }}
                      onClick={() => setIcon(ic)}
                    >
                      {ic}
                    </button>
                  ))}
                </div>
              </div>
              <div className="form-field">
                <label>Color</label>
                <div className="color-swatches">
                  {COLORS.map((c) => (
                    <button
                      key={c}
                      className={`color-swatch ${color === c ? 'selected' : ''}`}
                      style={{ background: c }}
                      onClick={() => setColor(c)}
                      aria-label={`Color ${c}`}
                    />
                  ))}
                </div>
              </div>
              <div className="form-field">
                <label>Cadence</label>
                <select
                  className="form-input"
                  value={cadence}
                  onChange={(e) => setCadence(e.target.value as HabitCadence)}
                >
                  <option value="daily">Daily</option>
                  <option value="weekdays">Weekdays (Mon–Fri)</option>
                  <option value="weekly">Weekly</option>
                </select>
              </div>
            </div>
            <div className="modal-footer">
              <button className="secondary-btn" onClick={() => setModalOpen(false)}>
                Cancel
              </button>
              <button className="primary-btn" onClick={submit}>
                Create Habit
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
