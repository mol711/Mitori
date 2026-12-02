import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  FolderInput,
  FolderOpen,
  Pin,
  X,
} from 'lucide-react';
import type {
  FileCategory,
  FileCodeAnalysis,
  FolderAnnotation,
  FolderNode,
  FolderStatus,
  RelationEdge,
} from '../../shared/types.js';
import {
  CAPABILITY_COLORS,
  CAPABILITY_LABELS,
  CATEGORY_COLORS,
  CATEGORY_LABELS,
  describeSymbolRole,
  formatBytes,
  formatRelativeDate,
  ROLE_LABELS,
  STATUS_LABELS,
  SYMBOL_KIND_LABELS,
  SYMBOL_ROLE_COLORS,
  SYMBOL_ROLE_LABELS,
} from '../lib/format.js';
import { t, type Lang } from '../lib/i18n.js';

interface RelatedNodeInfo {
  node: FolderNode;
  count: number;
  kind: RelationEdge['kind'];
  isCircular?: boolean;
}

interface InspectorPanelProps {
  node: FolderNode | null;
  relatedNodes: RelatedNodeInfo[];
  fileCodeMap: Record<string, FileCodeAnalysis>;
  selectedFileKey?: string | null;
  selectedSymbolName?: string | null;
  onSelectSymbolName?: (name: string | null) => void;
  onSelectFolder: (node: FolderNode) => void;
  onDrillDown: (node: FolderNode) => void;
  onSaveAnnotation: (folderId: string, annotation: FolderAnnotation) => Promise<void>;
  onOpenExternal: (folderId: string, target: 'explorer' | 'vscode') => Promise<void>;
  lang: Lang;
}

