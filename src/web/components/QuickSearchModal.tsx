import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { FileText, Folder, Search } from 'lucide-react';
import type { FolderNode } from '../../shared/types.js';
import { formatBytes, ROLE_LABELS } from '../lib/format.js';
import { t, type Lang } from '../lib/i18n.js';

interface SearchEntry {
  kind: 'folder' | 'file';
  folder: FolderNode;
  title: string;
  subtitle: string;
  badge: string;
}

interface QuickSearchModalProps {
  open: boolean;
  allFolders: FolderNode[];
  onClose: () => void;
  onJumpToFolder: (node: FolderNode) => void;
  lang: Lang;
}

export function QuickSearchModal({
  open,
  allFolders,
  onClose,
  onJumpToFolder,
  lang,
}: QuickSearchModalProps) {
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIdx(0);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  const results = useMemo<SearchEntry[]>(() => {
    if (!open) return [];
    const q = query.trim().toLowerCase();
    const out: SearchEntry[] = [];

    for (const folder of allFolders) {
      const hay = [
        folder.name,
        folder.relPath,
        folder.inferred.role,
        ROLE_LABELS[folder.inferred.role][lang],
        folder.annotation?.summary ?? '',
        folder.inferred.readmeSummary ?? '',
        ...(folder.annotation?.tags ?? []),
      ]
        .join(' ')
        .toLowerCase();

      if (!q || hay.includes(q)) {
        out.push({
          kind: 'folder',
          folder,
          title: `${folder.name}/`,
          subtitle: folder.annotation?.summary || folder.relPath || '.',
          badge: ROLE_LABELS[folder.inferred.role][lang],
        });
      }

      if (q) {
        for (const file of folder.files) {
          if (file.name.toLowerCase().includes(q) || file.ext.toLowerCase().includes(q)) {
            out.push({
              kind: 'file',
              folder,
              title: file.name,
              subtitle: folder.relPath || '.',
              badge: formatBytes(file.bytes),
            });
          }
          if (out.length >= 40) break;
        }
      }
      if (out.length >= 40) break;
    }

    return out;
  }, [open, query, allFolders, lang]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  if (!open) return null;

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((idx) => Math.min(results.length - 1, idx + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((idx) => Math.max(0, idx - 1));
    } else if (e.key === 'Enter' && results[activeIdx]) {
      e.preventDefault();
      onJumpToFolder(results[activeIdx].folder);
      onClose();
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <Search size={16} color="var(--text-muted)" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={t(lang, 'searchInputPlaceholder')}
            aria-label={t(lang, 'searchTitle')}
          />
        </div>
        <div className="modal-results">
          {results.length === 0 ? (
            <div style={{ padding: 20, textAlign: 'center', fontSize: 13, color: 'var(--text-muted)' }}>
              {t(lang, 'noResults')}
            </div>
          ) : (
            results.map((item, idx) => (
              <button
                key={`${item.kind}-${item.folder.id}-${item.title}-${idx}`}
                type="button"
                className={`search-row ${idx === activeIdx ? 'active' : ''}`}
                onClick={() => {
                  onJumpToFolder(item.folder);
                  onClose();
                }}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                  {item.kind === 'folder' ? <Folder size={15} /> : <FileText size={15} />}
                  <span style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>{item.title}</div>
                    <div
                      style={{
                        fontSize: 11,
                        color: 'var(--text-muted)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {item.subtitle}
                    </div>
                  </span>
                </span>
                <span className="badge">{item.badge}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
