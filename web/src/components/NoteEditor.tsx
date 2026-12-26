import React, { useRef, useState } from 'react';
import { Folder, Note } from '../types/contract';
import { formatRelativeTime } from '../utils/dates';

interface NoteEditorProps {
  note: Note | null;
  folders: Folder[];
  onUpdate: (patch: Partial<Note>) => void;
  onTogglePin: () => void;
  onDelete: () => void;
  onCreateNote: () => void;
  onBackMobile: () => void;
}

type EditorMode = 'edit' | 'split' | 'preview';

function renderInline(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('*') && token.endsWith('*')) {
      parts.push(<em key={key++}>{token.slice(1, -1)}</em>);
    } else if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(<code key={key++}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith('[')) {
      const m = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (m) {
        const rawUrl = m[2].trim();
        const isSafe =
          rawUrl.startsWith('https://') ||
          rawUrl.startsWith('http://') ||
          rawUrl.startsWith('mailto:') ||
          rawUrl.startsWith('/') ||
          rawUrl.startsWith('#');
        if (isSafe) {
          parts.push(
            <a key={key++} href={rawUrl} target="_blank" rel="noopener noreferrer">
              {m[1]}
            </a>
          );
        } else {
          parts.push(m[1]);
        }
      } else {
        parts.push(token);
      }
    }
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

function MarkdownPreview({
  markdown,
  onToggleCheckbox,
}: {
  markdown: string;
  onToggleCheckbox: (lineIndex: number) => void;
}) {
  const lines = markdown.split('\n');
  const elements: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const lineIdx = i;

    if (line.trim().startsWith('```')) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      i++; // consume closing fence
      elements.push(
        <pre key={`code-${lineIdx}`} className="md-code-block">
          <code>{codeLines.join('\n')}</code>
        </pre>
      );
      continue;
    }

    const checkMatch = line.match(/^(\s*)- \[( |x|X)\]\s*(.*)$/);
    if (checkMatch) {
      const checked = checkMatch[2].toLowerCase() === 'x';
      const content = checkMatch[3];
      elements.push(
        <div
          key={`chk-${lineIdx}`}
          className="md-check-row"
          onClick={() => onToggleCheckbox(lineIdx)}
          role="checkbox"
          aria-checked={checked}
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === ' ' || e.key === 'Enter') {
              e.preventDefault();
              onToggleCheckbox(lineIdx);
            }
          }}
        >
          <span className={`md-checkbox ${checked ? 'checked' : ''}`}>
            {checked ? '✓' : ''}
          </span>
          <span className={`md-check-text ${checked ? 'checked' : ''}`}>
            {renderInline(content)}
          </span>
        </div>
      );
      i++;
      continue;
    }

    if (line.startsWith('### ')) {
      elements.push(<h3 key={`h3-${lineIdx}`}>{renderInline(line.slice(4))}</h3>);
      i++;
      continue;
    }
    if (line.startsWith('## ')) {
      elements.push(<h2 key={`h2-${lineIdx}`}>{renderInline(line.slice(3))}</h2>);
      i++;
      continue;
    }
    if (line.startsWith('# ')) {
      elements.push(<h1 key={`h1-${lineIdx}`}>{renderInline(line.slice(2))}</h1>);
      i++;
      continue;
    }
    if (line.startsWith('> ')) {
      elements.push(<blockquote key={`bq-${lineIdx}`}>{renderInline(line.slice(2))}</blockquote>);
      i++;
      continue;
    }
    if (line.match(/^[-*]\s+/)) {
      const items: React.ReactNode[] = [];
      while (i < lines.length && lines[i].match(/^[-*]\s+/) && !lines[i].match(/^- \[( |x|X)\]/)) {
        items.push(<li key={`li-${i}`}>{renderInline(lines[i].replace(/^[-*]\s+/, ''))}</li>);
        i++;
      }
      elements.push(<ul key={`ul-${lineIdx}`}>{items}</ul>);
      continue;
    }
    if (line.match(/^\d+\.\s+/)) {
      const items: React.ReactNode[] = [];
      while (i < lines.length && lines[i].match(/^\d+\.\s+/)) {
        items.push(<li key={`oli-${i}`}>{renderInline(lines[i].replace(/^\d+\.\s+/, ''))}</li>);
        i++;
      }
      elements.push(<ol key={`ol-${lineIdx}`}>{items}</ol>);
      continue;
    }
    if (line.trim() === '') {
      elements.push(<div key={`sp-${lineIdx}`} style={{ height: 8 }} />);
      i++;
      continue;
    }
    elements.push(<p key={`p-${lineIdx}`}>{renderInline(line)}</p>);
    i++;
  }

  return <div className="md-preview">{elements}</div>;
}

