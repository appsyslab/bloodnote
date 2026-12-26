import { WorkspaceState } from '../types/contract';
import { addDays, toDayKey } from '../utils/dates';
import { formatHlc } from './hlc';

export function buildSeedWorkspace(nowIso: string, deviceId: string): WorkspaceState {
  let c = 1;
  const h = () => formatHlc(nowIso, c++, deviceId);
  const hoursAgo = (hrs: number) =>
    new Date(Date.parse(nowIso) - hrs * 3600_000).toISOString().replace(/\.\d{3}Z$/, 'Z');

  const today = toDayKey(new Date(nowIso));

  const folders = [
    { id: 'fld_personal', name: 'Personal', icon: '🏡', sort_order: 10, updated_at: nowIso, hlc: h(), deleted: false },
    { id: 'fld_work', name: 'Work & Design', icon: '💼', sort_order: 20, updated_at: nowIso, hlc: h(), deleted: false },
    { id: 'fld_ideas', name: 'Ideas & Reading', icon: '✨', sort_order: 30, updated_at: nowIso, hlc: h(), deleted: false },
  ];

  const notes = [
    {
      id: 'note_welcome',
      folder_id: 'fld_personal',
      title: 'Welcome to Bloodnote',
      body_md: `A quiet, local-first space for your **notes**, **habits**, and **lists** — powered by a deterministic CRDT core running inside a Web Worker.

## Why it feels fast
- [x] Offline-first writes committed to IndexedDB
- [x] Client-side AES-GCM-256 encryption before sync
- [x] Shared Blood core contract across Apple & Web
- [ ] Try pressing \`⌘K\` (or \`Ctrl+K\`) to jump anywhere

> "The best tools disappear into the texture of thinking."

### Quick tips
Click any checkbox right in **Preview** or **Split** mode to toggle it. Use the sidebar to switch between folders, tags, habits, and lists.`,
      tags: ['guide', 'local-first'],
      pinned: true,
      updated_at: hoursAgo(0.2),
      hlc: h(),
      deleted: false,
    },
    {
      id: 'note_architecture',
      folder_id: 'fld_work',
      title: 'Hexagonal Sync Notes',
      body_md: `Notes on our **ports & adapters** architecture for Bloodnote.

## Core boundary
All state transitions go through coarse-grained JSON commands:
- \`companion_dispatch(state, cmd)\`
- \`companion_merge(local, remote_delta)\`
- \`companion_search(state, query)\`
- \`companion_habit_stats(state, today_key)\`

## Next milestones
- [x] Ship LWW-Element-Set with HLC timestamps
- [x] Encrypt deltas with Web Crypto AES-GCM
- [ ] Compile \`companion_core.wasm\` and drop into \`/public\`
- [ ] Verify multi-device convergence with iOS & macOS`,
      tags: ['architecture', 'blood', 'sync'],
      pinned: true,
      updated_at: hoursAgo(2),
      hlc: h(),
      deleted: false,
    },
    {
      id: 'note_weekly_plan',
      folder_id: 'fld_personal',
      title: 'Weekend Reset & Rituals',
      body_md: `Keep Sunday mornings slow and uncluttered.

- [x] Brew pour-over coffee & journal 10 minutes
- [ ] Water the plants on the balcony
- [ ] Plan meals for the week ahead
- [ ] Evening walk without headphones

## Reading list
1. *The Timeless Way of Building* — Christopher Alexander
2. *Working in Public* — Nadia Eghbal`,
      tags: ['rituals', 'weekend'],
      pinned: false,
      updated_at: hoursAgo(18),
      hlc: h(),
      deleted: false,
    },
    {
      id: 'note_design_tokens',
      folder_id: 'fld_work',
      title: 'Warm Paper Palette Notes',
      body_md: `Inspired by Apple Notes and analog stationery:

- Canvas: warm alabaster \`#FAF9F6\` (light) / deep slate \`#1C1C1E\` (dark)
- Accent: sunlit amber-gold \`#D4962A\`
- Borders: hairline subtle dividers for effortless hierarchy
- Typography: system UI stack with crisp line height & generous margins`,
      tags: ['design', 'ui'],
      pinned: false,
      updated_at: hoursAgo(42),
      hlc: h(),
      deleted: false,
    },
    {
      id: 'note_book_notes',
      folder_id: 'fld_ideas',
      title: 'Fragments & Quotes',
      body_md: `> "Simplicity is about subtracting the obvious and adding the meaningful." — John Maeda

Small notes worth keeping:
- Local-first software should feel instantaneous even on airplane Wi-Fi.
- Streaks are most motivating when they forgive rest days gracefully.
- A crisp checklist beats a bloated project board 90% of the time.`,
      tags: ['quotes', 'ideas'],
      pinned: false,
      updated_at: hoursAgo(96),
      hlc: h(),
      deleted: false,
    },
  ];

  const habits = [
    {
      id: 'hab_write',
      name: 'Morning Pages',
      icon: '✍️',
      color: '#D4962A',
      cadence: 'daily' as const,
      target_per_period: 1,
      archived: false,
      updated_at: nowIso,
      hlc: h(),
      deleted: false,
    },
    {
      id: 'hab_move',
      name: 'Move 30 Minutes',
      icon: '🏃',
      color: '#34A853',
      cadence: 'daily' as const,
      target_per_period: 1,
      archived: false,
      updated_at: nowIso,
      hlc: h(),
      deleted: false,
    },
    {
      id: 'hab_read',
      name: 'Read 20 Pages',
      icon: '📖',
      color: '#4F7CAC',
      cadence: 'daily' as const,
      target_per_period: 1,
      archived: false,
      updated_at: nowIso,
      hlc: h(),
      deleted: false,
    },
    {
      id: 'hab_deepwork',
      name: 'Deep Work Block',
      icon: '🎯',
      color: '#8B5CF6',
      cadence: 'weekdays' as const,
      target_per_period: 1,
      archived: false,
      updated_at: nowIso,
      hlc: h(),
      deleted: false,
    },
    {
      id: 'hab_hydrate',
      name: 'No Screens After 10pm',
      icon: '🌙',
      color: '#E07A5F',
      cadence: 'daily' as const,
      target_per_period: 1,
      archived: false,
      updated_at: nowIso,
      hlc: h(),
      deleted: false,
    },
  ];

  // Realistic 30-day habit history so streaks & heatmaps look alive
  const habit_logs = [];
  const patterns: Record<string, number[]> = {
    hab_write: [0, 1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 14, 15, 16, 18, 19, 21, 22, 24, 25, 27, 28],
    hab_move: [1, 2, 3, 4, 6, 7, 8, 10, 11, 13, 14, 15, 17, 18, 20, 22, 23, 25, 26, 29],
    hab_read: [0, 1, 2, 3, 5, 6, 7, 9, 10, 11, 12, 13, 15, 16, 17, 19, 20, 21, 23, 24, 26, 27, 29],
    hab_deepwork: [0, 1, 2, 3, 4, 7, 8, 9, 10, 11, 14, 15, 16, 18, 21, 22, 23, 24, 25, 28],
    hab_hydrate: [1, 2, 4, 5, 7, 8, 9, 12, 13, 15, 16, 18, 19, 22, 23, 26, 27],
  };

  for (const hab of habits) {
    const offsets = patterns[hab.id] || [];
    for (const offset of offsets) {
      const dk = addDays(today, -offset);
      habit_logs.push({
        id: `${hab.id}:${dk}`,
        habit_id: hab.id,
        day_key: dk,
        count: 1,
        updated_at: nowIso,
        hlc: h(),
        deleted: false,
      });
    }
  }

  const todo_lists = [
    { id: 'lst_inbox', name: 'Inbox', icon: '📥', color: '#D4962A', sort_order: 10, updated_at: nowIso, hlc: h(), deleted: false },
    { id: 'lst_groceries', name: 'Groceries', icon: '🛒', color: '#34A853', sort_order: 20, updated_at: nowIso, hlc: h(), deleted: false },
    { id: 'lst_personal', name: 'Personal', icon: '🌿', color: '#4F7CAC', sort_order: 30, updated_at: nowIso, hlc: h(), deleted: false },
  ];

  const todos = [
    {
      id: 'todo_1',
      list_id: 'lst_inbox',
      text: 'Review sync relay SSE reconnect edge cases',
      done: false,
      priority: 'high' as const,
      due_day: today,
      sort_order: 10,
      updated_at: nowIso,
      hlc: h(),
      deleted: false,
    },
    {
      id: 'todo_2',
      list_id: 'lst_inbox',
      text: 'Reply to Maya about weekend hike trailhead',
      done: false,
      priority: 'medium' as const,
      due_day: addDays(today, 1),
      sort_order: 20,
      updated_at: nowIso,
      hlc: h(),
      deleted: false,
    },
    {
      id: 'todo_3',
      list_id: 'lst_inbox',
      text: 'Test keyboard shortcuts on Safari & Arc',
      done: true,
      priority: 'low' as const,
      due_day: null,
      sort_order: 30,
      updated_at: nowIso,
      hlc: h(),
      deleted: false,
    },
    {
      id: 'todo_4',
      list_id: 'lst_groceries',
      text: 'Whole bean espresso (Ethiopian light roast)',
      done: false,
      priority: 'high' as const,
      due_day: today,
      sort_order: 10,
      updated_at: nowIso,
      hlc: h(),
      deleted: false,
    },
    {
      id: 'todo_5',
      list_id: 'lst_groceries',
      text: 'Sourdough loaf & cultured butter',
      done: false,
      priority: 'none' as const,
      due_day: null,
      sort_order: 20,
      updated_at: nowIso,
      hlc: h(),
      deleted: false,
    },
    {
      id: 'todo_6',
      list_id: 'lst_groceries',
      text: 'Avocados, lemons, flaky sea salt',
      done: true,
      priority: 'none' as const,
      due_day: null,
      sort_order: 30,
      updated_at: nowIso,
      hlc: h(),
      deleted: false,
    },
    {
      id: 'todo_7',
      list_id: 'lst_personal',
      text: 'Renew library hold for Designing Data-Intensive Apps',
      done: false,
      priority: 'medium' as const,
      due_day: addDays(today, 2),
      sort_order: 10,
      updated_at: nowIso,
      hlc: h(),
      deleted: false,
    },
    {
      id: 'todo_8',
      list_id: 'lst_personal',
      text: 'Backup photo archive to cold storage',
      done: false,
      priority: 'low' as const,
      due_day: addDays(today, 5),
      sort_order: 20,
      updated_at: nowIso,
      hlc: h(),
      deleted: false,
    },
  ];

  return {
    folders,
    notes,
    habits,
    habit_logs,
    todo_lists,
    todos,
    clock: c,
  };
}
