import type { FileCategory, LensMode } from '../../shared/types.js';
import { CATEGORY_LABELS, formatBytes, getLensLegend } from '../lib/format.js';
import { t, type Lang } from '../lib/i18n.js';

export type QuickFilter = 'all' | 'pinned' | 'warnings' | FileCategory;

interface HealthSummaryBarProps {
  totalFolders: number;
  totalFiles: number;
  totalBytes: number;
  warningFolders: number;
  activeFilter: QuickFilter;
  onChangeFilter: (filter: QuickFilter) => void;
  lensMode: LensMode;
  lang: Lang;
}

export function HealthSummaryBar({
  totalFolders,
  totalFiles,
  totalBytes,
  warningFolders,
  activeFilter,
  onChangeFilter,
  lensMode,
  lang,
}: HealthSummaryBarProps) {
  const legend = getLensLegend(lensMode, lang);

  return (
    <div className="summary-bar">
      <div className="summary-stats">
        <span className="stat-chip">
          <strong>{totalFolders}</strong> {t(lang, 'folders')}
        </span>
        <span className="stat-chip">·</span>
        <span className="stat-chip">
          <strong>{totalFiles}</strong> {t(lang, 'files')}
        </span>
        <span className="stat-chip">·</span>
        <span className="stat-chip">
          <strong>{formatBytes(totalBytes)}</strong>
        </span>
        <span className="stat-chip">·</span>
        <span className="stat-chip">
          <strong>{warningFolders}</strong> {t(lang, 'warnings')}
        </span>
      </div>

      <div className="summary-filters">
        <button
          type="button"
          className={`pill ${activeFilter === 'all' ? 'active' : ''}`}
          onClick={() => onChangeFilter('all')}
        >
          {t(lang, 'filterAll')}
        </button>
        <button
          type="button"
          className={`pill ${activeFilter === 'pinned' ? 'active' : ''}`}
          onClick={() => onChangeFilter('pinned')}
        >
          {t(lang, 'filterPinned')}
        </button>
        <button
          type="button"
          className={`pill ${activeFilter === 'warnings' ? 'active' : ''}`}
          onClick={() => onChangeFilter('warnings')}
        >
          {t(lang, 'filterWarnings')}
        </button>
        {(['code', 'doc', 'media', 'config'] as FileCategory[]).map((cat) => (
          <button
            key={cat}
            type="button"
            className={`pill ${activeFilter === cat ? 'active' : ''}`}
            onClick={() => onChangeFilter(cat)}
          >
            {CATEGORY_LABELS[cat][lang]}
          </button>
        ))}
      </div>

      <div className="legend">
        {legend.map((item) => (
          <span key={item.label} className="legend-item">
            <span className="legend-dot" style={{ background: item.color }} />
            <span>{item.label}</span>
          </span>
        ))}
      </div>
    </div>
  );
}
