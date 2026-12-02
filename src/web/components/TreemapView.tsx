import { useEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { FolderNode, LensMode, RootProject } from '../../shared/types.js';
import { formatBytes, getLensStyle, ROLE_LABELS } from '../lib/format.js';
import { t, type Lang } from '../lib/i18n.js';
import { computeTreemap } from '../lib/treemap.js';

interface TreemapViewProps {
  roots: RootProject[];
  focusNode: FolderNode | null;
  breadcrumbs: FolderNode[];
  selectedId: string;
  lensMode: LensMode;
  filteredIds: Set<string> | null;
  onSelectFolder: (node: FolderNode) => void;
  onDrillDown: (node: FolderNode) => void;
  onResetToWorkspace: () => void;
  lang: Lang;
}

export function TreemapView({
  roots,
  focusNode,
  breadcrumbs,
  selectedId,
  lensMode,
  filteredIds,
  onSelectFolder,
  onDrillDown,
  onResetToWorkspace,
  lang,
}: TreemapViewProps) {
  const [metric, setMetric] = useState<'bytes' | 'files'>('bytes');
  const containerRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number }>({ w: 800, h: 500 });

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setSize({ w: rect.width, h: rect.height });
      }
    };
    update();
    const obs = new ResizeObserver(update);
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  const nodes: FolderNode[] = focusNode
    ? focusNode.children.length > 0
      ? focusNode.children
      : [focusNode]
    : roots.map((r) => r.rootNode);

  const visibleNodes = filteredIds ? nodes.filter((n) => filteredIds.has(n.id)) : nodes;

  const rects = computeTreemap(
    visibleNodes.map((n) => ({
      id: n.id,
      weight: metric === 'bytes' ? Math.max(1, n.metrics.totalBytes) : Math.max(1, n.metrics.fileCount),
      data: n,
    })),
    size.w,
    size.h,
  );

  return (
    <div className="canvas-pane">
      <div className="canvas-toolbar">
        <nav className="breadcrumbs" aria-label="Breadcrumb">
          {roots.length > 1 && (
            <button
              type="button"
              className={!focusNode ? 'current' : ''}
              onClick={onResetToWorkspace}
            >
              {t(lang, 'allRoots')}
            </button>
          )}
          {breadcrumbs.map((node, idx) => (
            <span key={node.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              {(idx > 0 || roots.length > 1) && <ChevronRight size={13} />}
              <button
                type="button"
                className={idx === breadcrumbs.length - 1 && focusNode ? 'current' : ''}
                onClick={() => onDrillDown(node)}
              >
                {node.name}
              </button>
            </span>
          ))}
        </nav>

        <div className="segmented">
          <button
            type="button"
            className={metric === 'bytes' ? 'active' : ''}
            onClick={() => setMetric('bytes')}
          >
            {t(lang, 'metricSize')}
          </button>
          <button
            type="button"
            className={metric === 'files' ? 'active' : ''}
            onClick={() => setMetric('files')}
          >
            {t(lang, 'metricFiles')}
          </button>
        </div>
      </div>

      <div className="canvas-scroll">
        <div className="treemap-wrap" ref={containerRef}>
          {rects.map((r) => {
            const node = r.data;
            const lens = getLensStyle(node, lensMode, lang);
            const isSelected = node.id === selectedId;
            const showSub = r.w > 90 && r.h > 46;
            return (
              <div
                key={r.id}
                className={`treemap-node ${isSelected ? 'selected' : ''}`}
                style={{
                  left: r.x,
                  top: r.y,
                  width: r.w,
                  height: r.h,
                  background: lens.tint,
                  borderLeft: `3px solid ${lens.accent}`,
                }}
                title={`${node.name}/ (${ROLE_LABELS[node.inferred.role][lang]}) — ${node.metrics.fileCount} files, ${formatBytes(node.metrics.totalBytes)}`}
                onClick={() => onSelectFolder(node)}
                onDoubleClick={() => {
                  if (node.children.length > 0) {
                    onDrillDown(node);
                  }
                }}
              >
                {r.w > 48 && r.h > 24 && (
                  <div className="treemap-label">{node.name}/</div>
                )}
                {showSub && (
                  <div className="treemap-sub">
                    {metric === 'bytes'
                      ? formatBytes(node.metrics.totalBytes)
                      : `${node.metrics.fileCount} ${t(lang, 'files')}`}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
