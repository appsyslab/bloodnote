import { useState } from 'react';
import { compareSortKeys } from '../core/fractionalIndex';
import { TodoItem, TodoList, TodoPriority } from '../types/contract';
import { formatShortDueDate } from '../utils/dates';

interface TodosViewProps {
  list: TodoList | null;
  todos: TodoItem[];
  onAddTodo: (data: {
    list_id: string;
    text: string;
    priority: TodoPriority;
    due_day: string | null;
  }) => void;
  onToggleDone: (id: string) => void;
  onDeleteTodo: (id: string) => void;
  onReorderTodo: (item: TodoItem, direction: 'up' | 'down', siblings: TodoItem[]) => void;
  onOpenMobileMenu: () => void;
}

type FilterMode = 'all' | 'active' | 'done';

export function TodosView({
  list,
  todos,
  onAddTodo,
  onToggleDone,
  onDeleteTodo,
  onReorderTodo,
  onOpenMobileMenu,
}: TodosViewProps) {
  const [text, setText] = useState('');
  const [priority, setPriority] = useState<TodoPriority>('none');
  const [dueDay, setDueDay] = useState('');
  const [filter, setFilter] = useState<FilterMode>('all');

  if (!list) {
    return (
      <main className="content-pane">
        <div className="empty-state">
          <div className="empty-state-icon">✅</div>
          <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-primary)' }}>
            Select a list to view tasks
          </div>
        </div>
      </main>
    );
  }

  const listItems = todos
    .filter((t) => !t.deleted && t.list_id === list.id)
    .sort(compareSortKeys);

  const visibleItems = listItems.filter((t) => {
    if (filter === 'active') return !t.done;
    if (filter === 'done') return t.done;
    return true;
  });

  const activeCount = listItems.filter((t) => !t.done).length;
  const doneCount = listItems.filter((t) => t.done).length;

  const submit = () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    onAddTodo({
      list_id: list.id,
      text: trimmed,
      priority,
      due_day: dueDay || null,
    });
    setText('');
    setPriority('none');
    setDueDay('');
  };

  return (
    <main className="content-pane">
      <div className="view-scroll">
        <div className="todos-wrap">
          <div className="view-header">
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button className="icon-btn mobile-menu-btn" onClick={onOpenMobileMenu}>
                  ☰
                </button>
                <h1 className="view-title" style={{ color: list.color }}>
                  {list.icon} {list.name}
                </h1>
              </div>
              <p className="view-subtitle">
                {activeCount} active · {doneCount} completed
              </p>
            </div>
          </div>

          {/* Quick-add bar */}
          <div className="quick-add-bar">
            <input
              type="text"
              placeholder={`Add a task to ${list.name}…`}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submit();
              }}
            />
            <select
              value={priority}
              onChange={(e) => setPriority(e.target.value as TodoPriority)}
              aria-label="Priority"
            >
              <option value="none">No priority</option>
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
            </select>
            <input
              type="date"
              value={dueDay}
              onChange={(e) => setDueDay(e.target.value)}
              aria-label="Due date"
            />
            <button className="primary-btn" onClick={submit} style={{ padding: '6px 12px' }}>
              Add
            </button>
          </div>

          <div className="todo-filter-bar">
            <div className="segmented" role="group" aria-label="Filter tasks">
              <button className={filter === 'all' ? 'active' : ''} onClick={() => setFilter('all')}>
                All ({listItems.length})
              </button>
              <button
                className={filter === 'active' ? 'active' : ''}
                onClick={() => setFilter('active')}
              >
                Active ({activeCount})
              </button>
              <button
                className={filter === 'done' ? 'active' : ''}
                onClick={() => setFilter('done')}
              >
                Done ({doneCount})
              </button>
            </div>
          </div>

          <div className="todo-items-list">
            {visibleItems.map((item, idx) => {
              const due = item.due_day ? formatShortDueDate(item.due_day) : null;
              return (
                <div key={item.id} className={`todo-row ${item.done ? 'done' : ''}`}>
                  <button
                    className={`todo-circle ${item.done ? 'done' : ''}`}
                    style={
                      item.done
                        ? { background: list.color }
                        : { borderColor: item.priority === 'high' ? 'var(--danger)' : undefined }
                    }
                    onClick={() => onToggleDone(item.id)}
                    aria-label={item.done ? 'Mark incomplete' : 'Mark complete'}
                  >
                    {item.done ? '✓' : ''}
                  </button>
                  <span className={`todo-text ${item.done ? 'done' : ''}`}>{item.text}</span>
                  {item.priority !== 'none' && (
                    <span className={`priority-pill ${item.priority}`}>{item.priority}</span>
                  )}
                  {due && (
                    <span
                      className={`due-badge ${due.overdue && !item.done ? 'overdue' : ''} ${
                        due.today && !item.done ? 'today' : ''
                      }`}
                    >
                      {due.label}
                    </span>
                  )}
                  <div className="todo-actions">
                    <button
                      className="icon-btn"
                      style={{ width: 24, height: 24, fontSize: 12 }}
                      disabled={idx === 0}
                      onClick={() => onReorderTodo(item, 'up', visibleItems)}
                      title="Move up"
                    >
                      ↑
                    </button>
                    <button
                      className="icon-btn"
                      style={{ width: 24, height: 24, fontSize: 12 }}
                      disabled={idx === visibleItems.length - 1}
                      onClick={() => onReorderTodo(item, 'down', visibleItems)}
                      title="Move down"
                    >
                      ↓
                    </button>
                    <button
                      className="icon-btn"
                      style={{ width: 24, height: 24, fontSize: 12, color: 'var(--danger)' }}
                      onClick={() => onDeleteTodo(item.id)}
                      title="Delete task"
                    >
                      ✕
                    </button>
                  </div>
                </div>
              );
            })}

            {visibleItems.length === 0 && (
              <div className="empty-state" style={{ padding: '36px 16px' }}>
                <div className="empty-state-icon">🎉</div>
                <div style={{ fontSize: 13 }}>
                  {filter === 'done'
                    ? 'No completed tasks yet.'
                    : 'All clear! Add a task above.'}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}
