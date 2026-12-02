import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  FolderAnnotation,
  FolderNode,
  LensMode,
  RelationEdge,
  RootProject,
  WorkspaceMap,
} from '../shared/types.js';
import { FlowGraphView } from './components/FlowGraphView.js';
import { HealthSummaryBar, type QuickFilter } from './components/HealthSummaryBar.js';
import { InspectorPanel } from './components/InspectorPanel.js';
import { QuickSearchModal } from './components/QuickSearchModal.js';
import { RulesModal } from './components/RulesModal.js';
import { TopBar, type ViewMode } from './components/TopBar.js';
import { TreeDiagramView } from './components/TreeDiagramView.js';
import { TreemapView } from './components/TreemapView.js';
import {
  exportYamlToRoot,
  fetchMap,
  fetchSession,
  openFolderTarget,
  rescanMap,
  saveFolderAnnotation,
  triggerDownload,
} from './lib/api.js';
import { detectDefaultLang, t, type Lang } from './lib/i18n.js';
import { getAncestorFolderIds, getInitialExpandedIds } from './lib/treeLayout.js';

function collectAllFolders(roots: RootProject[]): FolderNode[] {
  const out: FolderNode[] = [];
  const walk = (n: FolderNode) => {
    out.push(n);
    for (const c of n.children) walk(c);
  };
  for (const r of roots) walk(r.rootNode);
  return out;
}

function findPathToFolder(roots: RootProject[], targetId: string): FolderNode[] {
  const search = (node: FolderNode, acc: FolderNode[]): FolderNode[] | null => {
    const next = [...acc, node];
    if (node.id === targetId) return next;
    for (const c of node.children) {
      const found = search(c, next);
      if (found) return found;
    }
    return null;
  };
  for (const r of roots) {
    const found = search(r.rootNode, []);
    if (found) return found;
  }
  return [];
}

function nodeMatchesFilter(node: FolderNode, filter: QuickFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'pinned') {
    if (node.annotation?.pinned) return true;
    return node.children.some((c) => nodeMatchesFilter(c, filter));
  }
  if (filter === 'warnings') {
    if (node.healthWarnings.length > 0) return true;
    return node.children.some((c) => nodeMatchesFilter(c, filter));
  }
  return node.metrics.categoryBreakdown[filter] > 0;
}

