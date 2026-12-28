import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createStorageAdapter, StoragePort } from './adapters/storage';
import { DEFAULT_SYNC_URL, SyncAdapter } from './adapters/sync';
import { HabitsView } from './components/HabitsView';
import { MiddlePane } from './components/MiddlePane';
import { NoteEditor } from './components/NoteEditor';
import { SearchModal } from './components/SearchModal';
import { Sidebar } from './components/Sidebar';
import { StatusFooter } from './components/StatusFooter';
import { TodosView } from './components/TodosView';
import { emptyState } from './core/engine';
import { fracBetween } from './core/fractionalIndex';
import {
  ActiveView,
  CommandType,
  EngineMode,
  Habit,
  HabitCadence,
  HabitStats,
  Note,
  SearchHit,
  SyncDelta,
  SyncStatus,
  TodoItem,
  TodoPriority,
  WorkspaceState,
} from './types/contract';
import { toDayKey, uid } from './utils/dates';
import { CoreWorkerClient } from './worker/coreClient';

const STORAGE_DEVICE_KEY = 'bloodnote_device_id';
const STORAGE_SPACE_KEY = 'bloodnote_space_id';
const STORAGE_THEME_KEY = 'bloodnote_theme';

function getOrCreateDeviceId(): string {
  try {
    const existing = localStorage.getItem(STORAGE_DEVICE_KEY);
    if (existing) return existing;
    const created = uid('web');
    localStorage.setItem(STORAGE_DEVICE_KEY, created);
    return created;
  } catch {
    return 'web-01';
  }
}

function getInitialSpaceId(): string {
  try {
    return localStorage.getItem(STORAGE_SPACE_KEY) || 'personal';
  } catch {
    return 'personal';
  }
}

