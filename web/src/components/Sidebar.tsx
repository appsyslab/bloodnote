import { useEffect, useState } from 'react';
import { ActiveView, Folder, Note, SyncStatus, TodoList } from '../types/contract';

interface SidebarProps {
  open: boolean;
  onCloseMobile: () => void;
  activeView: ActiveView;
  onSelectView: (view: ActiveView) => void;
  notes: Note[];
  folders: Folder[];
  todoLists: TodoList[];
  habitCount: number;
  activeTodoCount: number;
  allTags: { tag: string; count: number }[];
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  syncStatus: SyncStatus;
  spaceId: string;
  onChangeSpaceId: (spaceId: string) => void;
  onCreateFolder: (name: string) => void;
  onRenameFolder: (folderId: string, name: string) => void;
  onDeleteFolder: (folderId: string) => void;
  onReconnectSync: () => void;
}

export function Sidebar({
  open,
  onCloseMobile,
  activeView,
  onSelectView,
  notes,
  folders,
  habitCount,
  activeTodoCount,
  allTags,
  theme,
  onToggleTheme,
  syncStatus,
  spaceId,
  onChangeSpaceId,
  onCreateFolder,
  onRenameFolder,
  onDeleteFolder,
  onReconnectSync,
}: SidebarProps) {
  const [foldersExpanded, setFoldersExpanded] = useState(true);
  const [tagsExpanded, setTagsExpanded] = useState(true);
  const [addingFolder, setAddingFolder] = useState(false);
  const [folderDraft, setFolderDraft] = useState('');
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [spaceDraft, setSpaceDraft] = useState(spaceId);

  useEffect(() => {
    setSpaceDraft(spaceId);
  }, [spaceId]);

  const liveNotes = notes.filter((n) => !n.deleted);
  const pinnedCount = liveNotes.filter((n) => n.pinned).length;

  const isSelected = (kind: ActiveView['kind'], id?: string) => {
    if (activeView.kind !== kind) return false;
    if (activeView.kind === 'folder') return activeView.folderId === id;
    if (activeView.kind === 'tag') return activeView.tag === id;
    return true;
  };

  const select = (v: ActiveView) => {
    onSelectView(v);
    onCloseMobile();
  };

  const submitFolder = () => {
    const trimmed = folderDraft.trim();
    if (trimmed) onCreateFolder(trimmed);
    setFolderDraft('');
    setAddingFolder(false);
  };

  const commitSpace = () => {
    const clean = spaceDraft.trim() || 'default';
    setSpaceDraft(clean);
    if (clean !== spaceId) onChangeSpaceId(clean);
  };

  return (
    <>
      <div className={`sidebar-scrim ${open ? 'open' : ''}`} onClick={onCloseMobile} />
      <aside className={`sidebar ${open ? 'open' : ''}`}>
        <div className="sidebar-header">
          <div className="brand">
            <span className="brand-mark">B</span>
            <span>Bloodnote</span>
          </div>
          <div style={{ display: 'flex', gap: 2 }}>
            <button
              className="icon-btn"
              onClick={onToggleTheme}
              title={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}
              aria-label="Toggle theme"
            >
              {theme === 'light' ? '🌙' : '☀️'}
            </button>
          </div>
        </div>

        <div className="sidebar-scroll">
          {/* Smart Views */}
          <div className="sidebar-section">
            <div className="sidebar-section-header">Views</div>
            <button
              className={`nav-item ${isSelected('all') ? 'active' : ''}`}
              onClick={() => select({ kind: 'all' })}
            >
              <span className="nav-icon">📝</span>
              <span className="nav-label">All Notes</span>
              <span className="nav-count">{liveNotes.length}</span>
            </button>
            <button
              className={`nav-item ${isSelected('pinned') ? 'active' : ''}`}
              onClick={() => select({ kind: 'pinned' })}
            >
              <span className="nav-icon">📌</span>
              <span className="nav-label">Pinned</span>
              <span className="nav-count">{pinnedCount}</span>
            </button>
            <button
              className={`nav-item ${isSelected('habits') ? 'active' : ''}`}
              onClick={() => select({ kind: 'habits' })}
            >
              <span className="nav-icon">🔥</span>
              <span className="nav-label">Habits</span>
              <span className="nav-count">{habitCount}</span>
            </button>
            <button
              className={`nav-item ${isSelected('todos') ? 'active' : ''}`}
              onClick={() => select({ kind: 'todos', listId: null })}
            >
              <span className="nav-icon">✅</span>
              <span className="nav-label">Todos &amp; Lists</span>
              <span className="nav-count">{activeTodoCount}</span>
            </button>
          </div>

          {/* Folders */}
          <div className="sidebar-section">
            <div className="sidebar-section-header">
              <button
                className="sidebar-section-toggle"
                onClick={() => setFoldersExpanded((e) => !e)}
              >
                <span>{foldersExpanded ? '▾' : '▸'}</span>
                <span>Folders</span>
              </button>
              <button
                className="icon-btn"
                style={{ width: 20, height: 20, fontSize: 15 }}
                onClick={() => {
                  setFoldersExpanded(true);
                  setAddingFolder(true);
                }}
                title="New folder"
              >
                +
              </button>
            </div>
            {foldersExpanded && (
              <>
                {folders
                  .filter((f) => !f.deleted)
                  .sort((a, b) => a.sort_order - b.sort_order)
                  .map((folder) => {
                    const count = liveNotes.filter((n) => n.folder_id === folder.id).length;
                    if (renamingFolderId === folder.id) {
                      const commitRename = () => {
                        const clean = renameDraft.trim();
                        if (clean && clean !== folder.name) {
                          onRenameFolder(folder.id, clean);
                        }
                        setRenamingFolderId(null);
                      };
                      return (
                        <div key={folder.id} style={{ padding: '3px 6px' }}>
                          <input
                            autoFocus
                            className="form-input"
                            style={{ width: '100%', padding: '5px 8px', fontSize: 12.5 }}
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') commitRename();
                              if (e.key === 'Escape') setRenamingFolderId(null);
                            }}
                            onBlur={commitRename}
                            aria-label={`Rename folder ${folder.name}`}
                          />
                        </div>
                      );
                    }
                    return (
                      <div key={folder.id} className="nav-item-row">
                        <button
                          className={`nav-item ${isSelected('folder', folder.id) ? 'active' : ''}`}
                          onClick={() => select({ kind: 'folder', folderId: folder.id })}
                        >
                          <span className="nav-icon">{folder.icon}</span>
                          <span className="nav-label">{folder.name}</span>
                          <span className="nav-count">{count}</span>
                        </button>
                        <div className="nav-row-actions">
                          <button
                            className="icon-btn"
                            style={{ width: 20, height: 20, fontSize: 11 }}
                            title="Rename folder"
                            aria-label={`Rename folder ${folder.name}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setRenameDraft(folder.name);
                              setRenamingFolderId(folder.id);
                            }}
                          >
                            ✎
                          </button>
                          <button
                            className="icon-btn"
                            style={{ width: 20, height: 20, fontSize: 11, color: 'var(--danger)' }}
                            title="Delete folder"
                            aria-label={`Delete folder ${folder.name}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onDeleteFolder(folder.id);
                            }}
                          >
                            ✕
                          </button>
                        </div>
                      </div>
                    );
                  })}
                {addingFolder && (
                  <div style={{ padding: '4px 6px' }}>
                    <input
                      autoFocus
                      className="form-input"
                      style={{ width: '100%', padding: '5px 8px', fontSize: 12.5 }}
                      placeholder="Folder name…"
                      value={folderDraft}
                      onChange={(e) => setFolderDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') submitFolder();
                        if (e.key === 'Escape') {
                          setAddingFolder(false);
                          setFolderDraft('');
                        }
                      }}
                      onBlur={submitFolder}
                    />
                  </div>
                )}
              </>
            )}
          </div>

          {/* Tags */}
          {allTags.length > 0 && (
            <div className="sidebar-section">
              <div className="sidebar-section-header">
                <button
                  className="sidebar-section-toggle"
                  onClick={() => setTagsExpanded((e) => !e)}
                >
                  <span>{tagsExpanded ? '▾' : '▸'}</span>
                  <span>Tags</span>
                </button>
              </div>
              {tagsExpanded && (
                <div className="tag-cloud">
                  {allTags.map(({ tag, count }) => (
                    <button
                      key={tag}
                      className={`tag-pill ${isSelected('tag', tag) ? 'active' : ''}`}
                      onClick={() => select({ kind: 'tag', tag })}
                    >
                      <span>#{tag}</span>
                      <span style={{ opacity: 0.6 }}>{count}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Bottom sync & space */}
        <div className="sidebar-bottom">
          <div className="sync-row">
            <span className="sync-pill">
              <span className={`sync-dot ${syncStatus}`} />
              <span>
                {syncStatus === 'synced'
                  ? 'Synced'
                  : syncStatus === 'syncing'
                  ? 'Syncing'
                  : syncStatus === 'connecting'
                  ? 'Connecting'
                  : syncStatus === 'error'
                  ? 'Error'
                  : 'Offline'}
              </span>
            </span>
            <button
              className="icon-btn"
              onClick={onReconnectSync}
              title="Reconnect sync relay"
              aria-label="Reconnect sync relay"
            >
              ↻
            </button>
          </div>
          <div className="space-input-row">
            <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>Space</span>
            <input
              className="space-input"
              value={spaceDraft}
              onChange={(e) => setSpaceDraft(e.target.value)}
              onBlur={commitSpace}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitSpace();
              }}
              aria-label="Sync space ID"
            />
          </div>
        </div>
      </aside>
    </>
  );
}
