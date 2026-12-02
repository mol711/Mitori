import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type WheelEvent,
} from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Code2,
  Crosshair,
  FileText,
  Folder,
  FolderOpen,
  GitCompare,
  ListTree,
  Maximize2,
  Minus,
  Network,
  Pin,
  Plus,
  RefreshCw,
  X,
} from 'lucide-react';
import type {
  FileCodeAnalysis,
  FolderNode,
  LensMode,
  RelationEdge,
  RootProject,
  SymbolKind,
} from '../../shared/types.js';
import {
  CAPABILITY_COLORS,
  CAPABILITY_LABELS,
  CATEGORY_COLORS,
  describeSymbolRole,
  formatBytes,
  formatRelativeDate,
  getLensStyle,
  ROLE_LABELS,
  SYMBOL_ROLE_COLORS,
  SYMBOL_ROLE_LABELS,
} from '../lib/format.js';
import { t, type Lang } from '../lib/i18n.js';
import {
  collectFolderIdsUpToDepth,
  computeTreeLayout,
  findFolderById,
  flattenVerticalTree,
  getAncestorFolderIds,
  getInitialExpandedIds,
  scopeRootsToAnchor,
  type PositionedTreeNode,
} from '../lib/treeLayout.js';

const SYMBOL_GLYPHS: Record<SymbolKind, string> = {
  function: 'ƒ',
  method: 'M',
  component: 'U',
  handler: '⚡',
  class: 'C',
  type: 'T',
  const: 'K',
};

interface TreeDiagramViewProps {
  roots: RootProject[];
  edges: RelationEdge[];
  fileCodeMap?: Record<string, FileCodeAnalysis>;
  anchorId?: string | null;
  onChangeAnchorId?: (id: string | null) => void;
  expandedIds: Set<string>;
  selectedId: string;
  selectedFileKey?: string | null;
  selectedSymbolName?: string | null;
  linkedIds: Set<string>;
  lensMode: LensMode;
  filteredIds: Set<string> | null;
  scrollTargetId: string | null;
  onClearScrollTarget: () => void;
  onSelectFolder: (node: FolderNode) => void;
  onSelectFile?: (node: FolderNode, fileKey: string) => void;
  onSelectSymbol?: (node: FolderNode, fileKey: string, symbolName: string) => void;
  onToggleExpand: (folderId: string) => void;
  onSetExpandedIds: (next: Set<string>) => void;
  lang: Lang;
}