export function NoteEditor({
  note,
  folders,
  onUpdate,
  onTogglePin,
  onDelete,
  onCreateNote,
  onBackMobile,
}: NoteEditorProps) {
  const [mode, setMode] = useState<EditorMode>('split');
  const [tagDraft, setTagDraft] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  if (!note) {
    return (
      <main className="content-pane">
        <div className="empty-state">
          <div className="empty-state-icon">✍️</div>
          <div style={{ fontSize: 16, fontWeight: 600, color: 'var(--text-primary)' }}>
            Select a note or create a new one
          </div>
          <div style={{ fontSize: 13 }}>
            Your edits are saved locally to IndexedDB and encrypted before sync.
          </div>
          <button className="primary-btn" onClick={onCreateNote} style={{ marginTop: 6 }}>
            + New Note
          </button>
        </div>
      </main>
    );
  }

  const wordCount = note.body_md.trim()
    ? note.body_md.trim().split(/\s+/).length
    : 0;

  const insertSnippet = (before: string, after = '', fallback = '') => {
    const ta = textareaRef.current;
    if (!ta) {
      onUpdate({ body_md: note.body_md + before + fallback + after });
      return;
    }
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const selected = note.body_md.slice(start, end) || fallback;
    const next =
      note.body_md.slice(0, start) + before + selected + after + note.body_md.slice(end);
    onUpdate({ body_md: next });
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(start + before.length, start + before.length + selected.length);
    });
  };

  const toggleCheckboxAtLine = (lineIdx: number) => {
    const lines = note.body_md.split('\n');
    const target = lines[lineIdx];
    if (!target) return;
    if (target.match(/^(\s*)- \[ \]/)) {
      lines[lineIdx] = target.replace(/^(\s*)- \[ \]/, '$1- [x]');
    } else if (target.match(/^(\s*)- \[(x|X)\]/)) {
      lines[lineIdx] = target.replace(/^(\s*)- \[(x|X)\]/, '$1- [ ]');
    }
    onUpdate({ body_md: lines.join('\n') });
  };

  const addTag = () => {
    const clean = tagDraft.trim().replace(/^#/, '').toLowerCase();
    if (clean && !note.tags.includes(clean)) {
      onUpdate({ tags: [...note.tags, clean] });
    }
    setTagDraft('');
  };

  const removeTag = (tag: string) => {
    onUpdate({ tags: note.tags.filter((t) => t !== tag) });
  };

  return (
    <main className="content-pane">
      <div className="editor-topbar">
        <div className="editor-topbar-left">
          <button
            className="icon-btn mobile-menu-btn"
            onClick={onBackMobile}
            title="Back to notes"
          >
            ←
          </button>
          <select
            className="folder-select"
            value={note.folder_id ?? ''}
            onChange={(e) => onUpdate({ folder_id: e.target.value || null })}
            aria-label="Note folder"
          >
            <option value="">No Folder</option>
            {folders
              .filter((f) => !f.deleted)
              .sort((a, b) => a.sort_order - b.sort_order)
              .map((f) => (
                <option key={f.id} value={f.id}>
                  {f.icon} {f.name}
                </option>
              ))}
          </select>
        </div>

        <div className="editor-topbar-right">
          <div className="segmented" role="group" aria-label="Editor mode">
            <button className={mode === 'edit' ? 'active' : ''} onClick={() => setMode('edit')}>
              Write
            </button>
            <button className={mode === 'split' ? 'active' : ''} onClick={() => setMode('split')}>
              Split
            </button>
            <button
              className={mode === 'preview' ? 'active' : ''}
              onClick={() => setMode('preview')}
            >
              Preview
            </button>
          </div>
          <button
            className={`icon-btn ${note.pinned ? 'active' : ''}`}
            onClick={onTogglePin}
            title={note.pinned ? 'Unpin note' : 'Pin note'}
          >
            📌
          </button>
          <button
            className="icon-btn"
            onClick={onDelete}
            title="Delete note"
            style={{ color: 'var(--danger)' }}
          >
            🗑
          </button>
        </div>
      </div>

      {mode !== 'preview' && (
        <div className="md-toolbar">
          <button className="tb-btn" onClick={() => insertSnippet('# ', '', 'Heading')}>
            H1
          </button>
          <button className="tb-btn" onClick={() => insertSnippet('## ', '', 'Subheading')}>
            H2
          </button>
          <span className="tb-sep" />
          <button className="tb-btn" onClick={() => insertSnippet('**', '**', 'bold')}>
            <strong>B</strong>
          </button>
          <button className="tb-btn" onClick={() => insertSnippet('*', '*', 'italic')}>
            <em>I</em>
          </button>
          <button className="tb-btn" onClick={() => insertSnippet('`', '`', 'code')}>
            {'</>'}
          </button>
          <span className="tb-sep" />
          <button
            className="tb-btn"
            onClick={() => insertSnippet('\n- [ ] ', '', 'Task item')}
          >
            ☑ Checklist
          </button>
          <button className="tb-btn" onClick={() => insertSnippet('\n> ', '', 'Quote')}>
            “ Quote
          </button>
          <button
            className="tb-btn"
            onClick={() => insertSnippet('[', '](https://example.com)', 'link text')}
          >
            🔗 Link
          </button>
        </div>
      )}

      <div className="editor-body-wrap">
        <div className="editor-title-area">
          <input
            className="editor-title-input"
            placeholder="Note title…"
            value={note.title}
            onChange={(e) => onUpdate({ title: e.target.value })}
          />
        </div>

        <div className="editor-tags-row">
          {note.tags.map((tag) => (
            <span key={tag} className="editor-tag-pill">
              <span>#{tag}</span>
              <button onClick={() => removeTag(tag)} aria-label={`Remove tag ${tag}`}>
                ×
              </button>
            </span>
          ))}
          <input
            className="editor-tag-input"
            placeholder="+ add tag…"
            value={tagDraft}
            onChange={(e) => setTagDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ',') {
                e.preventDefault();
                addTag();
              }
            }}
            onBlur={addTag}
          />
        </div>

        <div className={`editor-split ${mode === 'split' ? 'is-split' : ''}`}>
          {mode !== 'preview' && (
            <textarea
              ref={textareaRef}
              className="editor-textarea"
              placeholder="Start writing in Markdown… Use - [ ] for interactive checklists."
              value={note.body_md}
              onChange={(e) => onUpdate({ body_md: e.target.value })}
            />
          )}
          {mode !== 'edit' && (
            <MarkdownPreview
              markdown={note.body_md}
              onToggleCheckbox={toggleCheckboxAtLine}
            />
          )}
        </div>
      </div>

      <div className="editor-footer-bar">
        <span>Updated {formatRelativeTime(note.updated_at)}</span>
        <span>
          {wordCount} {wordCount === 1 ? 'word' : 'words'} · {note.body_md.length} chars
        </span>
      </div>
    </main>
  );
}