function getInitialTheme(): 'light' | 'dark' {
  try {
    const saved = localStorage.getItem(STORAGE_THEME_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // ignore
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export default function App() {
  const deviceId = useMemo(() => getOrCreateDeviceId(), []);
  const [spaceId, setSpaceId] = useState<string>(() => getInitialSpaceId());
  const [theme, setTheme] = useState<'light' | 'dark'>(() => getInitialTheme());

  const [state, setState] = useState<WorkspaceState>(() => emptyState());
  const [habitStats, setHabitStats] = useState<HabitStats[]>([]);
  const [engine, setEngine] = useState<EngineMode>('ts-mirror');
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('offline');
  const [pendingCount, setPendingCount] = useState(0);
  const [ready, setReady] = useState(false);

  const [activeView, setActiveView] = useState<ActiveView>({ kind: 'all' });
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [selectedListId, setSelectedListId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [quickSearchOpen, setQuickSearchOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mobileShowList, setMobileShowList] = useState(false);
  const [toast, setToast] = useState<{ message: string; onUndo?: () => void } | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const workerRef = useRef<CoreWorkerClient | null>(null);
  const storageRef = useRef<StoragePort | null>(null);
  const syncRef = useRef<SyncAdapter | null>(null);
  const stateRef = useRef<WorkspaceState>(state);
  stateRef.current = state;
  // Serializes all worker dispatch & merge calls to eliminate stale-state races
  const opQueueRef = useRef<Promise<unknown>>(Promise.resolve());

  const showToast = useCallback((message: string, onUndo?: () => void) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToast({ message, onUndo });
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, onUndo ? 5000 : 2800);
  }, []);

  // Apply theme attribute
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem(STORAGE_THEME_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  const flushPendingQueue = useCallback(async (currentSpace: string) => {
    const storage = storageRef.current;
    const sync = syncRef.current;
    if (!storage || !sync) return;
    const pending = await storage.loadPendingDeltas(currentSpace);
    setPendingCount(pending.length);
    if (pending.length === 0) return;

    for (const item of pending) {
      const res = await sync.pushDelta(item.delta);
      if (res.ok) {
        await storage.removePendingDelta(item.id);
        if (typeof res.seq === 'number') {
          await storage.saveCursor(currentSpace, res.seq);
        }
      } else {
        break;
      }
    }
    const remaining = await storage.loadPendingDeltas(currentSpace);
    setPendingCount(remaining.length);
  }, []);

  const dispatch = useCallback(
    (type: CommandType, payload: Record<string, unknown>, shouldSync = true) => {
      const run = async () => {
        const worker = workerRef.current;
        const storage = storageRef.current;
        if (!worker || !storage) return null;

        const cmd = {
          type,
          now_iso: new Date().toISOString(),
          device_id: deviceId,
          payload,
        };
        const res = await worker.dispatch(stateRef.current, cmd);
        setEngine(worker.engine);
        if (!res.ok) return res;

        stateRef.current = res.state;
        setState(res.state);
        setHabitStats(res.habit_stats);
        await storage.saveSnapshot(spaceId, res.state);

        if (res.delta) {
          // Append each mutation to the durable operations log (habits_sync.md)
          const opIds: string[] = [];
          for (const entry of res.delta.entries) {
            const opId = `${entry.kind}:${entry.entity.id}:${entry.entity.hlc}`;
            opIds.push(opId);
            await storage.appendOperation({
              op_id: opId,
              space_id: spaceId,
              entity_type: entry.kind,
              entity_id: entry.entity.id,
              hlc_timestamp: entry.entity.hlc,
              device_id: deviceId,
              payload_blob: JSON.stringify(entry),
              is_synced: 0,
            });
          }

          if (shouldSync) {
            const sync = syncRef.current;
            if (sync && sync.status === 'synced') {
              setSyncStatus('syncing');
              const pushed = await sync.pushDelta(res.delta);
              if (pushed.ok) {
                await storage.markOperationsSynced(opIds);
                const cursorSeq = typeof pushed.seq === 'number' ? pushed.seq : 0;
                if (cursorSeq > 0) {
                  await storage.saveCursor(spaceId, cursorSeq);
                }
                const pruned = await storage.compactOperations(
                  spaceId,
                  res.state,
                  res.delta.hlc,
                  cursorSeq
                );
                if (pruned > 0) {
                  void sync.pushSnapshot(cursorSeq, res.delta.hlc, res.state);
                }
                setSyncStatus('synced');
              } else {
                await storage.enqueueDelta({
                  id: uid('q'),
                  spaceId,
                  delta: res.delta,
                  createdAt: cmd.now_iso,
                });
                const q = await storage.loadPendingDeltas(spaceId);
                setPendingCount(q.length);
                setSyncStatus('offline');
              }
            } else {
              await storage.enqueueDelta({
                id: uid('q'),
                spaceId,
                delta: res.delta,
                createdAt: cmd.now_iso,
              });
              const q = await storage.loadPendingDeltas(spaceId);
              setPendingCount(q.length);
            }
          }
        }
        return res;
      };
      const task = opQueueRef.current.then(run, run);
      opQueueRef.current = task.catch(() => {});
      return task;
    },
    [deviceId, spaceId]
  );

  // Initialize Core Worker, IndexedDB storage, and Sync adapter per space
  useEffect(() => {
    let cancelled = false;

    const worker = new CoreWorkerClient();
    const storage = createStorageAdapter();
    workerRef.current = worker;
    storageRef.current = storage;

    (async () => {
      const mode = await worker.init();
      if (cancelled) return;
      setEngine(mode);

      let loaded = await storage.loadSnapshot(spaceId);
      if (!loaded || loaded.notes.length === 0) {
        const seedRes = await worker.dispatch(emptyState(), {
          type: 'state.seed',
          now_iso: new Date().toISOString(),
          device_id: deviceId,
          payload: {},
        });
        loaded = seedRes.state;
        await storage.saveSnapshot(spaceId, loaded);
        if (!cancelled) {
          setHabitStats(seedRes.habit_stats);
        }
      } else {
        const today = toDayKey();
        const stats = await worker.habitStats(loaded, today);
        if (!cancelled) setHabitStats(stats);
      }

      if (cancelled) return;
      stateRef.current = loaded;
      setState(loaded);

      const firstNote = loaded.notes
        .filter((n) => !n.deleted)
        .sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1))[0];
      setSelectedNoteId(firstNote?.id ?? null);
      const firstList = loaded.todo_lists
        .filter((l) => !l.deleted)
        .sort((a, b) => a.sort_order - b.sort_order)[0];
      setSelectedListId(firstList?.id ?? null);

      const pending = await storage.loadPendingDeltas(spaceId);
      setPendingCount(pending.length);
      const cursor = await storage.loadCursor(spaceId);

      const sync = new SyncAdapter({
        baseUrl: DEFAULT_SYNC_URL,
        spaceId,
        deviceId,
        sinceSeq: cursor,
        onRemoteDelta: (delta: SyncDelta, seq: number) => {
          const runMerge = async () => {
            const merged = await worker.merge(stateRef.current, delta);
            if (merged.ok) {
              stateRef.current = merged.state;
              setState(merged.state);
              setHabitStats(merged.habit_stats);
              await storage.saveSnapshot(spaceId, merged.state);
            }
            await storage.saveCursor(spaceId, seq);
          };
          const task = opQueueRef.current.then(runMerge, runMerge);
          opQueueRef.current = task.catch(() => {});
        },
        onStatusChange: (status: SyncStatus) => {
          setSyncStatus(status);
          if (status === 'synced') {
            void flushPendingQueue(spaceId);
          }
        },
      });
      syncRef.current = sync;
      setReady(true);
      void sync.connect();
    })();

    return () => {
      cancelled = true;
      syncRef.current?.dispose();
      syncRef.current = null;
      workerRef.current?.dispose();
      workerRef.current = null;
    };
  }, [spaceId, deviceId, flushPendingQueue]);

  const handleCreateNote = useCallback(async () => {
    const id = uid('note');
    const folderId = activeView.kind === 'folder' ? activeView.folderId : null;
    const tags = activeView.kind === 'tag' ? [activeView.tag] : [];
    const pinned = activeView.kind === 'pinned';
    await dispatch('note.upsert', {
      id,
      folder_id: folderId,
      title: '',
      body_md: '',
      tags,
      pinned,
    });
    setSelectedNoteId(id);
    if (activeView.kind === 'habits' || activeView.kind === 'todos') {
      setActiveView({ kind: 'all' });
    }
    setMobileShowList(false);
  }, [activeView, dispatch]);

  // Global keyboard shortcuts: Cmd/Ctrl+K (search), Cmd/Ctrl+N (new note)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setQuickSearchOpen((o) => !o);
      } else if (mod && e.key.toLowerCase() === 'n' && !quickSearchOpen) {
        e.preventDefault();
        void handleCreateNote();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleCreateNote, quickSearchOpen]);

  const handleSearch = useCallback(async (query: string): Promise<SearchHit[]> => {
    const worker = workerRef.current;
    if (!worker) return [];
    return worker.search(stateRef.current, query);
  }, []);

  const handleSelectSearchHit = useCallback((hit: SearchHit) => {
    if (hit.kind === 'note') {
      setActiveView({ kind: 'all' });
      setSelectedNoteId(hit.id);
      setMobileShowList(false);
    } else {
      setActiveView({ kind: 'todos', listId: hit.list_id ?? null });
      if (hit.list_id) setSelectedListId(hit.list_id);
      setMobileShowList(false);
    }
  }, []);

  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of state.notes) {
      if (n.deleted) continue;
      for (const t of n.tags) {
        counts.set(t, (counts.get(t) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }, [state.notes]);

  const activeNote = useMemo(
    () => state.notes.find((n) => !n.deleted && n.id === selectedNoteId) ?? null,
    [state.notes, selectedNoteId]
  );

  const activeList = useMemo(
    () =>
      state.todo_lists.find((l) => !l.deleted && l.id === selectedListId) ??
      state.todo_lists.find((l) => !l.deleted) ??
      null,
    [state.todo_lists, selectedListId]
  );

  const activeHabitCount = state.habits.filter((h) => !h.deleted && !h.archived).length;
  const activeTodoCount = state.todos.filter((t) => !t.deleted && !t.done).length;

  const handleUpdateNote = useCallback(
    (patch: Partial<Note>) => {
      if (!activeNote) return;
      void dispatch('note.upsert', {
        id: activeNote.id,
        ...patch,
      });
    },
    [activeNote, dispatch]
  );

  const handleDeleteNote = useCallback(async () => {
    if (!activeNote) return;
    const deletedNote = activeNote;
    await dispatch('note.delete', { id: deletedNote.id });

    // Pick the next note inside the current view so deleting inside a folder/tag stays put
    const remaining = stateRef.current.notes
      .filter((n) => {
        if (n.deleted || n.id === deletedNote.id) return false;
        if (activeView.kind === 'pinned') return n.pinned;
        if (activeView.kind === 'folder') return n.folder_id === activeView.folderId;
        if (activeView.kind === 'tag') return n.tags.includes(activeView.tag);
        return true;
      })
      .sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
    setSelectedNoteId(remaining[0]?.id ?? null);

    showToast(`Deleted "${deletedNote.title || 'Untitled Note'}"`, () => {
      void dispatch('note.upsert', {
        id: deletedNote.id,
        folder_id: deletedNote.folder_id,
        title: deletedNote.title,
        body_md: deletedNote.body_md,
        tags: deletedNote.tags,
        pinned: deletedNote.pinned,
        deleted: false,
      });
      setSelectedNoteId(deletedNote.id);
    });
  }, [activeNote, activeView, dispatch, showToast]);

  const handleCreateFolder = useCallback(
    (name: string) => {
      const id = uid('fld');
      void dispatch('folder.upsert', {
        id,
        name,
        icon: '📁',
        sort_order: state.folders.length * 10 + 10,
      });
      setActiveView({ kind: 'folder', folderId: id });
    },
    [dispatch, state.folders.length]
  );

  const handleRenameFolder = useCallback(
    (folderId: string, name: string) => {
      const existing = stateRef.current.folders.find((f) => f.id === folderId);
      if (!existing) return;
      void dispatch('folder.upsert', {
        id: folderId,
        name,
        icon: existing.icon,
        sort_order: existing.sort_order,
      });
    },
    [dispatch]
  );

  const handleDeleteFolder = useCallback(
    (folderId: string) => {
      const existing = stateRef.current.folders.find((f) => f.id === folderId);
      if (!existing) return;
      void dispatch('folder.delete', { id: folderId });
      if (activeView.kind === 'folder' && activeView.folderId === folderId) {
        setActiveView({ kind: 'all' });
      }
      showToast(`Deleted folder "${existing.name}"`, () => {
        void dispatch('folder.upsert', {
          id: existing.id,
          name: existing.name,
          icon: existing.icon,
          sort_order: existing.sort_order,
          deleted: false,
        });
      });
    },
    [activeView, dispatch, showToast]
  );

  const handleCreateList = useCallback(
    (name: string) => {
      const clean = name.trim();
      if (!clean) return;
      const id = uid('lst');
      const palette = ['#D4962A', '#34A853', '#4F7CAC', '#8B5CF6', '#E07A5F'];
      const color = palette[state.todo_lists.length % palette.length];
      void dispatch('todo_list.upsert', {
        id,
        name: clean,
        icon: '📋',
        color,
        sort_order: state.todo_lists.length * 10 + 10,
      });
      setSelectedListId(id);
      setActiveView({ kind: 'todos', listId: id });
    },
    [dispatch, state.todo_lists.length]
  );

  const handleDeleteList = useCallback(
    (listId: string) => {
      const existing = stateRef.current.todo_lists.find((l) => l.id === listId);
      if (!existing) return;
      void dispatch('todo_list.delete', { id: listId });
      if (selectedListId === listId) {
        const next = stateRef.current.todo_lists.find((l) => !l.deleted && l.id !== listId);
        setSelectedListId(next?.id ?? null);
      }
      showToast(`Deleted list "${existing.name}"`, () => {
        void dispatch('todo_list.upsert', {
          id: existing.id,
          name: existing.name,
          icon: existing.icon,
          color: existing.color,
          sort_order: existing.sort_order,
          deleted: false,
        });
      });
    },
    [dispatch, selectedListId, showToast]
  );

  const handleCreateHabit = useCallback(
    (data: { name: string; icon: string; color: string; cadence: HabitCadence }) => {
      void dispatch('habit.upsert', {
        id: uid('hab'),
        name: data.name,
        icon: data.icon,
        color: data.color,
        cadence: data.cadence,
        target_per_period: 1,
        archived: false,
      });
    },
    [dispatch]
  );

  const handleArchiveHabit = useCallback(
    (habit: Habit) => {
      void dispatch('habit.upsert', { id: habit.id, archived: true });
      showToast(`Archived "${habit.name}"`, () => {
        void dispatch('habit.upsert', { id: habit.id, archived: false });
      });
    },
    [dispatch, showToast]
  );

  const handleChangeHabitCadence = useCallback(
    (habit: Habit, cadence: HabitCadence) => {
      void dispatch('habit.upsert', { id: habit.id, cadence });
    },
    [dispatch]
  );

  const handleAddTodo = useCallback(
    (data: { list_id: string; text: string; priority: TodoPriority; due_day: string | null }) => {
      const maxOrder = state.todos
        .filter((t) => t.list_id === data.list_id && !t.deleted)
        .reduce((m, t) => Math.max(m, t.sort_order), 0);
      void dispatch('todo.upsert', {
        id: uid('todo'),
        list_id: data.list_id,
        text: data.text,
        done: false,
        priority: data.priority,
        due_day: data.due_day,
        sort_order: maxOrder + 10,
      });
    },
    [dispatch, state.todos]
  );

  const handleReorderTodo = useCallback(
    async (item: TodoItem, direction: 'up' | 'down', siblings: TodoItem[]) => {
      const idx = siblings.findIndex((s) => s.id === item.id);
      if (idx < 0) return;

      // Single-row fractional index reorder (habits_sync.md)
      let prevKey: string | null = null;
      let nextKey: string | null = null;
      if (direction === 'up') {
        if (idx === 0) return;
        prevKey = idx >= 2 ? siblings[idx - 2].sort_key ?? null : null;
        nextKey = siblings[idx - 1].sort_key ?? null;
      } else {
        if (idx >= siblings.length - 1) return;
        prevKey = siblings[idx + 1].sort_key ?? null;
        nextKey = idx + 2 < siblings.length ? siblings[idx + 2].sort_key ?? null : null;
      }

      const newKey = fracBetween(prevKey, nextKey);
      const targetOrder =
        direction === 'up' ? siblings[idx - 1].sort_order - 1 : siblings[idx + 1].sort_order + 1;

      await dispatch('todo.upsert', {
        id: item.id,
        sort_key: newKey,
        sort_order: targetOrder,
      });
    },
    [dispatch]
  );

  const handleChangeSpace = useCallback((next: string) => {
    setSpaceId(next);
    try {
      localStorage.setItem(STORAGE_SPACE_KEY, next);
    } catch {
      // ignore
    }
  }, []);

  if (!ready) {
    return (
      <div className="empty-state" style={{ height: '100%' }}>
        <div className="brand-mark" style={{ width: 40, height: 40, fontSize: 20 }}>
          B
        </div>
        <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
          Starting Bloodnote Core Worker…
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <div className="app-main">
        <Sidebar
          open={mobileMenuOpen}
          onCloseMobile={() => setMobileMenuOpen(false)}
          activeView={activeView}
          onSelectView={(v) => {
            setActiveView(v);
            if (v.kind === 'todos') {
              setMobileShowList(true);
            } else if (v.kind === 'habits') {
              setMobileShowList(false);
            } else {
              setMobileShowList(true);
            }
          }}
          notes={state.notes}
          folders={state.folders}
          todoLists={state.todo_lists}
          habitCount={activeHabitCount}
          activeTodoCount={activeTodoCount}
          allTags={allTags}
          theme={theme}
          onToggleTheme={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
          syncStatus={syncStatus}
          spaceId={spaceId}
          onChangeSpaceId={handleChangeSpace}
          onCreateFolder={handleCreateFolder}
          onRenameFolder={handleRenameFolder}
          onDeleteFolder={handleDeleteFolder}
          onReconnectSync={() => void syncRef.current?.connect()}
        />

        {activeView.kind !== 'habits' && (
          <MiddlePane
            activeView={activeView}
            notes={state.notes}
            folders={state.folders}
            todoLists={state.todo_lists}
            todos={state.todos}
            selectedNoteId={selectedNoteId}
            selectedListId={activeList?.id ?? null}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            onOpenQuickSearch={() => setQuickSearchOpen(true)}
            onSelectNote={(id) => {
              setSelectedNoteId(id);
              setMobileShowList(false);
            }}
            onCreateNote={() => void handleCreateNote()}
            onSelectList={(id) => {
              setSelectedListId(id);
              setMobileShowList(false);
            }}
            onCreateList={handleCreateList}
            onDeleteList={handleDeleteList}
            onOpenMobileMenu={() => setMobileMenuOpen(true)}
            mobileShow={mobileShowList}
          />
        )}

        {activeView.kind === 'habits' ? (
          <HabitsView
            habits={state.habits}
            logs={state.habit_logs}
            stats={habitStats}
            onToggleLog={(habit_id, day_key) =>
              void dispatch('habit.toggle_log', { habit_id, day_key })
            }
            onCreateHabit={handleCreateHabit}
            onArchiveHabit={handleArchiveHabit}
            onChangeCadence={handleChangeHabitCadence}
            onOpenMobileMenu={() => setMobileMenuOpen(true)}
          />
        ) : activeView.kind === 'todos' ? (
          <TodosView
            list={activeList}
            todos={state.todos}
            onAddTodo={handleAddTodo}
            onToggleDone={(id) => void dispatch('todo.toggle_done', { id })}
            onDeleteTodo={(id) => void dispatch('todo.delete', { id })}
            onReorderTodo={(item, dir, sibs) => void handleReorderTodo(item, dir, sibs)}
            onOpenMobileMenu={() => setMobileMenuOpen(true)}
          />
        ) : (
          <NoteEditor
            note={activeNote}
            folders={state.folders}
            onUpdate={handleUpdateNote}
            onTogglePin={() => activeNote && void dispatch('note.toggle_pin', { id: activeNote.id })}
            onDelete={() => void handleDeleteNote()}
            onCreateNote={() => void handleCreateNote()}
            onBackMobile={() => setMobileShowList(true)}
          />
        )}
      </div>

      <StatusFooter
        engine={engine}
        syncStatus={syncStatus}
        pendingCount={pendingCount}
        deviceId={deviceId}
        spaceId={spaceId}
      />

      <SearchModal
        open={quickSearchOpen}
        onClose={() => setQuickSearchOpen(false)}
        onSearch={handleSearch}
        onSelectHit={handleSelectSearchHit}
      />

      {toast && (
        <div className="toast-banner" role="status" aria-live="polite">
          <span>{toast.message}</span>
          {toast.onUndo && (
            <button
              className="toast-undo-btn"
              onClick={() => {
                toast.onUndo?.();
                setToast(null);
              }}
            >
              Undo
            </button>
          )}
        </div>
      )}
    </div>
  );
}
