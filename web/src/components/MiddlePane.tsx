import { useState } from 'react';
import { ActiveView, Folder, Note, TodoItem, TodoList } from '../types/contract';
import { formatRelativeTime } from '../utils/dates';

interface MiddlePaneProps {
  activeView: ActiveView;
  notes: Note[];
  folders: Folder[];
  todoLists: TodoList[];
  todos: TodoItem[];
  selectedNoteId: string | null;
  selectedListId: string | null;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onOpenQuickSearch: () => void;
  onSelectNote: (noteId: string) => void;
  onCreateNote: () => void;
  onSelectList: (listId: string) => void;
  onCreateList: (name: string) => void;
  onDeleteList: (listId: string) => void;
  onOpenMobileMenu: () => void;
  mobileShow: boolean;
}

function getChecklistProgress(md: string): { done: number; total: number } {
  const matches = md.match(/^- \[( |x|X)\]/gm);
  if (!matches) return { done: 0, total: 0 };
  const done = matches.filter((m) => m.includes('x') || m.includes('X')).length;
  return { done, total: matches.length };
}

function plainSnippet(md: string): string {
  return md
    .replace(/^#+\s*/gm, '')
    .replace(/- \[( |x|X)\]\s*/g, '')
    .replace(/[*_`>#]/g, '')
    .replace(/\n+/g, ' ')
    .trim();
}

export function MiddlePane({
  activeView,
  notes,
  folders,
  todoLists,
  todos,
  selectedNoteId,
  selectedListId,
  searchQuery,
  onSearchChange,
  onOpenQuickSearch,
  onSelectNote,
  onCreateNote,
  onSelectList,
  onCreateList,
  onDeleteList,
  onOpenMobileMenu,
  mobileShow,
}: MiddlePaneProps) {
  const [addingList, setAddingList] = useState(false);
  const [listDraft, setListDraft] = useState('');

  if (activeView.kind === 'todos') {
    const liveLists = todoLists
      .filter((l) => !l.deleted)
      .sort((a, b) => a.sort_order - b.sort_order);

    const submitList = () => {
      const clean = listDraft.trim();
      if (clean) onCreateList(clean);
      setListDraft('');
      setAddingList(false);
    };

    return (
      <section className={`middle-pane ${mobileShow ? 'mobile-show' : ''}`}>
        <div className="middle-header">
          <div className="middle-title-wrap">
            <button className="icon-btn mobile-menu-btn" onClick={onOpenMobileMenu} aria-label="Open menu">
              ☰
            </button>
            <span className="middle-title">Lists</span>
          </div>
          <button
            className="icon-btn"
            onClick={() => setAddingList(true)}
            title="New list"
            aria-label="New list"
            style={{ fontSize: 18 }}
          >
            +
          </button>
        </div>

        <div className="middle-scroll">
          {addingList && (
            <div style={{ padding: '2px 2px 8px' }}>
              <input
                autoFocus
                className="form-input"
                style={{ width: '100%', padding: '7px 10px', fontSize: 13 }}
                placeholder="New list name…"
                value={listDraft}
                onChange={(e) => setListDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') submitList();
                  if (e.key === 'Escape') {
                    setAddingList(false);
                    setListDraft('');
                  }
                }}
                onBlur={submitList}
                aria-label="New list name"
              />
            </div>
          )}
          {liveLists.map((list) => {
            const items = todos.filter((t) => !t.deleted && t.list_id === list.id);
            const active = items.filter((t) => !t.done).length;
            const done = items.filter((t) => t.done).length;
            const isActive = selectedListId === list.id;
            return (
              <div key={list.id} className="todo-list-row">
                <button
                  className={`todo-list-card ${isActive ? 'active' : ''}`}
                  onClick={() => onSelectList(list.id)}
                >
                  <span className="todo-list-icon" style={{ background: list.color }}>
                    {list.icon}
                  </span>
                  <div className="todo-list-meta">
                    <div className="todo-list-name">{list.name}</div>
                    <div className="todo-list-sub">
                      {active} active{done > 0 ? ` · ${done} done` : ''}
                    </div>
                  </div>
                  <span className="nav-count" style={{ fontWeight: 600 }}>
                    {active}
                  </span>
                </button>
                <button
                  className="icon-btn list-delete-btn"
                  title={`Delete ${list.name}`}
                  aria-label={`Delete list ${list.name}`}
                  style={{ width: 22, height: 22, fontSize: 11, color: 'var(--danger)' }}
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteList(list.id);
                  }}
                >
                  ✕
                </button>
              </div>
            );
          })}
          {liveLists.length === 0 && !addingList && (
            <div className="empty-state" style={{ padding: '40px 18px' }}>
              <div className="empty-state-icon">📋</div>
              <div style={{ fontSize: 13 }}>No lists yet.</div>
              <button className="secondary-btn" onClick={() => setAddingList(true)}>
                + New List
              </button>
            </div>
          )}
        </div>
      </section>
    );
  }

  let heading = 'All Notes';
  if (activeView.kind === 'pinned') heading = 'Pinned';
  if (activeView.kind === 'folder') {
    const f = folders.find((x) => x.id === activeView.folderId);
    heading = f ? `${f.icon} ${f.name}` : 'Folder';
  }
  if (activeView.kind === 'tag') heading = `#${activeView.tag}`;

  const q = searchQuery.trim().toLowerCase();
  const filtered = notes
    .filter((n) => {
      if (n.deleted) return false;
      if (activeView.kind === 'pinned' && !n.pinned) return false;
      if (activeView.kind === 'folder' && n.folder_id !== activeView.folderId) return false;
      if (activeView.kind === 'tag' && !n.tags.includes(activeView.tag)) return false;
      if (q) {
        return (
          n.title.toLowerCase().includes(q) ||
          n.body_md.toLowerCase().includes(q) ||
          n.tags.some((t) => t.toLowerCase().includes(q))
        );
      }
      return true;
    })
    .sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));

  const pinnedNotes = activeView.kind === 'pinned' ? [] : filtered.filter((n) => n.pinned);
  const regularNotes = activeView.kind === 'pinned' ? filtered : filtered.filter((n) => !n.pinned);

  const renderCard = (note: Note) => {
    const progress = getChecklistProgress(note.body_md);
    const snippet = plainSnippet(note.body_md) || 'No additional text';
    const dotCount = Math.min(progress.total, 5);
    const doneDots = progress.total > 0 ? Math.round((progress.done / progress.total) * dotCount) : 0;

    return (
      <button
        key={note.id}
        className={`note-card ${selectedNoteId === note.id ? 'active' : ''}`}
        onClick={() => onSelectNote(note.id)}
      >
        <div className="note-card-top">
          {note.pinned && (
            <span style={{ fontSize: 11 }} title="Pinned">
              📌
            </span>
          )}
          <span className="note-card-title">{note.title || 'Untitled Note'}</span>
        </div>
        <div className="note-card-snippet">{snippet}</div>
        <div className="note-card-meta">
          <span>{formatRelativeTime(note.updated_at)}</span>
          {progress.total > 0 && (
            <span className="check-dot-bar" title={`${progress.done}/${progress.total} completed`}>
              {Array.from({ length: dotCount }).map((_, i) => (
                <span key={i} className={`check-dot ${i < doneDots ? 'done' : ''}`} />
              ))}
              <span style={{ marginLeft: 2 }}>
                {progress.done}/{progress.total}
              </span>
            </span>
          )}
        </div>
      </button>
    );
  };

  return (
    <section className={`middle-pane ${mobileShow ? 'mobile-show' : ''}`}>
      <div className="middle-header">
        <div className="middle-title-wrap">
          <button className="icon-btn mobile-menu-btn" onClick={onOpenMobileMenu}>
            ☰
          </button>
          <span className="middle-title">{heading}</span>
        </div>
        <button
          className="icon-btn"
          onClick={onCreateNote}
          title="New note (⌘/Ctrl+N)"
          style={{ fontSize: 18 }}
        >
          ✎
        </button>
      </div>

      <div className="search-box">
        <span style={{ fontSize: 12, opacity: 0.6 }}>🔍</span>
        <input
          placeholder="Filter notes…"
          value={searchQuery}
          onChange={(e) => onSearchChange(e.target.value)}
        />
        <button className="kbd-hint" onClick={onOpenQuickSearch} title="Quick jump search">
          ⌘K
        </button>
      </div>

      <div className="middle-scroll">
        {pinnedNotes.length > 0 && (
          <>
            <div className="list-group-label">Pinned</div>
            {pinnedNotes.map(renderCard)}
          </>
        )}
        {regularNotes.length > 0 && (
          <>
            {pinnedNotes.length > 0 && <div className="list-group-label">Notes</div>}
            {regularNotes.map(renderCard)}
          </>
        )}
        {filtered.length === 0 && (
          <div className="empty-state" style={{ padding: '40px 18px' }}>
            <div className="empty-state-icon">🗒️</div>
            <div style={{ fontSize: 13 }}>No notes here yet.</div>
            <button className="secondary-btn" onClick={onCreateNote}>
              + New Note
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
