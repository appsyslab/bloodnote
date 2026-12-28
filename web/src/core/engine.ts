// Pure TypeScript 1:1 mirror of the Blood Core contract in /CONTRACT.md.
// Runs inside the Web Worker as the fallback when companion_core.wasm is absent.

import {
  CommandEnvelope,
  CoreResponse,
  DeltaEntry,
  EntityKind,
  EntityMeta,
  Folder,
  Habit,
  HabitLog,
  HabitStats,
  Note,
  SearchHit,
  SyncDelta,
  TodoItem,
  TodoList,
  WorkspaceState,
} from '../types/contract';
import { addDays, getLastNDays, isWeekday, toDayKey } from '../utils/dates';
import { compareHlc, extractCounterFromHlc, nextHlc } from './hlc';
import { compareSortKeys, fracBetween } from './fractionalIndex';
import { buildSeedWorkspace } from './seed';

export function emptyState(): WorkspaceState {
  return {
    folders: [],
    notes: [],
    habits: [],
    habit_logs: [],
    todo_lists: [],
    todos: [],
    clock: 0,
  };
}

function lwwUpsert<T extends EntityMeta>(list: T[], incoming: T): { list: T[]; applied: boolean } {
  const idx = list.findIndex((item) => item.id === incoming.id);
  if (idx === -1) {
    return { list: [...list, incoming], applied: true };
  }
  const existing = list[idx];
  const cmp = compareHlc(incoming.hlc, existing.hlc);
  // Commutative tombstone-wins tie-breaker matching Blood core & Apple
  if (cmp > 0 || (cmp === 0 && incoming.deleted && !existing.deleted)) {
    const next = list.slice();
    next[idx] = incoming;
    return { list: next, applied: true };
  }
  return { list, applied: false };
}

function cloneState(s: WorkspaceState): WorkspaceState {
  return {
    folders: s.folders.slice(),
    notes: s.notes.slice(),
    habits: s.habits.slice(),
    habit_logs: s.habit_logs.slice(),
    todo_lists: s.todo_lists.slice(),
    todos: s.todos.slice(),
    clock: s.clock,
  };
}

function makeDelta(hlc: string, kind: EntityKind, entity: DeltaEntry['entity']): SyncDelta {
  return {
    hlc,
    entries: [{ kind, entity }],
  };
}

