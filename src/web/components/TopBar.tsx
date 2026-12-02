import { useEffect, useRef, useState } from 'react';
import {
  Download,
  FileCode2,
  FileText,
  GitBranch,
  GitFork,
  Globe,
  Map as MapIcon,
  Moon,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sun,
  Trees,
} from 'lucide-react';
import type { LensMode, RootProject } from '../../shared/types.js';
import { t, type Lang } from '../lib/i18n.js';

export type ViewMode = 'tree' | 'treemap' | 'flow';

interface TopBarProps {
  roots: RootProject[];
  activeRootId: string | 'all';
  onSelectRoot: (id: string | 'all') => void;
  viewMode: ViewMode;
  onChangeView: (view: ViewMode) => void;
  lensMode: LensMode;
  onChangeLens: (lens: LensMode) => void;
  onOpenSearch: () => void;
  onOpenRules: () => void;
  onRescan: () => void;
  rescanning: boolean;
  onExportMd: () => void;
  onExportHtml: () => void;
  onExportYaml: () => void;
  canExportYaml: boolean;
  allowRepoWrite: boolean;
  lang: Lang;
  onToggleLang: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
}

export function TopBar({
  roots,
  activeRootId,
  onSelectRoot,
  viewMode,
  onChangeView,
  lensMode,
  onChangeLens,
  onOpenSearch,
  onOpenRules,
  onRescan,
  rescanning,
  onExportMd,
  onExportHtml,
  onExportYaml,
  canExportYaml,
  allowRepoWrite,
  lang,
  onToggleLang,
  theme,
  onToggleTheme,
}: TopBarProps) {
  const [exportOpen, setExportOpen] = useState(false);
  const exportRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!exportOpen) return;
    const onDown = (e: MouseEvent) => {
      if (exportRef.current && !exportRef.current.contains(e.target as Node)) {
        setExportOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [exportOpen]);

  return (
    <header className="topbar">
      <div className="topbar-left">
        <div className="brand">
          <span className="brand-mark">
            <MapIcon size={15} />
          </span>
          <span>Mitori</span>
          <span className="brand-sub">{t(lang, 'appTagline')}</span>
        </div>

        {roots.length > 1 && (
          <select
            className="select"
            style={{ width: 'auto', minWidth: 140 }}
            value={activeRootId}
            onChange={(e) => onSelectRoot(e.target.value)}
            aria-label="Workspace root"
          >
            <option value="all">{t(lang, 'allRoots')}</option>
            {roots.map((r) => (
              <option key={r.id} value={r.id}>
                {r.displayPath}
              </option>
            ))}
          </select>
        )}

        <div className="segmented" role="group" aria-label="View mode">
          <button
            type="button"
            className={viewMode === 'tree' ? 'active' : ''}
            onClick={() => onChangeView('tree')}
          >
            <GitFork size={13} />
            {t(lang, 'treeMap')}
          </button>
          <button
            type="button"
            className={viewMode === 'treemap' ? 'active' : ''}
            onClick={() => onChangeView('treemap')}
          >
            <Trees size={13} />
            {t(lang, 'treemap')}
          </button>
          <button
            type="button"
            className={viewMode === 'flow' ? 'active' : ''}
            onClick={() => onChangeView('flow')}
          >
            <GitBranch size={13} />
            {t(lang, 'flowGraph')}
          </button>
        </div>

        <div className="segmented" role="group" aria-label="Lens mode">
          <button
            type="button"
            className={lensMode === 'type' ? 'active' : ''}
            onClick={() => onChangeLens('type')}
          >
            {t(lang, 'lensType')}
          </button>
          <button
            type="button"
            className={lensMode === 'freshness' ? 'active' : ''}
            onClick={() => onChangeLens('freshness')}
          >
            {t(lang, 'lensFreshness')}
          </button>
          <button
            type="button"
            className={lensMode === 'status' ? 'active' : ''}
            onClick={() => onChangeLens('status')}
          >
            {t(lang, 'lensStatus')}
          </button>
          <button
            type="button"
            className={lensMode === 'health' ? 'active' : ''}
            onClick={() => onChangeLens('health')}
          >
            {t(lang, 'lensHealth')}
          </button>
          <button
            type="button"
            className={lensMode === 'behavior' ? 'active' : ''}
            onClick={() => onChangeLens('behavior')}
          >
            {t(lang, 'lensBehavior')}
          </button>
        </div>
      </div>

      <div className="topbar-right">
        <button type="button" className="btn" onClick={onOpenSearch}>
          <Search size={13} />
          {t(lang, 'searchPlaceholder')}
        </button>

        <button type="button" className="btn" onClick={onOpenRules}>
          <SlidersHorizontal size={13} />
          {t(lang, 'rulesBtn')}
        </button>

        <button type="button" className="btn" onClick={onRescan} disabled={rescanning}>
          <RefreshCw size={13} />
          {rescanning ? t(lang, 'rescanning') : t(lang, 'rescan')}
        </button>

        <div className="dropdown-wrap" ref={exportRef}>
          <button
            type="button"
            className="btn"
            onClick={() => setExportOpen((prev) => !prev)}
          >
            <Download size={13} />
            {t(lang, 'exportBtn')}
          </button>
          {exportOpen && (
            <div className="dropdown-menu">
              <button
                type="button"
                onClick={() => {
                  setExportOpen(false);
                  onExportMd();
                }}
              >
                <FileText size={14} />
                {t(lang, 'exportMd')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setExportOpen(false);
                  onExportHtml();
                }}
              >
                <FileCode2 size={14} />
                {t(lang, 'exportHtml')}
              </button>
              {canExportYaml && (
                <button
                  type="button"
                  disabled={!allowRepoWrite}
                  title={!allowRepoWrite ? t(lang, 'repoWriteDisabledHint') : undefined}
                  style={!allowRepoWrite ? { opacity: 0.5, cursor: 'not-allowed' } : undefined}
                  onClick={() => {
                    if (!allowRepoWrite) return;
                    setExportOpen(false);
                    onExportYaml();
                  }}
                >
                  <FileText size={14} />
                  {t(lang, 'exportYaml')}
                </button>
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          className="btn"
          onClick={onToggleLang}
          title="Switch Language"
        >
          <Globe size={13} />
          {lang === 'ja' ? 'JA' : 'EN'}
        </button>

        <button
          type="button"
          className="btn"
          onClick={onToggleTheme}
          title="Toggle Theme"
          aria-label="Toggle Theme"
        >
          {theme === 'light' ? <Moon size={13} /> : <Sun size={13} />}
        </button>
      </div>
    </header>
  );
}