export function App() {
  const [map, setMap] = useState<WorkspaceMap | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rescanning, setRescanning] = useState(false);

  const [activeRootId, setActiveRootId] = useState<string | 'all'>('all');
  const [focusId, setFocusId] = useState<string | null>(null);
  const [treeAnchorId, setTreeAnchorId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string>('');
  const [selectedFileKey, setSelectedFileKey] = useState<string | null>(null);
  const [selectedSymbolName, setSelectedSymbolName] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [scrollTargetId, setScrollTargetId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>('tree');
  const [lensMode, setLensMode] = useState<LensMode>('type');
  const [quickFilter, setQuickFilter] = useState<QuickFilter>('all');
  const [searchOpen, setSearchOpen] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [allowRepoWrite, setAllowRepoWrite] = useState(false);

  const [lang, setLang] = useState<Lang>(detectDefaultLang);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 2600);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    let active = true;
    Promise.all([fetchMap(), fetchSession().catch(() => null)])
      .then(([data, session]) => {
        if (!active) return;
        if (session) {
          setAllowRepoWrite(session.allowRepoWrite);
        }
        setMap(data);
        setExpandedIds(getInitialExpandedIds(data.roots));
        const firstRoot = data.roots[0];
        if (firstRoot) {
          setSelectedId(firstRoot.rootNode.id);
          if (data.roots.length === 1) {
            setFocusId(firstRoot.rootNode.id);
          }
        }
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const visibleRoots = useMemo(() => {
    if (!map) return [];
    if (activeRootId === 'all') return map.roots;
    return map.roots.filter((r) => r.id === activeRootId);
  }, [map, activeRootId]);

  const allFolders = useMemo(() => collectAllFolders(visibleRoots), [visibleRoots]);
  const folderById = useMemo(
    () => new Map(collectAllFolders(map?.roots ?? []).map((n) => [n.id, n])),
    [map],
  );

  const focusNode = focusId ? folderById.get(focusId) ?? null : null;
  const selectedNode =
    folderById.get(selectedId) ?? focusNode ?? visibleRoots[0]?.rootNode ?? null;

  const breadcrumbs = useMemo(() => {
    if (!focusNode) return [];
    return findPathToFolder(visibleRoots, focusNode.id);
  }, [visibleRoots, focusNode]);

  const filteredIds = useMemo(() => {
    if (quickFilter === 'all') return null;
    const set = new Set<string>();
    for (const n of allFolders) {
      if (nodeMatchesFilter(n, quickFilter)) {
        set.add(n.id);
      }
    }
    return set;
  }, [allFolders, quickFilter]);

  const linkedIds = useMemo(() => {
    const set = new Set<string>();
    if (!map || !selectedNode) return set;
    for (const edge of map.edges) {
      if (edge.fromId === selectedNode.id) set.add(edge.toId);
      if (edge.toId === selectedNode.id) set.add(edge.fromId);
    }
    return set;
  }, [map, selectedNode]);

  const relatedNodes = useMemo(() => {
    if (!map || !selectedNode) return [];
    const out: Array<{
      node: FolderNode;
      count: number;
      kind: RelationEdge['kind'];
      isCircular?: boolean;
    }> = [];
    for (const edge of map.edges) {
      const peerId =
        edge.fromId === selectedNode.id
          ? edge.toId
          : edge.toId === selectedNode.id
            ? edge.fromId
            : null;
      if (!peerId) continue;
      const target = folderById.get(peerId);
      if (target) {
        out.push({
          node: target,
          count: edge.count,
          kind: edge.kind,
          isCircular: edge.isCircular,
        });
      }
    }
    return out.sort((a, b) => b.count - a.count);
  }, [map, selectedNode, folderById]);

  const stats = useMemo(() => {
    let totalFiles = 0;
    let totalBytes = 0;
    for (const r of visibleRoots) {
      totalFiles += r.totalFiles;
      totalBytes += r.totalBytes;
    }
    const warningFolders = allFolders.filter((n) => n.healthWarnings.length > 0).length;
    return {
      totalFolders: allFolders.length,
      totalFiles,
      totalBytes,
      warningFolders,
    };
  }, [visibleRoots, allFolders]);

  const handleSelectRoot = (id: string | 'all') => {
    setActiveRootId(id);
    setTreeAnchorId(null);
    if (!map) return;
    if (id === 'all') {
      setFocusId(null);
      if (map.roots[0]) setSelectedId(map.roots[0].rootNode.id);
    } else {
      const root = map.roots.find((r) => r.id === id);
      if (root) {
        setFocusId(root.rootNode.id);
        setSelectedId(root.rootNode.id);
      }
    }
  };

  const handleRescan = async () => {
    setRescanning(true);
    try {
      const next = await rescanMap();
      setMap(next);
      setExpandedIds((prev) => (prev.size === 0 ? getInitialExpandedIds(next.roots) : prev));
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setRescanning(false);
    }
  };

  const handleSaveAnnotation = async (folderId: string, annotation: FolderAnnotation) => {
    const next = await saveFolderAnnotation(folderId, annotation);
    setMap(next);
  };

  const handleExportYaml = async () => {
    const targetRootId =
      activeRootId !== 'all'
        ? activeRootId
        : selectedNode?.rootId ?? map?.roots[0]?.id;
    if (!targetRootId || !allowRepoWrite) return;
    if (!window.confirm(t(lang, 'confirmExportYaml'))) return;
    try {
      await exportYamlToRoot(targetRootId);
      showToast(t(lang, 'yamlExported'));
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handleOpenExternal = async (folderId: string, target: 'explorer' | 'vscode') => {
    try {
      await openFolderTarget(folderId, target);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggleExpand = useCallback((folderId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(folderId)) {
        next.delete(folderId);
      } else {
        next.add(folderId);
      }
      return next;
    });
  }, []);

  const handleJumpToFolder = (node: FolderNode) => {
    if (map && map.roots.length > 1 && activeRootId !== 'all' && activeRootId !== node.rootId) {
      setActiveRootId(node.rootId);
    }
    if (map) {
      const ancestors = getAncestorFolderIds(map.roots, node.id);
      setExpandedIds((prev) => {
        const next = new Set(prev);
        for (const id of ancestors) next.add(id);
        if (node.children.length > 0) next.add(node.id);
        return next;
      });
    }
    const pathNodes = map ? findPathToFolder(map.roots, node.id) : [];
    const parent = pathNodes.length >= 2 ? pathNodes[pathNodes.length - 2] : node;
    setFocusId(node.children.length > 0 ? node.id : parent.id);
    setSelectedId(node.id);
    setScrollTargetId(node.id);
  };

  if (loading) {
    return (
      <div style={{ display: 'grid', placeItems: 'center', height: '100%' }}>
        {t(lang, 'loading')}
      </div>
    );
  }

  if (error || !map) {
    return (
      <div style={{ display: 'grid', placeItems: 'center', height: '100%', padding: 24 }}>
        <div>
          <strong>{t(lang, 'loadError')}</strong>
          <div style={{ color: 'var(--text-muted)', marginTop: 6 }}>{error}</div>
        </div>
      </div>
    );
  }

  const activeSingleRootId =
    activeRootId !== 'all' ? activeRootId : selectedNode?.rootId ?? map.roots[0]?.id ?? '';

  return (
    <div className="app-shell">
      <TopBar
        roots={map.roots}
        activeRootId={activeRootId}
        onSelectRoot={handleSelectRoot}
        viewMode={viewMode}
        onChangeView={setViewMode}
        lensMode={lensMode}
        onChangeLens={setLensMode}
        onOpenSearch={() => setSearchOpen(true)}
        onOpenRules={() => setRulesOpen(true)}
        onRescan={() => void handleRescan()}
        rescanning={rescanning}
        onExportMd={() => triggerDownload('markdown')}
        onExportHtml={() => triggerDownload('html')}
        onExportYaml={() => void handleExportYaml()}
        canExportYaml={map.roots.length > 0}
        allowRepoWrite={allowRepoWrite}
        lang={lang}
        onToggleLang={() => setLang((l) => (l === 'ja' ? 'en' : 'ja'))}
        theme={theme}
        onToggleTheme={() => setTheme((th) => (th === 'light' ? 'dark' : 'light'))}
      />

      <HealthSummaryBar
        totalFolders={stats.totalFolders}
        totalFiles={stats.totalFiles}
        totalBytes={stats.totalBytes}
        warningFolders={stats.warningFolders}
        activeFilter={quickFilter}
        onChangeFilter={setQuickFilter}
        lensMode={lensMode}
        lang={lang}
      />

      <div className={`workspace-body ${viewMode === 'flow' ? 'workspace-relations' : ''}`}>
        {viewMode === 'tree' ? (
          <TreeDiagramView
            roots={visibleRoots}
            edges={map.edges}
            fileCodeMap={map.codeAnalysis?.files}
            anchorId={treeAnchorId}
            onChangeAnchorId={setTreeAnchorId}
            expandedIds={expandedIds}
            selectedId={selectedNode?.id ?? ''}
            selectedFileKey={selectedFileKey}
            selectedSymbolName={selectedSymbolName}
            linkedIds={linkedIds}
            lensMode={lensMode}
            filteredIds={filteredIds}
            scrollTargetId={scrollTargetId}
            onClearScrollTarget={() => setScrollTargetId(null)}
            onSelectFolder={(n) => {
              setSelectedId(n.id);
              setSelectedFileKey(null);
              setSelectedSymbolName(null);
            }}
            onSelectFile={(n, fileKey) => {
              setSelectedId(n.id);
              setSelectedFileKey(fileKey);
              setSelectedSymbolName(null);
            }}
            onSelectSymbol={(n, fileKey, symbolName) => {
              setSelectedId(n.id);
              setSelectedFileKey(fileKey);
              setSelectedSymbolName(symbolName);
            }}
            onToggleExpand={handleToggleExpand}
            onSetExpandedIds={setExpandedIds}
            lang={lang}
          />
        ) : viewMode === 'treemap' ? (
          <TreemapView
            roots={visibleRoots}
            focusNode={focusNode}
            breadcrumbs={breadcrumbs}
            selectedId={selectedNode?.id ?? ''}
            lensMode={lensMode}
            filteredIds={filteredIds}
            onSelectFolder={(n) => setSelectedId(n.id)}
            onDrillDown={(n) => {
              setFocusId(n.id);
              setSelectedId(n.id);
            }}
            onResetToWorkspace={() => setFocusId(null)}
            lang={lang}
          />
        ) : (
          <FlowGraphView
            allFolders={collectAllFolders(map.roots)}
            visibleRootIds={visibleRoots.map(r => r.id)}
            edges={map.edges}
            codeAnalysis={map.codeAnalysis}
            selectedId={selectedNode?.id ?? ''}
            onSelectFolder={(n) => setSelectedId(n.id)}
            onInspectFolder={(n) => { handleJumpToFolder(n); setViewMode('tree'); }}
            lang={lang}
          />
        )}

        {viewMode !== 'flow' && <InspectorPanel
          node={selectedNode}
          relatedNodes={relatedNodes}
          fileCodeMap={map.codeAnalysis?.files ?? {}}
          selectedFileKey={selectedFileKey}
          selectedSymbolName={selectedSymbolName}
          onSelectSymbolName={setSelectedSymbolName}
          onSelectFolder={(n) => {
            setSelectedFileKey(null);
            setSelectedSymbolName(null);
            if (viewMode === 'tree') {
              handleJumpToFolder(n);
            } else {
              setSelectedId(n.id);
            }
          }}
          onDrillDown={(n) => {
            if (viewMode === 'tree') {
              setTreeAnchorId(n.id);
              setSelectedId(n.id);
              setSelectedFileKey(null);
              setSelectedSymbolName(null);
              setExpandedIds((prev) => {
                const next = new Set(prev);
                next.add(n.id);
                return next;
              });
            } else {
              setFocusId(n.id);
              setSelectedId(n.id);
            }
          }}
          onSaveAnnotation={handleSaveAnnotation}
          onOpenExternal={handleOpenExternal}
          lang={lang}
        />}
      </div>

      <QuickSearchModal
        open={searchOpen}
        allFolders={allFolders}
        onClose={() => setSearchOpen(false)}
        onJumpToFolder={handleJumpToFolder}
        lang={lang}
      />

      <RulesModal
        open={rulesOpen}
        rootId={activeSingleRootId}
        allowRepoWrite={allowRepoWrite}
        onClose={() => setRulesOpen(false)}
        onApplied={(nextMap, notice) => {
          setMap(nextMap);
          showToast(notice);
        }}
        onNotice={showToast}
        lang={lang}
      />

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