export function computeHabitStats(state: WorkspaceState, todayKey: string): HabitStats[] {
  const activeHabits = state.habits.filter((h) => !h.deleted && !h.archived);
  const logsByHabit = new Map<string, Set<string>>();
  const totalByHabit = new Map<string, number>();

  for (const log of state.habit_logs) {
    if (log.deleted || log.count <= 0) continue;
    let set = logsByHabit.get(log.habit_id);
    if (!set) {
      set = new Set();
      logsByHabit.set(log.habit_id, set);
    }
    set.add(log.day_key);
    totalByHabit.set(log.habit_id, (totalByHabit.get(log.habit_id) ?? 0) + log.count);
  }

  const last30 = getLastNDays(todayKey, 30);

  return activeHabits.map((habit) => {
    const days = logsByHabit.get(habit.id) ?? new Set<string>();
    const completedToday = days.has(todayKey);

    // 30-day rate adjusted for cadence
    let eligible30 = 0;
    let done30 = 0;
    if (habit.cadence === 'weekdays') {
      for (const dk of last30) {
        if (isWeekday(dk)) {
          eligible30++;
          if (days.has(dk)) done30++;
        }
      }
    } else if (habit.cadence === 'weekly') {
      eligible30 = Math.max(1, Math.round(30 / 7));
      const weeksWithCompletion = new Set<string>();
      for (const dk of last30) {
        if (days.has(dk)) {
          const idx = Math.floor(last30.indexOf(dk) / 7);
          weeksWithCompletion.add(`w${idx}`);
        }
      }
      done30 = Math.min(eligible30, weeksWithCompletion.size);
    } else {
      eligible30 = 30;
      for (const dk of last30) {
        if (days.has(dk)) done30++;
      }
    }

    // Current streak walking backwards from today (or yesterday if not yet done today)
    let currentStreak = 0;
    let cursor = completedToday ? todayKey : addDays(todayKey, -1);
    for (let i = 0; i < 365; i++) {
      if (habit.cadence === 'weekdays' && !isWeekday(cursor)) {
        cursor = addDays(cursor, -1);
        continue;
      }
      if (days.has(cursor)) {
        currentStreak++;
        cursor = addDays(cursor, -1);
      } else {
        break;
      }
    }

    // Best streak across all logged days
    const sorted = Array.from(days).sort();
    let bestStreak = 0;
    let run = 0;
    let prev: string | null = null;
    for (const dk of sorted) {
      if (!prev) {
        run = 1;
      } else if (habit.cadence === 'weekdays') {
        let nextEligible = addDays(prev, 1);
        while (!isWeekday(nextEligible) && nextEligible < dk) {
          nextEligible = addDays(nextEligible, 1);
        }
        run = dk === nextEligible ? run + 1 : 1;
      } else {
        run = dk === addDays(prev, 1) ? run + 1 : 1;
      }
      if (run > bestStreak) bestStreak = run;
      prev = dk;
    }

    return {
      habit_id: habit.id,
      current_streak: currentStreak,
      best_streak: bestStreak,
      completed_today: completedToday,
      total_completions: totalByHabit.get(habit.id) ?? 0,
      completion_rate_30d: eligible30 > 0 ? Math.min(1, done30 / eligible30) : 0,
    };
  });
}

export function searchWorkspace(state: WorkspaceState, query: string): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hits: SearchHit[] = [];

  for (const note of state.notes) {
    if (note.deleted) continue;
    const titleL = note.title.toLowerCase();
    const bodyL = note.body_md.toLowerCase();
    const tagsL = note.tags.join(' ').toLowerCase();
    let score = 0;
    if (titleL.includes(q)) score += 100;
    if (tagsL.includes(q)) score += 60;
    if (bodyL.includes(q)) score += 30;
    if (score > 0) {
      const idx = bodyL.indexOf(q);
      const snippet =
        idx >= 0
          ? note.body_md.slice(Math.max(0, idx - 28), idx + q.length + 60).replace(/\n+/g, ' ').trim()
          : note.body_md.slice(0, 88).replace(/\n+/g, ' ').trim();
      hits.push({
        kind: 'note',
        id: note.id,
        title: note.title || 'Untitled Note',
        snippet,
        folder_id: note.folder_id,
        tags: note.tags,
        score,
      });
    }
  }

  for (const todo of state.todos) {
    if (todo.deleted) continue;
    const textL = todo.text.toLowerCase();
    if (textL.includes(q)) {
      const list = state.todo_lists.find((l) => l.id === todo.list_id);
      hits.push({
        kind: 'todo',
        id: todo.id,
        title: todo.text,
        snippet: list ? `${list.icon} ${list.name}` : 'Todo',
        list_id: todo.list_id,
        score: todo.done ? 20 : 50,
      });
    }
  }

  return hits.sort((a, b) => b.score - a.score).slice(0, 30);
}