export function TreeDiagramView({
  roots,
  edges,
  fileCodeMap,
  anchorId,
  onChangeAnchorId,
  expandedIds,
  selectedId,
  selectedFileKey,
  selectedSymbolName,
  linkedIds,
  lensMode,
  filteredIds,
  scrollTargetId,
  onClearScrollTarget,
  onSelectFolder,
  onSelectFile,
  onSelectSymbol,
  onToggleExpand,
  onSetExpandedIds,
  lang,
}: TreeDiagramViewProps) {
  const [internalAnchorId, setInternalAnchorId] = useState<string | null>(null);
  const activeAnchorId = anchorId !== undefined ? anchorId : internalAnchorId;
  const setActiveAnchorId = onChangeAnchorId ?? setInternalAnchorId;

  const [maxDepth, setMaxDepth] = useState<number | null>(null);
  const [layoutMode, setLayoutMode] = useState<'vertical' | 'horizontal'>('vertical');
  const [showFiles, setShowFiles] = useState(false);
  const [showFunctions, setShowFunctions] = useState(false);
  const [expandedFileKeys, setExpandedFileKeys] = useState<Set<string>>(() => new Set());
  const [collapsedFileKeys, setCollapsedFileKeys] = useState<Set<string>>(() => new Set());
  const [showRelations, setShowRelations] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [isPanning, setIsPanning] = useState(false);
  const viewportRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const panState = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  }>({ active: false, startX: 0, startY: 0, scrollLeft: 0, scrollTop: 0 });

  const { scopedRoots, anchorPath, anchorNode } = useMemo(
    () => scopeRootsToAnchor(roots, activeAnchorId),
    [roots, activeAnchorId],
  );

  const selectedFolder = useMemo(
    () => (selectedId ? findFolderById(roots, selectedId)?.node ?? null : null),
    [roots, selectedId],
  );

  const applyAnchor = (targetId: string | null, nextMaxDepth = maxDepth) => {
    setActiveAnchorId(targetId);
    const { scopedRoots: nextScoped, anchorNode: nextAnchor } = scopeRootsToAnchor(roots, targetId);
    if (targetId === null && nextMaxDepth === null) {
      onSetExpandedIds(getInitialExpandedIds(nextScoped));
    } else {
      onSetExpandedIds(collectFolderIdsUpToDepth(nextScoped, nextMaxDepth ?? 2));
    }
    if (nextAnchor && (!selectedId || !findFolderById(nextScoped, selectedId))) {
      onSelectFolder(nextAnchor);
    }
  };

  const handleExpandFolder = (
    folderId: string,
    rowDepth: number,
    depthCappedCount?: number,
  ) => {
    if (depthCappedCount && maxDepth !== null && rowDepth >= maxDepth) {
      setMaxDepth(rowDepth + 1);
      const next = new Set(expandedIds);
      next.add(folderId);
      onSetExpandedIds(next);
      return;
    }
    onToggleExpand(folderId);
  };

  const verticalRows = useMemo(
    () =>
      layoutMode === 'vertical'
        ? flattenVerticalTree({
            roots: scopedRoots,
            expandedIds,
            showFiles,
            filteredIds,
            maxDepth,
            fileCodeMap,
            expandedFileKeys,
            collapsedFileKeys,
            expandAllFiles: showFunctions,
          })
        : [],
    [
      layoutMode,
      scopedRoots,
      expandedIds,
      showFiles,
      filteredIds,
      maxDepth,
      fileCodeMap,
      expandedFileKeys,
      collapsedFileKeys,
      showFunctions,
    ],
  );

  const handleToggleFileExpand = (fileKey: string) => {
    if (showFunctions) {
      setCollapsedFileKeys((prev) => {
        const next = new Set(prev);
        if (next.has(fileKey)) next.delete(fileKey);
        else next.add(fileKey);
        return next;
      });
    } else {
      setExpandedFileKeys((prev) => {
        const next = new Set(prev);
        if (next.has(fileKey)) next.delete(fileKey);
        else next.add(fileKey);
        return next;
      });
    }
  };

  const layout = useMemo(
    () =>
      layoutMode === 'horizontal'
        ? computeTreeLayout({
            roots: scopedRoots,
            expandedIds,
            showFiles,
            filteredIds,
            maxDepth,
          })
        : { nodes: [], connectors: [], width: 0, height: 0 },
    [layoutMode, scopedRoots, expandedIds, showFiles, filteredIds, maxDepth],
  );

  const nodeById = useMemo(
    () => new Map<string, PositionedTreeNode>(layout.nodes.map((n) => [n.id, n])),
    [layout.nodes],
  );

  const relationByFolderId = useMemo(() => {
    const map = new Map<
      string,
      {
        outCount: number;
        inCount: number;
        hasApi: boolean;
        hasMd: boolean;
        hasCircular: boolean;
      }
    >();
    if (!showRelations || !selectedId) return map;

    const getOrInit = (id: string) => {
      let entry = map.get(id);
      if (!entry) {
        entry = { outCount: 0, inCount: 0, hasApi: false, hasMd: false, hasCircular: false };
        map.set(id, entry);
      }
      return entry;
    };

    for (const edge of edges) {
      if (edge.fromId === selectedId && edge.toId !== selectedId) {
        const entry = getOrInit(edge.toId);
        entry.outCount += edge.count;
        if (edge.kind === 'api-bridge') entry.hasApi = true;
        if (edge.kind === 'markdown-link') entry.hasMd = true;
        if (edge.isCircular) entry.hasCircular = true;
      } else if (edge.toId === selectedId && edge.fromId !== selectedId) {
        const entry = getOrInit(edge.fromId);
        entry.inCount += edge.count;
        if (edge.kind === 'api-bridge') entry.hasApi = true;
        if (edge.kind === 'markdown-link') entry.hasMd = true;
        if (edge.isCircular) entry.hasCircular = true;
      }
    }
    return map;
  }, [showRelations, selectedId, edges]);

  // Highlight path from root to selectedId
  const selectedAncestorSet = useMemo(() => {
    const ancestors = getAncestorFolderIds(scopedRoots, selectedId);
    return new Set([...ancestors, selectedId]);
  }, [scopedRoots, selectedId]);

  const visibleRelationArcs = useMemo(() => {
    if (!showRelations || layoutMode !== 'horizontal') return [];
    const arcs: Array<{
      edge: RelationEdge;
      from: PositionedTreeNode;
      to: PositionedTreeNode;
      highlighted: boolean;
    }> = [];
    for (const edge of edges) {
      const from = nodeById.get(edge.fromId);
      const to = nodeById.get(edge.toId);
      if (!from || !to || from.kind !== 'folder' || to.kind !== 'folder') continue;
      const highlighted = edge.fromId === selectedId || edge.toId === selectedId;
      arcs.push({ edge, from, to, highlighted });
    }
    return arcs;
  }, [showRelations, layoutMode, edges, nodeById, selectedId]);

  useEffect(() => {
    if (!scrollTargetId) return;
    if (!findFolderById(scopedRoots, scrollTargetId)) {
      if (findFolderById(roots, scrollTargetId)) {
        setActiveAnchorId(null);
        setMaxDepth(null);
        return;
      }
      onClearScrollTarget();
      return;
    }
    if (layoutMode === 'vertical') {
      const targetRow = rowRefs.current.get(scrollTargetId);
      if (targetRow) {
        targetRow.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      onClearScrollTarget();
      return;
    }
    const target = nodeById.get(scrollTargetId);
    const vp = viewportRef.current;
    if (target && vp) {
      const targetCenterX = (target.x + target.w / 2) * zoom;
      const targetCenterY = (target.y + target.h / 2) * zoom;
      vp.scrollTo({
        left: Math.max(0, targetCenterX - vp.clientWidth / 2),
        top: Math.max(0, targetCenterY - vp.clientHeight / 2),
        behavior: 'smooth',
      });
    }
    onClearScrollTarget();
  }, [
    scrollTargetId,
    roots,
    scopedRoots,
    setActiveAnchorId,
    layoutMode,
    verticalRows,
    nodeById,
    zoom,
    onClearScrollTarget,
  ]);

  const handleFitView = () => {
    const vp = viewportRef.current;
    if (!vp || layout.width <= 0 || layout.height <= 0) return;
    const scaleX = (vp.clientWidth - 24) / layout.width;
    const scaleY = (vp.clientHeight - 24) / layout.height;
    const fitted = Math.max(0.35, Math.min(1.2, Number(Math.min(scaleX, scaleY).toFixed(2))));
    setZoom(fitted);
    vp.scrollTo({ left: 0, top: 0 });
  };

  const handleWheel = (e: WheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.1 : -0.1;
      setZoom((z) => Math.max(0.35, Math.min(1.6, Number((z + delta).toFixed(2)))));
    }
  };

  const handleMouseDown = (e: MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const targetEl = e.target as HTMLElement;
    if (targetEl.closest('.tree-node-card') || targetEl.closest('.tree-file-chip')) {
      return;
    }
    const vp = viewportRef.current;
    if (!vp) return;
    panState.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      scrollLeft: vp.scrollLeft,
      scrollTop: vp.scrollTop,
    };
    setIsPanning(true);
  };

  const handleMouseMove = (e: MouseEvent<HTMLDivElement>) => {
    if (!panState.current.active) return;
    const vp = viewportRef.current;
    if (!vp) return;
    const dx = e.clientX - panState.current.startX;
    const dy = e.clientY - panState.current.startY;
    vp.scrollLeft = panState.current.scrollLeft - dx;
    vp.scrollTop = panState.current.scrollTop - dy;
  };

  const stopPan = () => {
    if (panState.current.active) {
      panState.current.active = false;
      setIsPanning(false);
    }
  };

  return (
    <div className="canvas-pane">
      <div className="canvas-toolbar">
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
          <div className="segmented" role="group" aria-label={t(lang, 'depthLabel')}>
            <button
              type="button"
              onClick={() => onSetExpandedIds(new Set())}
              title={t(lang, 'collapseAll')}
            >
              {t(lang, 'collapseAll')}
            </button>
            {[1, 2, 3, 4].map((d) => (
              <button
                key={d}
                type="button"
                className={maxDepth === d ? 'active' : ''}
                onClick={() => {
                  setMaxDepth(d);
                  onSetExpandedIds(collectFolderIdsUpToDepth(scopedRoots, d));
                }}
              >
                +{d}
              </button>
            ))}
            <button
              type="button"
              className={maxDepth === null ? 'active' : ''}
              onClick={() => {
                setMaxDepth(null);
                onSetExpandedIds(collectFolderIdsUpToDepth(scopedRoots, 64));
              }}
            >
              {t(lang, 'depthUnlimited')}
            </button>
          </div>

          <button
            type="button"
            className="btn"
            disabled={!selectedFolder || selectedFolder.id === anchorNode?.id}
            title={t(lang, 'setAsOrigin')}
            onClick={() => {
              if (selectedFolder) {
                applyAnchor(selectedFolder.id);
              }
            }}
          >
            <Crosshair size={13} />
            {t(lang, 'setAsOrigin')}
          </button>

          <button
            type="button"
            className={`btn ${showFiles ? 'btn-primary' : ''}`}
            onClick={() => {
              setShowFiles((v) => {
                const next = !v;
                if (!next) {
                  setShowFunctions(false);
                  setExpandedFileKeys(new Set());
                  setCollapsedFileKeys(new Set());
                }
                return next;
              });
            }}
          >
            <FileText size={13} />
            {t(lang, 'showFiles')}
          </button>

          {layoutMode === 'vertical' && (
            <button
              type="button"
              className={`btn ${showFunctions ? 'btn-primary' : ''}`}
              onClick={() => {
                if (!showFunctions) {
                  setShowFiles(true);
                  setShowFunctions(true);
                  setCollapsedFileKeys(new Set());
                } else {
                  setShowFunctions(false);
                  setExpandedFileKeys(new Set());
                  setCollapsedFileKeys(new Set());
                }
              }}
            >
              <Code2 size={13} />
              {t(lang, 'showFunctions')}
            </button>
          )}

          <button
            type="button"
            className={`btn ${showRelations ? 'btn-primary' : ''}`}
            onClick={() => setShowRelations((v) => !v)}
          >
            <GitCompare size={13} />
            {t(lang, 'showRelations')}
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div className="segmented" role="group">
            <button
              type="button"
              className={layoutMode === 'vertical' ? 'active' : ''}
              onClick={() => setLayoutMode('vertical')}
            >
              <ListTree size={12} />
              {t(lang, 'layoutVertical')}
            </button>
            <button
              type="button"
              className={layoutMode === 'horizontal' ? 'active' : ''}
              onClick={() => setLayoutMode('horizontal')}
            >
              <Network size={12} />
              {t(lang, 'layoutHorizontal')}
            </button>
          </div>

          {layoutMode === 'horizontal' && (
            <div className="segmented">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.35, Number((z - 0.1).toFixed(2))))}
                aria-label="Zoom out"
              >
                <Minus size={12} />
              </button>
              <button type="button" onClick={() => setZoom(1)}>
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(1.6, Number((z + 0.1).toFixed(2))))}
                aria-label="Zoom in"
              >
                <Plus size={12} />
              </button>
              <button type="button" onClick={handleFitView} title={t(lang, 'fitView')}>
                <Maximize2 size={12} />
                {t(lang, 'fitView')}
              </button>
            </div>
          )}
        </div>
      </div>

      {(anchorNode !== null || maxDepth !== null) && (
        <div className="tree-scope-bar">
          <div className="tree-scope-crumbs">
            <span style={{ color: 'var(--text-muted)', fontWeight: 600 }}>
              {t(lang, 'originLabel')}:
            </span>
            <button
              type="button"
              className={`tree-scope-crumb ${anchorNode === null ? 'active' : ''}`}
              onClick={() => applyAnchor(null)}
            >
              {t(lang, 'originRoot')}
            </button>
            {anchorPath.map((seg, idx) => (
              <span key={seg.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <span style={{ color: 'var(--text-muted)' }}>/</span>
                <button
                  type="button"
                  className={`tree-scope-crumb ${idx === anchorPath.length - 1 ? 'active' : ''}`}
                  onClick={() => applyAnchor(seg.id)}
                >
                  {seg.name}
                </button>
              </span>
            ))}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
            {maxDepth !== null && (
              <span className="tree-scope-pill">
                {t(lang, 'depthLimitPrefix')}: +{maxDepth}
                <button
                  type="button"
                  aria-label={t(lang, 'depthUnlimited')}
                  onClick={() => {
                    setMaxDepth(null);
                    if (expandedIds.size <= 1) {
                      onSetExpandedIds(collectFolderIdsUpToDepth(scopedRoots, 2));
                    }
                  }}
                >
                  <X size={11} />
                </button>
              </span>
            )}
            {anchorNode !== null && selectedFolder && selectedFolder.id !== anchorNode.id && (
              <button
                type="button"
                className="btn"
                onClick={() => applyAnchor(selectedFolder.id)}
              >
                <Crosshair size={12} />
                {selectedFolder.name}/ {t(lang, 'setAsOrigin')}
              </button>
            )}
            {anchorNode !== null && (
              <button type="button" className="btn" onClick={() => applyAnchor(null)}>
                {t(lang, 'resetOrigin')}
              </button>
            )}
          </div>
        </div>
      )}

      {layoutMode === 'vertical' ? (
        <div className="vtree-scroll">
          {verticalRows.length === 0 ? (
            <div style={{ padding: 36, textAlign: 'center', color: 'var(--text-muted)' }}>
              {t(lang, 'noResults')}
            </div>
          ) : (
            <div className="vtree-list">
              {verticalRows.map((row) => {
                if (row.kind === 'symbol') {
                  if (row.extraSymbolsCount) {
                    return (
                      <div key={row.id} className="vtree-symbol-row">
                        <div className="vtree-guides" aria-hidden="true">
                          {row.ancestorHasNext.slice(1).map((hasNext, idx) => (
                            <span
                              key={idx}
                              className={`vtree-guide-col ${hasNext ? 'has-line' : ''}`}
                            />
                          ))}
                          <span className="vtree-guide-col vtree-branch-last" />
                        </div>
                        <button
                          type="button"
                          className="vtree-file-btn"
                          onClick={() =>
                            row.fileKey && onSelectFile
                              ? onSelectFile(row.folder, row.fileKey)
                              : onSelectFolder(row.folder)
                          }
                        >
                          <span>+{row.extraSymbolsCount} more</span>
                        </button>
                      </div>
                    );
                  }

                  const sym = row.symbol;
                  if (!sym) return null;
                  const qualifier = sym.parentName ? `${sym.parentName}.${sym.name}` : sym.name;
                  const role = sym.role ?? 'helper';
                  const roleColor = SYMBOL_ROLE_COLORS[role];
                  const isSymSelected =
                    Boolean(row.fileKey) &&
                    row.fileKey === selectedFileKey &&
                    (selectedSymbolName === qualifier || selectedSymbolName === sym.name);
                  const symDesc = sym.doc || describeSymbolRole(sym, lang);
                  const nonPureCaps = sym.capabilities.filter((c) => c !== 'pure').slice(0, 2);

                  return (
                    <div key={row.id} className="vtree-symbol-row">
                      {row.depth > 0 && (
                        <div className="vtree-guides" aria-hidden="true">
                          {row.ancestorHasNext.slice(1).map((hasNext, idx) => (
                            <span
                              key={idx}
                              className={`vtree-guide-col ${hasNext ? 'has-line' : ''}`}
                            />
                          ))}
                          <span
                            className={`vtree-guide-col ${
                              row.isLast ? 'vtree-branch-last' : 'vtree-branch-mid'
                            }`}
                          />
                        </div>
                      )}
                      <button
                        type="button"
                        className={`vtree-symbol-card ${isSymSelected ? 'selected' : ''}`}
                        style={{ borderLeftColor: roleColor }}
                        onClick={() => {
                          if (row.fileKey && onSelectSymbol) {
                            onSelectSymbol(row.folder, row.fileKey, qualifier);
                          } else {
                            onSelectFolder(row.folder);
                          }
                        }}
                      >
                        <div className="vtree-main">
                          <span className="vtree-sym-glyph" style={{ color: roleColor }}>
                            {SYMBOL_GLYPHS[sym.kind]}
                          </span>
                          <span className="vtree-name">{qualifier}</span>
                          {sym.signature && <code className="vtree-sig">{sym.signature}</code>}
                          {sym.isAsync && <span className="badge">async</span>}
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
                          <span className="vtree-summary" title={symDesc}>
                            {symDesc}
                          </span>
                        </div>
                        <div className="vtree-right">
                          {nonPureCaps.map((c) => (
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
                          {sym.calls.length > 0 && (
                            <span className="vtree-line" title={sym.calls.slice(0, 6).join(', ')}>
                              →{sym.calls.length}
                            </span>
                          )}
                          {sym.calledBy && sym.calledBy.length > 0 && (
                            <span className="vtree-line" title={sym.calledBy.slice(0, 6).join(', ')}>
                              ←{sym.calledBy.length}
                            </span>
                          )}
                          <span className="vtree-line">
                            L{sym.line}
                            {sym.endLine && sym.endLine > sym.line ? `-${sym.endLine}` : ''}
                          </span>
                        </div>
                      </button>
                    </div>
                  );
                }

                if (row.kind === 'file') {
                  const fileCode = row.fileCode;
                  const fileKey = row.fileKey;
                  const isFileSelected =
                    Boolean(fileKey) && fileKey === selectedFileKey && !selectedSymbolName;
                  const nonPureFileCaps =
                    fileCode?.capabilities.filter((c) => c !== 'pure').slice(0, 2) ?? [];

                  return (
                    <div key={row.id} className="vtree-file-row">
                      {row.depth > 0 && (
                        <div className="vtree-guides" aria-hidden="true">
                          {row.ancestorHasNext.slice(1).map((hasNext, idx) => (
                            <span
                              key={idx}
                              className={`vtree-guide-col ${hasNext ? 'has-line' : ''}`}
                            />
                          ))}
                          <span
                            className={`vtree-guide-col ${
                              row.isLast ? 'vtree-branch-last' : 'vtree-branch-mid'
                            }`}
                          />
                        </div>
                      )}
                      {row.file ? (
                        <div
                          className={`vtree-file-card ${isFileSelected ? 'selected' : ''}`}
                          onClick={() => {
                            if (fileKey && onSelectFile) {
                              onSelectFile(row.folder, fileKey);
                            } else {
                              onSelectFolder(row.folder);
                            }
                            if (row.hasChildren && fileKey && (!row.isExpanded || isFileSelected)) {
                              handleToggleFileExpand(fileKey);
                            }
                          }}
                        >
                          <div className="vtree-main">
                            {row.hasChildren && fileKey ? (
                              <button
                                type="button"
                                className="vtree-toggle"
                                title={
                                  row.isExpanded ? t(lang, 'collapseAll') : t(lang, 'expandInTree')
                                }
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (onSelectFile) {
                                    onSelectFile(row.folder, fileKey);
                                  } else {
                                    onSelectFolder(row.folder);
                                  }
                                  handleToggleFileExpand(fileKey);
                                }}
                              >
                                {row.isExpanded ? (
                                  <ChevronDown size={12} />
                                ) : (
                                  <ChevronRight size={12} />
                                )}
                              </button>
                            ) : (
                              <span className="vtree-toggle-spacer" />
                            )}
                            <FileText size={12} style={{ flexShrink: 0, color: 'var(--text-muted)' }} />
                            <span className="vtree-name">{row.file.name}</span>
                            {fileCode && <span className="badge">{fileCode.language}</span>}
                            {row.hasChildren && (
                              <span className="badge">
                                {row.childCount} {t(lang, 'functionsCount')}
                              </span>
                            )}
                            {fileCode?.isOrphan && <span className="badge">orphan</span>}
                          </div>
                          <div className="vtree-right">
                            {nonPureFileCaps.map((c) => (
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
                            <span className="tree-file-size">{formatBytes(row.file.bytes)}</span>
                          </div>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="vtree-file-btn"
                          onClick={() => onSelectFolder(row.folder)}
                        >
                          <FileText size={12} style={{ flexShrink: 0 }} />
                          <span className="tree-file-name">
                            +{row.extraFilesCount ?? 0} more
                          </span>
                        </button>
                      )}
                    </div>
                  );
                }

                const node = row.folder;
                const style = getLensStyle(node, lensMode, lang);
                const isSelected = node.id === selectedId;
                const isLinked = !isSelected && linkedIds.has(node.id);
                const rel = relationByFolderId.get(node.id);
                const hasCircular = Boolean(node.codeSummary?.circularWith.length);
                const summary = node.annotation?.summary || node.inferred.readmeSummary;
                const caps = node.codeSummary?.capabilities.slice(0, 2) ?? [];

                return (
                  <div
                    key={row.id}
                    ref={(el) => {
                      if (el) {
                        rowRefs.current.set(row.id, el);
                      } else {
                        rowRefs.current.delete(row.id);
                      }
                    }}
                    className={`vtree-row ${row.depth === 0 ? 'is-root' : ''}`}
                  >
                    {row.depth > 0 && (
                      <div className="vtree-guides" aria-hidden="true">
                        {row.ancestorHasNext.slice(1).map((hasNext, idx) => (
                          <span
                            key={idx}
                            className={`vtree-guide-col ${hasNext ? 'has-line' : ''}`}
                          />
                        ))}
                        <span
                          className={`vtree-guide-col ${
                            row.isLast ? 'vtree-branch-last' : 'vtree-branch-mid'
                          }`}
                        />
                      </div>
                    )}

                    <div
                      className={`vtree-card ${isSelected ? 'selected' : ''} ${isLinked ? 'linked' : ''}`}
                      style={{
                        borderLeftColor: style.accent,
                        background: `linear-gradient(90deg, ${style.tint} 0%, var(--surface) 28%)`,
                      }}
                      onClick={() => {
                        onSelectFolder(node);
                        if (row.hasChildren && (!row.isExpanded || isSelected || row.depthCappedCount)) {
                          handleExpandFolder(node.id, row.depth, row.depthCappedCount);
                        }
                      }}
                    >
                      <div className="vtree-main">
                        {row.hasChildren ? (
                          <button
                            type="button"
                            className="vtree-toggle"
                            title={row.isExpanded ? t(lang, 'collapseAll') : t(lang, 'expandInTree')}
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectFolder(node);
                              handleExpandFolder(node.id, row.depth, row.depthCappedCount);
                            }}
                          >
                            {row.isExpanded ? (
                              <ChevronDown size={12} />
                            ) : (
                              <ChevronRight size={12} />
                            )}
                          </button>
                        ) : (
                          <span className="vtree-toggle-spacer" />
                        )}

                        {row.isExpanded ? (
                          <FolderOpen size={14} color={style.accent} style={{ flexShrink: 0 }} />
                        ) : (
                          <Folder size={14} color={style.accent} style={{ flexShrink: 0 }} />
                        )}

                        <span className="vtree-name" title={node.relPath || node.name}>
                          {node.name}/
                        </span>

                        {node.annotation?.pinned && (
                          <span className="badge" title={t(lang, 'pinnedLabel')}>
                            <Pin size={9} />
                          </span>
                        )}
                        <span className="badge">{ROLE_LABELS[node.inferred.role][lang]}</span>
                        {hasCircular && (
                          <span className="badge badge-danger" title="Circular dependency">
                            <RefreshCw size={9} />
                          </span>
                        )}
                        {node.healthWarnings.length > 0 && (
                          <span className="badge badge-warn">
                            <AlertTriangle size={9} /> {node.healthWarnings.length}
                          </span>
                        )}

                        {summary && <span className="vtree-summary">{summary}</span>}
                      </div>

                      <div className="vtree-right">
                        {rel && (
                          <>
                            {rel.inCount > 0 && (
                              <span className="vtree-rel-badge rel-in">
                                <ArrowLeft size={10} />
                                {t(lang, 'relIn')} {rel.inCount}
                              </span>
                            )}
                            {rel.outCount > 0 && (
                              <span className="vtree-rel-badge rel-out">
                                <ArrowRight size={10} />
                                {t(lang, 'relOut')} {rel.outCount}
                              </span>
                            )}
                            {rel.hasApi && (
                              <span className="vtree-rel-badge rel-api">{t(lang, 'relApi')}</span>
                            )}
                            {rel.hasMd && (
                              <span className="vtree-rel-badge rel-md">{t(lang, 'relMd')}</span>
                            )}
                          </>
                        )}

                        {caps.map((c) => (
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

                        {row.depthCappedCount && row.depthCappedCount > 0 ? (
                          <button
                            type="button"
                            className="vtree-depth-cap"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectFolder(node);
                              handleExpandFolder(node.id, row.depth, row.depthCappedCount);
                            }}
                          >
                            +{row.depthCappedCount} {t(lang, 'depthMoreFolders')}
                          </button>
                        ) : null}

                        <span className="vtree-metrics">
                          {node.metrics.fileCount} {t(lang, 'files')} ·{' '}
                          {formatBytes(node.metrics.totalBytes)} ·{' '}
                          {formatRelativeDate(
                            node.metrics.gitLastCommitAt || node.metrics.lastModifiedAt,
                            lang,
                          )}
                        </span>

                        {node.id !== anchorNode?.id && (
                          <button
                            type="button"
                            className="vtree-origin-btn"
                            title={t(lang, 'anchorThisFolder')}
                            onClick={(e) => {
                              e.stopPropagation();
                              applyAnchor(node.id);
                            }}
                          >
                            <Crosshair size={12} />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div
          ref={viewportRef}
        className={`tree-viewport ${isPanning ? 'panning' : ''}`}
        onWheel={handleWheel}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={stopPan}
        onMouseLeave={stopPan}
      >
        {layout.nodes.length === 0 ? (
          <div style={{ padding: 36, textAlign: 'center', color: 'var(--text-muted)' }}>
            {t(lang, 'noResults')}
          </div>
        ) : (
          <div
            style={{
              width: layout.width * zoom,
              height: layout.height * zoom,
              position: 'relative',
            }}
          >
            <div
              className="tree-board"
              style={{
                width: layout.width,
                height: layout.height,
                transform: `scale(${zoom})`,
                transformOrigin: 'top left',
              }}
            >
              <svg
                width={layout.width}
                height={layout.height}
                style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
              >
                <defs>
                  <marker id="rel-arrow-blue" markerWidth="7" markerHeight="5" refX="6" refY="2.5" orient="auto">
                    <polygon points="0 0, 7 2.5, 0 5" fill="#2563eb" />
                  </marker>
                  <marker id="rel-arrow-purple" markerWidth="7" markerHeight="5" refX="6" refY="2.5" orient="auto">
                    <polygon points="0 0, 7 2.5, 0 5" fill="#9333ea" />
                  </marker>
                  <marker id="rel-arrow-red" markerWidth="7" markerHeight="5" refX="6" refY="2.5" orient="auto">
                    <polygon points="0 0, 7 2.5, 0 5" fill="#dc2626" />
                  </marker>
                </defs>

                {/* Hierarchy tree connectors */}
                {layout.connectors.map((c) => {
                  const dx = (c.x2 - c.x1) * 0.52;
                  const pathD = `M ${c.x1} ${c.y1} C ${c.x1 + dx} ${c.y1}, ${c.x2 - dx} ${c.y2}, ${c.x2} ${c.y2}`;
                  const onSelectedPath =
                    selectedAncestorSet.has(c.fromId) && selectedAncestorSet.has(c.toId);
                  return (
                    <path
                      key={c.id}
                      d={pathD}
                      fill="none"
                      stroke={onSelectedPath ? 'var(--accent)' : 'var(--border-strong)'}
                      strokeWidth={onSelectedPath ? 2.2 : c.kind === 'file' ? 1.1 : 1.5}
                      strokeDasharray={c.kind === 'file' ? '3 3' : undefined}
                      opacity={onSelectedPath ? 0.95 : 0.68}
                    />
                  );
                })}

                {/* Cross-folder code/API relation arcs */}
                {visibleRelationArcs.map(({ edge, from, to, highlighted }, idx) => {
                  const x1 = from.x + from.w / 2;
                  const y1 = from.y;
                  const x2 = to.x + to.w / 2;
                  const y2 = to.y;
                  const lift = Math.min(110, 32 + Math.abs(x2 - x1) * 0.14);
                  const cy = Math.min(y1, y2) - lift;
                  const pathD = `M ${x1} ${y1} Q ${(x1 + x2) / 2} ${cy}, ${x2} ${y2}`;
                  const color = edge.isCircular
                    ? '#dc2626'
                    : edge.kind === 'api-bridge'
                      ? '#9333ea'
                      : edge.kind === 'markdown-link'
                        ? '#16a34a'
                        : '#2563eb';
                  const marker = edge.isCircular
                    ? 'url(#rel-arrow-red)'
                    : edge.kind === 'api-bridge'
                      ? 'url(#rel-arrow-purple)'
                      : 'url(#rel-arrow-blue)';

                  return (
                    <path
                      key={`${edge.fromId}-${edge.toId}-${edge.kind}-${idx}`}
                      d={pathD}
                      fill="none"
                      stroke={color}
                      strokeWidth={highlighted ? 2 : 1.1}
                      strokeDasharray="5 4"
                      markerEnd={marker}
                      opacity={highlighted ? 0.85 : 0.22}
                    />
                  );
                })}
              </svg>

              {layout.nodes.map((item) => {
                if (item.kind === 'file') {
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className="tree-file-chip"
                      style={{
                        left: item.x,
                        top: item.y,
                        width: item.w,
                        height: item.h,
                      }}
                      onClick={() => onSelectFolder(item.folder)}
                    >
                      <FileText size={12} style={{ flexShrink: 0 }} />
                      <span className="tree-file-name">
                        {item.file
                          ? item.file.name
                          : `+${item.extraFilesCount ?? 0} more`}
                      </span>
                      {item.file && (
                        <span className="tree-file-size">{formatBytes(item.file.bytes)}</span>
                      )}
                    </button>
                  );
                }

                const node = item.folder;
                const style = getLensStyle(node, lensMode, lang);
                const isSelected = node.id === selectedId;
                const isLinked = !isSelected && linkedIds.has(node.id);
                const hasCircular = Boolean(node.codeSummary?.circularWith.length);
                const summary = node.annotation?.summary || node.inferred.readmeSummary;
                const caps = node.codeSummary?.capabilities.slice(0, 2) ?? [];

                return (
                  <div
                    key={item.id}
                    className={`tree-node-card ${isSelected ? 'selected' : ''} ${isLinked ? 'linked' : ''}`}
                    style={{
                      left: item.x,
                      top: item.y,
                      width: item.w,
                      height: item.h,
                      borderLeftColor: style.accent,
                      background: `linear-gradient(90deg, ${style.tint} 0%, var(--surface) 44%)`,
                    }}
                    onClick={() => {
                      onSelectFolder(node);
                      if (item.hasChildren) {
                        if (!item.isExpanded || isSelected || item.depthCappedCount) {
                          handleExpandFolder(node.id, item.depth, item.depthCappedCount);
                        }
                      }
                    }}
                  >
                    <div className="tree-node-top">
                      <div className="tree-node-title" title={node.relPath || node.name}>
                        {item.isExpanded ? (
                          <FolderOpen size={14} color={style.accent} style={{ flexShrink: 0 }} />
                        ) : (
                          <Folder size={14} color={style.accent} style={{ flexShrink: 0 }} />
                        )}
                        <span>{node.name}/</span>
                      </div>
                      <div className="badges">
                        {node.annotation?.pinned && (
                          <span className="badge" title={t(lang, 'pinnedLabel')}>
                            <Pin size={9} />
                          </span>
                        )}
                        <span className="badge">{ROLE_LABELS[node.inferred.role][lang]}</span>
                        {hasCircular && (
                          <span className="badge badge-danger">
                            <RefreshCw size={9} />
                          </span>
                        )}
                        {node.healthWarnings.length > 0 && (
                          <span className="badge badge-warn">
                            <AlertTriangle size={9} /> {node.healthWarnings.length}
                          </span>
                        )}
                        {node.id !== anchorNode?.id && (
                          <button
                            type="button"
                            className="vtree-origin-btn"
                            style={{ width: 18, height: 18 }}
                            title={t(lang, 'anchorThisFolder')}
                            onClick={(e) => {
                              e.stopPropagation();
                              applyAnchor(node.id);
                            }}
                          >
                            <Crosshair size={10} />
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="tree-node-meta">
                      <span>
                        {node.metrics.fileCount} {t(lang, 'files')}
                      </span>
                      <span>·</span>
                      <span>{formatBytes(node.metrics.totalBytes)}</span>
                      <span>·</span>
                      <span>
                        {formatRelativeDate(
                          node.metrics.gitLastCommitAt || node.metrics.lastModifiedAt,
                          lang,
                        )}
                      </span>
                    </div>

                    <div className="tree-node-bottom">
                      {caps.length > 0 ? (
                        <div className="badges" style={{ flexWrap: 'nowrap', overflow: 'hidden' }}>
                          {caps.map((c) => (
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
                      ) : summary ? (
                        <div className="tree-node-summary">{summary}</div>
                      ) : (
                        <div className="cat-bar" style={{ flex: 1 }}>
                          {(['code', 'doc', 'media', 'config', 'other'] as const).map((c) => {
                            const cnt = node.metrics.categoryBreakdown[c];
                            if (!cnt || node.metrics.fileCount <= 0) return null;
                            return (
                              <div
                                key={c}
                                style={{
                                  width: `${(cnt / node.metrics.fileCount) * 100}%`,
                                  background: CATEGORY_COLORS[c],
                                }}
                              />
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {item.hasChildren && (
                      <button
                        type="button"
                        className={`tree-expand-btn ${item.isExpanded ? 'expanded' : ''}`}
                        title={
                          item.depthCappedCount
                            ? `+${item.depthCappedCount} ${t(lang, 'depthMoreFolders')}`
                            : item.isExpanded
                              ? t(lang, 'collapseAll')
                              : t(lang, 'expandInTree')
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectFolder(node);
                          handleExpandFolder(node.id, item.depth, item.depthCappedCount);
                        }}
                      >
                        {item.isExpanded && !item.depthCappedCount ? (
                          <Minus size={11} />
                        ) : (
                          <>
                            <ChevronRight size={11} />
                            <span>{item.depthCappedCount ?? item.childCount}</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
        </div>
      )}
    </div>
  );
}
