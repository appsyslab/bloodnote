import { useEffect, useState } from 'react';
import { SearchHit } from '../types/contract';

interface SearchModalProps {
  open: boolean;
  onClose: () => void;
  onSearch: (query: string) => Promise<SearchHit[]>;
  onSelectHit: (hit: SearchHit) => void;
}

export function SearchModal({ open, onClose, onSearch, onSelectHit }: SearchModalProps) {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setHits([]);
      setActiveIndex(0);
      return;
    }
    let cancelled = false;
    const t = window.setTimeout(async () => {
      if (!query.trim()) {
        setHits([]);
        return;
      }
      const res = await onSearch(query);
      if (!cancelled) {
        setHits(res);
        setActiveIndex(0);
      }
    }, 60);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [open, query, onSearch]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ maxWidth: 540, alignSelf: 'start', marginTop: '12vh' }}
        onClick={(e) => e.stopPropagation()}
      >
        <input
          autoFocus
          className="search-modal-input"
          placeholder="Search notes, tags, and tasks…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose();
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActiveIndex((i) => Math.min(hits.length - 1, i + 1));
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActiveIndex((i) => Math.max(0, i - 1));
            }
            if (e.key === 'Enter' && hits[activeIndex]) {
              onSelectHit(hits[activeIndex]);
              onClose();
            }
          }}
        />
        <div className="search-results">
          {!query.trim() && (
            <div style={{ padding: '18px 14px', fontSize: 13, color: 'var(--text-tertiary)' }}>
              Type to run full-text search inside the Core Worker…
            </div>
          )}
          {query.trim() && hits.length === 0 && (
            <div style={{ padding: '18px 14px', fontSize: 13, color: 'var(--text-tertiary)' }}>
              No matches for “{query}”
            </div>
          )}
          {hits.map((hit, idx) => (
            <button
              key={`${hit.kind}-${hit.id}`}
              className={`search-hit ${idx === activeIndex ? 'active' : ''}`}
              onClick={() => {
                onSelectHit(hit);
                onClose();
              }}
            >
              <div className="search-hit-title">
                <span>{hit.kind === 'note' ? '📝' : '✅'}</span>
                <span>{hit.title}</span>
              </div>
              {hit.snippet && <div className="search-hit-snippet">{hit.snippet}</div>}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