export function mergeDelta(stateIn: WorkspaceState, remoteDelta: SyncDelta): CoreResponse {
  const state = cloneState(stateIn);
  const appliedEntries: DeltaEntry[] = [];
  let maxClock = state.clock;

  for (const entry of remoteDelta.entries) {
    const c = extractCounterFromHlc(entry.entity.hlc);
    if (c > maxClock) maxClock = c;

    switch (entry.kind) {
      case 'folder': {
        const res = lwwUpsert(state.folders, entry.entity as Folder);
        state.folders = res.list;
        if (res.applied) appliedEntries.push(entry);
        break;
      }
      case 'note': {
        const res = lwwUpsert(state.notes, entry.entity as Note);
        state.notes = res.list;
        if (res.applied) appliedEntries.push(entry);
        break;
      }
      case 'habit': {
        const res = lwwUpsert(state.habits, entry.entity as Habit);
        state.habits = res.list;
        if (res.applied) appliedEntries.push(entry);
        break;
      }
      case 'habit_log': {
        const res = lwwUpsert(state.habit_logs, entry.entity as HabitLog);
        state.habit_logs = res.list;
        if (res.applied) appliedEntries.push(entry);
        break;
      }
      case 'todo_list': {
        const res = lwwUpsert(state.todo_lists, entry.entity as TodoList);
        state.todo_lists = res.list;
        if (res.applied) appliedEntries.push(entry);
        break;
      }
      case 'todo': {
        const res = lwwUpsert(state.todos, entry.entity as TodoItem);
        state.todos = res.list;
        if (res.applied) appliedEntries.push(entry);
        break;
      }
    }
  }

  state.clock = maxClock;
  const todayKey = toDayKey();

  return {
    ok: true,
    state,
    delta: appliedEntries.length > 0 ? { hlc: remoteDelta.hlc, entries: appliedEntries } : null,
    habit_stats: computeHabitStats(state, todayKey),
    error: null,
  };
}

