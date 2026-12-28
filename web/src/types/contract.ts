// Exact TypeScript mirror of /CONTRACT.md

export interface EntityMeta {
  id: string;
  hlc: string;
  updated_at: string;
  deleted: boolean;
}

export interface Folder extends EntityMeta {
  name: string;
  icon: string;
  sort_order: number;
}

export interface Note extends EntityMeta {
  folder_id: string | null;
  title: string;
  body_md: string;
  tags: string[];
  pinned: boolean;
}

export type HabitCadence = 'daily' | 'weekdays' | 'weekly';

export interface Habit extends EntityMeta {
  name: string;
  icon: string;
  color: string;
  cadence: HabitCadence;
  target_per_period: number;
  archived: boolean;
}

export interface HabitLog extends EntityMeta {
  habit_id: string;
  day_key: string; // YYYY-MM-DD
  count: number;
}

export interface TodoList extends EntityMeta {
  name: string;
  icon: string;
  color: string;
  sort_order: number;
  sort_key?: string;
}

export type TodoPriority = 'none' | 'low' | 'medium' | 'high';

export interface TodoItem extends EntityMeta {
  list_id: string;
  text: string;
  done: boolean;
  priority: TodoPriority;
  due_day: string | null; // YYYY-MM-DD
  sort_order: number;
  sort_key?: string;
}

export interface HabitStats {
  habit_id: string;
  current_streak: number;
  best_streak: number;
  completed_today: boolean;
  total_completions: number;
  completion_rate_30d: number; // 0..1
}

export interface WorkspaceState {
  folders: Folder[];
  notes: Note[];
  habits: Habit[];
  habit_logs: HabitLog[];
  todo_lists: TodoList[];
  todos: TodoItem[];
  clock: number;
}

export type EntityKind =
  | 'folder'
  | 'note'
  | 'habit'
  | 'habit_log'
  | 'todo_list'
  | 'todo';

export interface DeltaEntry {
  kind: EntityKind;
  entity: Folder | Note | Habit | HabitLog | TodoList | TodoItem;
}

export interface SyncDelta {
  hlc: string;
  entries: DeltaEntry[];
}

export type CommandType =
  | 'folder.upsert'
  | 'folder.delete'
  | 'note.upsert'
  | 'note.toggle_pin'
  | 'note.delete'
  | 'habit.upsert'
  | 'habit.toggle_log'
  | 'habit.delete'
  | 'todo_list.upsert'
  | 'todo_list.delete'
  | 'todo.upsert'
  | 'todo.toggle_done'
  | 'todo.delete'
  | 'state.seed';

export interface CommandEnvelope<T = Record<string, unknown>> {
  type: CommandType;
  now_iso: string;
  device_id: string;
  payload: T;
}

export interface CoreResponse {
  ok: boolean;
  state: WorkspaceState;
  delta: SyncDelta | null;
  habit_stats: HabitStats[];
  error: string | null;
}

export interface SearchHit {
  kind: 'note' | 'todo';
  id: string;
  title: string;
  snippet: string;
  folder_id?: string | null;
  list_id?: string;
  tags?: string[];
  score: number;
}

export interface EncryptedDeltaEnvelope {
  device_id: string;
  hlc: string;
  ciphertext: string; // base64
  nonce: string; // base64
  version: 1;
}

export interface RemoteDeltaRecord extends EncryptedDeltaEnvelope {
  seq: number;
  space_id: string;
  received_at: string;
}

export interface EncryptedSnapshotEnvelope {
  device_id: string;
  base_seq: number;
  hlc: string;
  ciphertext: string; // base64
  nonce: string; // base64
  version: 1;
}

export interface RemoteSnapshotRecord extends EncryptedSnapshotEnvelope {
  space_id: string;
  received_at: string;
}

export type EngineMode = 'wasm' | 'ts-mirror';

export type SyncStatus = 'offline' | 'connecting' | 'synced' | 'syncing' | 'error';

export type ActiveView =
  | { kind: 'all' }
  | { kind: 'pinned' }
  | { kind: 'habits' }
  | { kind: 'todos'; listId: string | null }
  | { kind: 'folder'; folderId: string }
  | { kind: 'tag'; tag: string };