export function InspectorPanel({
  node,
  relatedNodes,
  fileCodeMap,
  selectedFileKey,
  selectedSymbolName,
  onSelectSymbolName,
  onSelectFolder,
  onDrillDown,
  onSaveAnnotation,
  onOpenExternal,
  lang,
}: InspectorPanelProps) {
  const [summary, setSummary] = useState('');
  const [status, setStatus] = useState<FolderStatus | ''>('');
  const [tags, setTags] = useState<string[]>([]);
  const [pinned, setPinned] = useState(false);
  const [tagDraft, setTagDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [copied, setCopied] = useState(false);
  const [showFiles, setShowFiles] = useState(true);
  const [expandedFile, setExpandedFile] = useState<string | null>(null);
  const symbolCardRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  useEffect(() => {
    setSummary(node?.annotation?.summary ?? '');
    setStatus(node?.annotation?.status ?? '');
    setTags(node?.annotation?.tags ?? []);
    setPinned(Boolean(node?.annotation?.pinned));
    setTagDraft('');
    setSavedNotice(false);
    setExpandedFile(null);
  }, [node?.id, node?.annotation]);

  useEffect(() => {
    if (!node || !selectedFileKey) return;
    const prefix = `${node.rootId}::`;
    if (!selectedFileKey.startsWith(prefix)) return;
    const relPath = selectedFileKey.slice(prefix.length);
    if (node.files.some((f) => f.relPath === relPath)) {
      setShowFiles(true);
      setExpandedFile(relPath);
    }
  }, [node, selectedFileKey]);

  useEffect(() => {
    if (!selectedSymbolName || !expandedFile) return;
    const card = symbolCardRefs.current.get(selectedSymbolName);
    if (card) {
      card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [selectedSymbolName, expandedFile]);

  if (!node) {
    return <aside className="inspector" />;
  }

  const handleSave = async (nextPinned = pinned) => {
    setSaving(true);
    try {
      await onSaveAnnotation(node.id, {
        summary: summary.trim() || undefined,
        status: status || undefined,
        tags,
        pinned: nextPinned || undefined,
      });
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 1800);
    } finally {
      setSaving(false);
    }
  };

  const handleTagKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const val = tagDraft.trim();
      if (val && !tags.includes(val)) {
        setTags([...tags, val]);
      }
      setTagDraft('');
    }
  };

  const handleCopyPath = async () => {
    const text = node.relPath || '.';
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard unavailable
    }
  };

  const totalFiles = node.metrics.fileCount || 1;
  const cs = node.codeSummary;

  return (
    <aside className="inspector">
      <div className="inspector-head">
        <h2>{node.name}/</h2>
        <div className="inspector-path">{node.relPath || '.'}</div>
      </div>

      <div className="inspector-actions">
        <button
          type="button"
          className="btn"
          onClick={() => void onOpenExternal(node.id, 'explorer')}
        >
          <FolderOpen size={13} />
          {t(lang, 'openExplorer')}
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => void onOpenExternal(node.id, 'vscode')}
        >
          <Code2 size={13} />
          {t(lang, 'openVscode')}
        </button>
        {node.children.length > 0 && (
          <button type="button" className="btn" onClick={() => onDrillDown(node)}>
            <FolderInput size={13} />
            {t(lang, 'zoomIn')}
          </button>
        )}
        <button type="button" className="btn" onClick={() => void handleCopyPath()}>
          {copied ? <Check size={13} /> : <Copy size={13} />}
          {copied ? t(lang, 'copied') : t(lang, 'copyPath')}
        </button>
      </div>

      <div className="section-block">
        <div className="section-label">{t(lang, 'metrics')}</div>
        <div className="metrics-grid">
          <div className="metric-box">
            <div className="k">{t(lang, 'role')}</div>
            <div className="v">{ROLE_LABELS[node.inferred.role][lang]}</div>
          </div>
          <div className="metric-box">
            <div className="k">{t(lang, 'totalSize')}</div>
            <div className="v">{formatBytes(node.metrics.totalBytes)}</div>
          </div>
          <div className="metric-box">
            <div className="k">{t(lang, 'files')}</div>
            <div className="v">
              {node.metrics.fileCount}{' '}
              <span style={{ fontSize: 11, fontWeight: 400, color: 'var(--text-muted)' }}>
                ({t(lang, 'directFilesCount')}: {node.metrics.directFileCount})
              </span>
            </div>
          </div>
          <div className="metric-box">
            <div className="k">
              {node.metrics.gitLastCommitAt ? t(lang, 'gitCommit') : t(lang, 'lastUpdated')}
            </div>
            <div className="v">
              {formatRelativeDate(
                node.metrics.gitLastCommitAt || node.metrics.lastModifiedAt,
                lang,
              )}
            </div>
          </div>
        </div>

        {node.inferred.markers.length > 0 && (
          <div className="badges">
            {node.inferred.markers.map((m) => (
              <span key={m} className="badge">
                {m}
              </span>
            ))}
            {node.ignoredChildCount > 0 && (
              <span className="badge">
                {node.ignoredChildCount} {t(lang, 'ignoredCount')}
              </span>
            )}
          </div>
        )}

        <div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 4 }}>
            {t(lang, 'categoryDist')}
          </div>
          <div className="cat-bar" style={{ height: 7 }}>
            {(['code', 'doc', 'media', 'config', 'other'] as FileCategory[]).map((c) => {
              const count = node.metrics.categoryBreakdown[c];
              if (!count) return null;
              return (
                <div
                  key={c}
                  title={`${CATEGORY_LABELS[c][lang]}: ${count}`}
                  style={{
                    width: `${(count / totalFiles) * 100}%`,
                    background: CATEGORY_COLORS[c],
                  }}
                />
              );
            })}
          </div>
        </div>
      </div>

      {cs && (
        <div className="section-block">
          <div className="section-label">{t(lang, 'codeAnalysisTitle')}</div>
          <div className="metrics-grid">
            <div className="metric-box">
              <div className="k">{t(lang, 'languagesLabel')}</div>
              <div className="v" style={{ fontSize: 12 }}>
                {cs.languages.join(', ')}
              </div>
            </div>
            <div className="metric-box">
              <div className="k">{t(lang, 'couplingLabel')}</div>
              <div className="v" style={{ fontSize: 13 }}>
                {cs.fanIn} / {cs.fanOut}
              </div>
            </div>
          </div>

          <div className="badges">
            {cs.capabilities.map((c) => (
              <span
                key={c}
                className="badge"
                style={{
                  borderColor: `${CAPABILITY_COLORS[c]}55`,
                  color: CAPABILITY_COLORS[c],
                }}
              >
                {CAPABILITY_LABELS[c][lang]}
              </span>
            ))}
          </div>

          {cs.exportedSymbols.length > 0 && (
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              <strong>{t(lang, 'exportedSymbolsLabel')}:</strong>{' '}
              {cs.exportedSymbols.slice(0, 10).join(', ')}
            </div>
          )}

          {cs.orphanFiles.length > 0 && (
            <div style={{ fontSize: 11, color: 'var(--warn)' }}>
              <strong>{t(lang, 'orphanFilesLabel')}:</strong> {cs.orphanFiles.join(', ')}
            </div>
          )}
        </div>
      )}

      {node.inferred.readmeSummary && (
        <div className="section-block">
          <div className="section-label">{t(lang, 'readmeSummary')}</div>
          <div style={{ fontSize: 12, lineHeight: 1.5 }}>{node.inferred.readmeSummary}</div>
        </div>
      )}

      {relatedNodes.length > 0 && (
        <div className="section-block">
          <div className="section-label">{t(lang, 'relatedFolders')}</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {relatedNodes.map((rel, idx) => (
              <button
                key={`${rel.node.id}-${rel.kind}-${idx}`}
                type="button"
                className="btn"
                onClick={() => onSelectFolder(rel.node)}
              >
                <span>{rel.node.name}/</span>
                <span className="badge">
                  {rel.kind === 'code-import' ? 'import' : rel.kind === 'api-bridge' ? 'api' : 'md'}{' '}
                  {rel.count}
                </span>
                {rel.isCircular && <span className="badge badge-danger">loop</span>}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="section-block">
        <div className="section-label">{t(lang, 'diagnostics')}</div>
        {node.healthWarnings.length === 0 ? (
          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{t(lang, 'noWarnings')}</div>
        ) : (
          node.healthWarnings.map((w, i) => (
            <div key={`${w.code}-${i}`} className={`warning-card ${w.severity}`}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                <AlertTriangle size={13} />
                <span>{w.message}</span>
              </div>
              {w.detail && (
                <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 3 }}>
                  {w.detail}
                </div>
              )}
            </div>
          ))
        )}
      </div>

      <div className="section-block">
        <div className="section-label">{t(lang, 'annotationTitle')}</div>
        <div className="field-group">
          <label htmlFor="mitori-summary">{t(lang, 'summaryLabel')}</label>
          <textarea
            id="mitori-summary"
            className="textarea"
            rows={2}
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder={t(lang, 'summaryPlaceholder')}
          />
        </div>

        <div className="field-group">
          <label htmlFor="mitori-status">{t(lang, 'statusLabel')}</label>
          <select
            id="mitori-status"
            className="select"
            value={status}
            onChange={(e) => setStatus(e.target.value as FolderStatus | '')}
          >
            <option value="">{t(lang, 'statusNone')}</option>
            {(['active', 'wip', 'experimental', 'archive', 'generated'] as FolderStatus[]).map(
              (s) => (
                <option key={s} value={s}>
                  {STATUS_LABELS[s][lang]}
                </option>
              ),
            )}
          </select>
        </div>

        <div className="field-group">
          <label htmlFor="mitori-tags">{t(lang, 'tagsLabel')}</label>
          {tags.length > 0 && (
            <div className="tags-wrap">
              {tags.map((tag) => (
                <span key={tag} className="tag-chip">
                  #{tag}
                  <button
                    type="button"
                    aria-label={`Remove ${tag}`}
                    onClick={() => setTags(tags.filter((x) => x !== tag))}
                  >
                    <X size={11} />
                  </button>
                </span>
              ))}
            </div>
          )}
          <input
            id="mitori-tags"
            className="input"
            value={tagDraft}
            onChange={(e) => setTagDraft(e.target.value)}
            onKeyDown={handleTagKeyDown}
            placeholder={t(lang, 'tagPlaceholder')}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <button
            type="button"
            className={`btn ${pinned ? 'btn-primary' : ''}`}
            onClick={() => {
              const next = !pinned;
              setPinned(next);
              void handleSave(next);
            }}
          >
            <Pin size={13} />
            {t(lang, 'pinnedLabel')}
          </button>

          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void handleSave()}
            disabled={saving}
          >
            {saving ? t(lang, 'saving') : savedNotice ? t(lang, 'saved') : t(lang, 'saveNote')}
          </button>
        </div>
      </div>

      <div className="section-block">
        <button
          type="button"
          className="btn"
          style={{ justifyContent: 'space-between', width: '100%' }}
          onClick={() => setShowFiles((s) => !s)}
        >
          <span>
            {t(lang, 'directFiles')} ({node.files.length})
          </span>
          <span>{showFiles ? '−' : '+'}</span>
        </button>

        {showFiles &&
          (node.files.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              {t(lang, 'noDirectFiles')}
            </div>
          ) : (
            <div className="file-list">
              {node.files.map((f) => {
                const fKey = `${node.rootId}::${f.relPath}`;
                const codeInfo = fileCodeMap[fKey];
                const isExp = expandedFile === f.relPath;
                return (
                  <div key={f.relPath} className="file-item-wrap">
                    <div
                      className="file-row"
                      style={{ cursor: codeInfo ? 'pointer' : 'default' }}
                      onClick={() => {
                        if (codeInfo) {
                          setExpandedFile(isExp ? null : f.relPath);
                        }
                      }}
                    >
                      <span className="file-name" title={f.name} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        {codeInfo && (isExp ? <ChevronDown size={12} /> : <ChevronRight size={12} />)}
                        <span>{f.name}</span>
                        {codeInfo?.isOrphan && <span className="badge">orphan</span>}
                      </span>
                      <span style={{ color: 'var(--text-muted)', flexShrink: 0 }}>
                        {formatBytes(f.bytes)}
                      </span>
                    </div>
                    {codeInfo && isExp && (
                      <div className="file-code-detail">
                        <div className="badges" style={{ marginBottom: 6 }}>
                          <span className="badge">{codeInfo.language}</span>
                          <span className="badge">
                            in:{codeInfo.fanIn} out:{codeInfo.fanOut}
                          </span>
                          {codeInfo.capabilities.map((c) => (
                            <span
                              key={c}
                              className="badge"
                              style={{ color: CAPABILITY_COLORS[c] }}
                            >
                              {CAPABILITY_LABELS[c][lang]}
                            </span>
                          ))}
                        </div>
                        {codeInfo.symbols.length === 0 ? (
                          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                            {t(lang, 'noSymbols')}
                          </div>
                        ) : (
                          <div className="fn-detail-list">
                            {codeInfo.symbols.slice(0, 40).map((s, sIdx) => {
                              const qualifier = s.parentName ? `${s.parentName}.${s.name}` : s.name;
                              const role = s.role ?? 'helper';
                              const roleColor = SYMBOL_ROLE_COLORS[role];
                              const isActiveSym =
                                selectedSymbolName === qualifier || selectedSymbolName === s.name;
                              const nonPureCaps = s.capabilities.filter((c) => c !== 'pure');
                              return (
                                <div
                                  key={`${qualifier}:${s.line}:${sIdx}`}
                                  ref={(el) => {
                                    if (el) {
                                      symbolCardRefs.current.set(qualifier, el);
                                    } else {
                                      symbolCardRefs.current.delete(qualifier);
                                    }
                                  }}
                                  className={`fn-detail-card ${isActiveSym ? 'active' : ''}`}
                                  style={{ borderLeftColor: roleColor }}
                                  onClick={() => onSelectSymbolName?.(qualifier)}
                                >
                                  <div className="fn-detail-head">
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, flexWrap: 'wrap' }}>
                                      <span className="badge">{SYMBOL_KIND_LABELS[s.kind][lang]}</span>
                                      {s.isAsync && <span className="badge">async</span>}
                                      {s.exported && <span className="badge">export</span>}
                                      <strong style={{ fontSize: 11.5 }}>{qualifier}</strong>
                                      {s.signature && (
                                        <code className="vtree-sig">{s.signature}</code>
                                      )}
                                    </div>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                                      <span
                                        className="vtree-role-badge"
                                        style={{
                                          color: roleColor,
                                          borderColor: `${roleColor}55`,
                                          background: `${roleColor}16`,
                                        }}
                                      >
                                        {SYMBOL_ROLE_LABELS[role][lang]}
                                      </span>
                                      <span className="vtree-line">
                                        L{s.line}
                                        {s.endLine && s.endLine > s.line ? `–${s.endLine}` : ''}
                                      </span>
                                    </div>
                                  </div>

                                  {s.doc && (
                                    <div className="fn-detail-desc" style={{ color: 'var(--text)' }}>
                                      {s.doc}
                                    </div>
                                  )}
                                  <div className="fn-detail-desc">
                                    {describeSymbolRole(s, lang)}
                                  </div>

                                  {(nonPureCaps.length > 0 ||
                                    s.calls.length > 0 ||
                                    (s.calledBy && s.calledBy.length > 0)) && (
                                    <div className="fn-detail-meta">
                                      {nonPureCaps.map((c) => (
                                        <span
                                          key={c}
                                          className="badge"
                                          style={{ color: CAPABILITY_COLORS[c], borderColor: `${CAPABILITY_COLORS[c]}44` }}
                                        >
                                          {CAPABILITY_LABELS[c][lang]}
                                        </span>
                                      ))}
                                      {s.calls.length > 0 && (
                                        <span>
                                          <strong>{t(lang, 'callsLabel')}:</strong>{' '}
                                          {s.calls.slice(0, 8).join(', ')}
                                        </span>
                                      )}
                                      {s.calledBy && s.calledBy.length > 0 && (
                                        <span>
                                          <strong>{t(lang, 'calledByLabel')}:</strong>{' '}
                                          {s.calledBy.slice(0, 6).join(', ')}
                                        </span>
                                      )}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                        {codeInfo.imports.filter((imp) => imp.targetFileRelPath).length > 0 && (
                          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 6 }}>
                            <strong>{t(lang, 'importsLabel')}:</strong>{' '}
                            {codeInfo.imports
                              .filter((imp) => imp.targetFileRelPath)
                              .slice(0, 8)
                              .map((imp) => imp.targetFileRelPath)
                              .join(', ')}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
      </div>
    </aside>
  );
}