export function dispatchCommand(stateIn: WorkspaceState, cmd: CommandEnvelope): CoreResponse {
  const nowIso = cmd.now_iso || new Date().toISOString();
  const deviceId = cmd.device_id || 'web-01';
  const todayKey = toDayKey(new Date(nowIso));
  const payload = (cmd.payload ?? {}) as Record<string, unknown>;

  if (cmd.type === 'state.seed') {
    const seeded = buildSeedWorkspace(nowIso, deviceId);
    const allEntries: DeltaEntry[] = [
      ...seeded.folders.map((entity) => ({ kind: 'folder' as const, entity })),
      ...seeded.notes.map((entity) => ({ kind: 'note' as const, entity })),
      ...seeded.habits.map((entity) => ({ kind: 'habit' as const, entity })),
      ...seeded.habit_logs.map((entity) => ({ kind: 'habit_log' as const, entity })),
      ...seeded.todo_lists.map((entity) => ({ kind: 'todo_list' as const, entity })),
      ...seeded.todos.map((entity) => ({ kind: 'todo' as const, entity })),
    ];
    return {
      ok: true,
      state: seeded,
      delta: {
        hlc: allEntries[allEntries.length - 1]?.entity.hlc ?? nowIso,
        entries: allEntries,
      },
      habit_stats: computeHabitStats(seeded, todayKey),
      error: null,
    };
  }

  const state = cloneState(stateIn);
  const tick = nextHlc(nowIso, state.clock, deviceId);
  state.clock = tick.clock;
  const hlc = tick.hlc;

  let delta: SyncDelta | null = null;

  switch (cmd.type) {
    case 'folder.upsert': {
      const entity: Folder = {
        id: String(payload.id),
        name: String(payload.name ?? 'Untitled Folder'),
        icon: String(payload.icon ?? '📁'),
        sort_order: Number(payload.sort_order ?? state.folders.length * 10 + 10),
        updated_at: nowIso,
        hlc,
        deleted: Boolean(payload.deleted ?? false),
      };
      state.folders = lwwUpsert(state.folders, entity).list;
      delta = makeDelta(hlc, 'folder', entity);
      break;
    }
    case 'folder.delete': {
      const existing = state.folders.find((f) => f.id === String(payload.id));
      if (existing) {
        const entity: Folder = { ...existing, deleted: true, updated_at: nowIso, hlc };
        state.folders = lwwUpsert(state.folders, entity).list;
        delta = makeDelta(hlc, 'folder', entity);
      }
      break;
    }
    case 'note.upsert': {
      const existing = state.notes.find((n) => n.id === String(payload.id));
      const entity: Note = {
        id: String(payload.id),
        folder_id:
          payload.folder_id === undefined
            ? (existing?.folder_id ?? null)
            : (payload.folder_id as string | null),
        title: String(payload.title ?? existing?.title ?? ''),
        body_md: String(payload.body_md ?? existing?.body_md ?? ''),
        tags: Array.isArray(payload.tags)
          ? (payload.tags as string[]).map((t) => String(t).trim()).filter(Boolean)
          : (existing?.tags ?? []),
        pinned:
          payload.pinned === undefined ? Boolean(existing?.pinned ?? false) : Boolean(payload.pinned),
        updated_at: nowIso,
        hlc,
        deleted: Boolean(payload.deleted ?? false),
      };
      state.notes = lwwUpsert(state.notes, entity).list;
      delta = makeDelta(hlc, 'note', entity);
      break;
    }
    case 'note.toggle_pin': {
      const existing = state.notes.find((n) => n.id === String(payload.id));
      if (existing) {
        const entity: Note = { ...existing, pinned: !existing.pinned, updated_at: nowIso, hlc };
        state.notes = lwwUpsert(state.notes, entity).list;
        delta = makeDelta(hlc, 'note', entity);
      }
      break;
    }
    case 'note.delete': {
      const existing = state.notes.find((n) => n.id === String(payload.id));
      if (existing) {
        const entity: Note = { ...existing, deleted: true, updated_at: nowIso, hlc };
        state.notes = lwwUpsert(state.notes, entity).list;
        delta = makeDelta(hlc, 'note', entity);
      }
      break;
    }
    case 'habit.upsert': {
      const existing = state.habits.find((h) => h.id === String(payload.id));
      const entity: Habit = {
        id: String(payload.id),
        name: String(payload.name ?? existing?.name ?? 'New Habit'),
        icon: String(payload.icon ?? existing?.icon ?? '✨'),
        color: String(payload.color ?? existing?.color ?? '#D4962A'),
        cadence: (payload.cadence ?? existing?.cadence ?? 'daily') as Habit['cadence'],
        target_per_period: Number(payload.target_per_period ?? existing?.target_per_period ?? 1),
        archived:
          payload.archived === undefined
            ? Boolean(existing?.archived ?? false)
            : Boolean(payload.archived),
        updated_at: nowIso,
        hlc,
        deleted: Boolean(payload.deleted ?? false),
      };
      state.habits = lwwUpsert(state.habits, entity).list;
      delta = makeDelta(hlc, 'habit', entity);
      break;
    }
    case 'habit.toggle_log': {
      const habitId = String(payload.habit_id);
      const dayKey = String(payload.day_key ?? todayKey);
      const logId = `${habitId}:${dayKey}`;
      const existing = state.habit_logs.find(
        (l) => l.id === logId || (l.habit_id === habitId && l.day_key === dayKey)
      );
      const currentlyDone = existing && !existing.deleted && existing.count > 0;
      const entity: HabitLog = {
        id: logId,
        habit_id: habitId,
        day_key: dayKey,
        count: currentlyDone ? 0 : 1,
        updated_at: nowIso,
        hlc,
        deleted: Boolean(currentlyDone),
      };
      state.habit_logs = lwwUpsert(state.habit_logs, entity).list;
      delta = makeDelta(hlc, 'habit_log', entity);
      break;
    }
    case 'habit.delete': {
      const existing = state.habits.find((h) => h.id === String(payload.id));
      if (existing) {
        const entity: Habit = { ...existing, deleted: true, updated_at: nowIso, hlc };
        state.habits = lwwUpsert(state.habits, entity).list;
        delta = makeDelta(hlc, 'habit', entity);
      }
      break;
    }
    case 'todo_list.upsert': {
      const existing = state.todo_lists.find((l) => l.id === String(payload.id));
      const lastKey = state.todo_lists
        .filter((l) => !l.deleted && l.id !== String(payload.id))
        .sort(compareSortKeys)
        .slice(-1)[0]?.sort_key;
      const entity: TodoList = {
        id: String(payload.id),
        name: String(payload.name ?? existing?.name ?? 'New List'),
        icon: String(payload.icon ?? existing?.icon ?? '📝'),
        color: String(payload.color ?? existing?.color ?? '#D4962A'),
        sort_order: Number(payload.sort_order ?? existing?.sort_order ?? state.todo_lists.length * 10 + 10),
        sort_key:
          typeof payload.sort_key === 'string' && payload.sort_key.length > 0
            ? payload.sort_key
            : existing?.sort_key || fracBetween(lastKey, null),
        updated_at: nowIso,
        hlc,
        deleted: Boolean(payload.deleted ?? false),
      };
      state.todo_lists = lwwUpsert(state.todo_lists, entity).list;
      delta = makeDelta(hlc, 'todo_list', entity);
      break;
    }
    case 'todo_list.delete': {
      const existing = state.todo_lists.find((l) => l.id === String(payload.id));
      if (existing) {
        const entity: TodoList = { ...existing, deleted: true, updated_at: nowIso, hlc };
        state.todo_lists = lwwUpsert(state.todo_lists, entity).list;
        delta = makeDelta(hlc, 'todo_list', entity);
      }
      break;
    }
    case 'todo.upsert': {
      const existing = state.todos.find((t) => t.id === String(payload.id));
      const listId = String(payload.list_id ?? existing?.list_id ?? state.todo_lists[0]?.id ?? 'lst_inbox');
      const lastKey = state.todos
        .filter((t) => !t.deleted && t.list_id === listId && t.id !== String(payload.id))
        .sort(compareSortKeys)
        .slice(-1)[0]?.sort_key;
      const entity: TodoItem = {
        id: String(payload.id),
        list_id: listId,
        text: String(payload.text ?? existing?.text ?? ''),
        done: payload.done === undefined ? Boolean(existing?.done ?? false) : Boolean(payload.done),
        priority: (payload.priority ?? existing?.priority ?? 'none') as TodoItem['priority'],
        due_day:
          payload.due_day === undefined
            ? (existing?.due_day ?? null)
            : (payload.due_day as string | null),
        sort_order: Number(payload.sort_order ?? existing?.sort_order ?? state.todos.length * 10 + 10),
        sort_key:
          typeof payload.sort_key === 'string' && payload.sort_key.length > 0
            ? payload.sort_key
            : existing?.sort_key || fracBetween(lastKey, null),
        updated_at: nowIso,
        hlc,
        deleted: Boolean(payload.deleted ?? false),
      };
      state.todos = lwwUpsert(state.todos, entity).list;
      delta = makeDelta(hlc, 'todo', entity);
      break;
    }
    case 'todo.toggle_done': {
      const existing = state.todos.find((t) => t.id === String(payload.id));
      if (existing) {
        const entity: TodoItem = { ...existing, done: !existing.done, updated_at: nowIso, hlc };
        state.todos = lwwUpsert(state.todos, entity).list;
        delta = makeDelta(hlc, 'todo', entity);
      }
      break;
    }
    case 'todo.delete': {
      const existing = state.todos.find((t) => t.id === String(payload.id));
      if (existing) {
        const entity: TodoItem = { ...existing, deleted: true, updated_at: nowIso, hlc };
        state.todos = lwwUpsert(state.todos, entity).list;
        delta = makeDelta(hlc, 'todo', entity);
      }
      break;
    }
    default:
      return {
        ok: false,
        state,
        delta: null,
        habit_stats: computeHabitStats(state, todayKey),
        error: `Unknown command: ${String(cmd.type)}`,
      };
  }

  return {
    ok: true,
    state,
    delta,
    habit_stats: computeHabitStats(state, todayKey),
    error: null,
  };
}
