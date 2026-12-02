import type {
  CapabilityTag,
  FileCategory,
  FolderNode,
  FolderRole,
  FolderStatus,
  LensMode,
  SymbolKind,
  SymbolRole,
  SymbolSummary,
} from '../../shared/types.js';
import type { Lang } from './i18n.js';

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatRelativeDate(iso: string | undefined, lang: Lang): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  const days = Math.max(0, Math.floor((Date.now() - ms) / 86400000));
  if (days === 0) return lang === 'ja' ? '今日' : 'Today';
  if (days === 1) return lang === 'ja' ? '1日前' : '1d ago';
  if (days < 30) return lang === 'ja' ? `${days}日前` : `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return lang === 'ja' ? `${months}か月前` : `${months}mo ago`;
  const years = Math.floor(days / 365);
  return lang === 'ja' ? `${years}年前` : `${years}y ago`;
}

export const CATEGORY_COLORS: Record<FileCategory, string> = {
  code: '#2563eb',
  doc: '#16a34a',
  media: '#9333ea',
  config: '#d97706',
  other: '#64748b',
};

export const CATEGORY_LABELS: Record<FileCategory, { ja: string; en: string }> = {
  code: { ja: 'コード', en: 'Code' },
  doc: { ja: '資料', en: 'Docs' },
  media: { ja: '素材', en: 'Media' },
  config: { ja: '設定', en: 'Config' },
  other: { ja: 'その他', en: 'Other' },
};

export const CAPABILITY_COLORS: Record<CapabilityTag, string> = {
  'http-server': '#2563eb',
  'http-client': '#0284c7',
  process: '#dc2626',
  'fs-write': '#d97706',
  'fs-read': '#0d9488',
  'db-storage': '#b45309',
  'ui-state': '#9333ea',
  pure: '#16a34a',
};

export const CAPABILITY_LABELS: Record<CapabilityTag, { ja: string; en: string }> = {
  'fs-read': { ja: 'FS読込', en: 'FS Read' },
  'fs-write': { ja: 'FS書込', en: 'FS Write' },
  'http-server': { ja: 'HTTPサーバ', en: 'HTTP Server' },
  'http-client': { ja: 'HTTP通信', en: 'HTTP Client' },
  process: { ja: '外部プロセス', en: 'Process' },
  'db-storage': { ja: 'DB/保存', en: 'DB/Storage' },
  'ui-state': { ja: 'UI状態', en: 'UI/State' },
  pure: { ja: '純粋ロジック', en: 'Pure' },
};

export const ROLE_LABELS: Record<FolderRole, { ja: string; en: string }> = {
  app: { ja: 'アプリ', en: 'App' },
  source: { ja: 'ソース', en: 'Source' },
  docs: { ja: 'ドキュメント', en: 'Docs' },
  assets: { ja: '素材', en: 'Assets' },
  tests: { ja: 'テスト', en: 'Tests' },
  config: { ja: '設定', en: 'Config' },
  scripts: { ja: 'スクリプト', en: 'Scripts' },
  game: { ja: 'ゲーム/3D', en: 'Game/3D' },
  archive: { ja: 'アーカイブ', en: 'Archive' },
  experimental: { ja: '実験', en: 'Experimental' },
  mixed: { ja: '混在', en: 'Mixed' },
  general: { ja: '一般', en: 'General' },
};

export const STATUS_COLORS: Record<FolderStatus, string> = {
  active: '#16a34a',
  wip: '#2563eb',
  experimental: '#9333ea',
  archive: '#64748b',
  generated: '#d97706',
};

export const STATUS_LABELS: Record<FolderStatus, { ja: string; en: string }> = {
  active: { ja: 'Active', en: 'Active' },
  wip: { ja: 'WIP', en: 'WIP' },
  experimental: { ja: 'Experimental', en: 'Experimental' },
  archive: { ja: 'Archive', en: 'Archive' },
  generated: { ja: 'Generated', en: 'Generated' },
};

export interface LensStyle {
  accent: string;
  tint: string;
  label: string;
}

export function getDominantCategory(node: FolderNode): FileCategory {
  const entries = Object.entries(node.metrics.categoryBreakdown) as Array<[FileCategory, number]>;
  entries.sort((a, b) => b[1] - a[1]);
  return entries[0]?.[1] > 0 ? entries[0][0] : 'other';
}

export function getLensStyle(node: FolderNode, lens: LensMode, lang: Lang): LensStyle {
  if (lens === 'behavior') {
    const caps = node.codeSummary?.capabilities;
    if (!caps || caps.length === 0) {
      return {
        accent: '#94a3b8',
        tint: 'rgba(148, 163, 184, 0.08)',
        label: lang === 'ja' ? '非コード' : 'Non-code',
      };
    }
    const priority: CapabilityTag[] = [
      'process',
      'http-server',
      'fs-write',
      'db-storage',
      'http-client',
      'ui-state',
      'fs-read',
      'pure',
    ];
    const primary = priority.find((p) => caps.includes(p)) ?? caps[0];
    const accent = CAPABILITY_COLORS[primary];
    return {
      accent,
      tint: `${accent}18`,
      label: CAPABILITY_LABELS[primary][lang],
    };
  }

  if (lens === 'health') {
    if (node.healthWarnings.some((w) => w.severity === 'high')) {
      return {
        accent: '#dc2626',
        tint: 'rgba(220, 38, 38, 0.11)',
        label: lang === 'ja' ? '要整理 (高)' : 'Needs cleanup',
      };
    }
    if (node.healthWarnings.some((w) => w.severity === 'warning')) {
      return {
        accent: '#d97706',
        tint: 'rgba(217, 119, 6, 0.11)',
        label: lang === 'ja' ? '注意' : 'Warning',
      };
    }
    if (node.healthWarnings.length > 0) {
      return {
        accent: '#2563eb',
        tint: 'rgba(37, 99, 235, 0.09)',
        label: lang === 'ja' ? 'ヒントあり' : 'Info',
      };
    }
    return {
      accent: '#16a34a',
      tint: 'rgba(22, 163, 74, 0.08)',
      label: lang === 'ja' ? '健全' : 'Healthy',
    };
  }

  if (lens === 'status') {
    const status = node.annotation?.status;
    if (!status) {
      return {
        accent: '#94a3b8',
        tint: 'rgba(148, 163, 184, 0.08)',
        label: lang === 'ja' ? '未設定' : 'Unset',
      };
    }
    const accent = STATUS_COLORS[status];
    return {
      accent,
      tint: `${accent}18`,
      label: STATUS_LABELS[status][lang],
    };
  }

  if (lens === 'freshness') {
    const iso = node.metrics.gitLastCommitAt || node.metrics.lastModifiedAt;
    const days = Math.max(0, (Date.now() - Date.parse(iso)) / 86400000);
    if (days <= 7) {
      return {
        accent: '#16a34a',
        tint: 'rgba(22, 163, 74, 0.12)',
        label: lang === 'ja' ? '7日以内' : '<= 7d',
      };
    }
    if (days <= 30) {
      return {
        accent: '#2563eb',
        tint: 'rgba(37, 99, 235, 0.11)',
        label: lang === 'ja' ? '30日以内' : '<= 30d',
      };
    }
    if (days <= 180) {
      return {
        accent: '#d97706',
        tint: 'rgba(217, 119, 6, 0.10)',
        label: lang === 'ja' ? '半年以内' : '<= 180d',
      };
    }
    return {
      accent: '#dc2626',
      tint: 'rgba(220, 38, 38, 0.10)',
      label: lang === 'ja' ? '180日以上前' : '> 180d',
    };
  }

  const dom = getDominantCategory(node);
  const accent = CATEGORY_COLORS[dom];
  return {
    accent,
    tint: `${accent}17`,
    label: CATEGORY_LABELS[dom][lang],
  };
}

export function getLensLegend(lens: LensMode, lang: Lang): Array<{ color: string; label: string }> {
  if (lens === 'behavior') {
    const tags: CapabilityTag[] = ['http-server', 'process', 'fs-write', 'fs-read', 'ui-state', 'pure'];
    return tags.map((tag) => ({
      color: CAPABILITY_COLORS[tag],
      label: CAPABILITY_LABELS[tag][lang],
    }));
  }
  if (lens === 'type') {
    return (['code', 'doc', 'media', 'config', 'other'] as FileCategory[]).map((c) => ({
      color: CATEGORY_COLORS[c],
      label: CATEGORY_LABELS[c][lang],
    }));
  }
  if (lens === 'freshness') {
    return [
      { color: '#16a34a', label: lang === 'ja' ? '7日以内' : '<= 7d' },
      { color: '#2563eb', label: lang === 'ja' ? '30日以内' : '<= 30d' },
      { color: '#d97706', label: lang === 'ja' ? '180日以内' : '<= 180d' },
      { color: '#dc2626', label: lang === 'ja' ? '180日超' : '> 180d' },
    ];
  }
  if (lens === 'status') {
    return (['active', 'wip', 'experimental', 'archive', 'generated'] as FolderStatus[]).map((s) => ({
      color: STATUS_COLORS[s],
      label: STATUS_LABELS[s][lang],
    }));
  }
  return [
    { color: '#16a34a', label: lang === 'ja' ? '健全' : 'Healthy' },
    { color: '#2563eb', label: lang === 'ja' ? 'ヒント' : 'Info' },
    { color: '#d97706', label: lang === 'ja' ? '注意' : 'Warning' },
    { color: '#dc2626', label: lang === 'ja' ? '要整理' : 'High' },
  ];
}

export const SYMBOL_ROLE_LABELS: Record<SymbolRole, { ja: string; en: string }> = {
  entry: { ja: '起点', en: 'Entry' },
  'ui-component': { ja: 'UI部品', en: 'UI Component' },
  'event-handler': { ja: 'イベント', en: 'Handler' },
  'data-fetch': { ja: '通信/取得', en: 'Fetch' },
  'io-read': { ja: '読込/解析', en: 'Read/Parse' },
  'io-write': { ja: '書込/保存', en: 'Write/Save' },
  'server-route': { ja: 'API応答', en: 'API Route' },
  'process-exec': { ja: '外部実行', en: 'Process' },
  transform: { ja: '変換/計算', en: 'Transform' },
  validate: { ja: '検証/判定', en: 'Validate' },
  query: { ja: '検索/取得', en: 'Query' },
  state: { ja: '状態制御', en: 'State' },
  model: { ja: '型/クラス', en: 'Model/Type' },
  helper: { ja: '補助', en: 'Helper' },
};

export const SYMBOL_ROLE_COLORS: Record<SymbolRole, string> = {
  entry: '#dc2626',
  'ui-component': '#9333ea',
  'event-handler': '#7c3aed',
  'data-fetch': '#0284c7',
  'io-read': '#0d9488',
  'io-write': '#d97706',
  'server-route': '#2563eb',
  'process-exec': '#b91c1c',
  transform: '#059669',
  validate: '#0891b2',
  query: '#4f46e5',
  state: '#a855f7',
  model: '#64748b',
  helper: '#475569',
};

export const SYMBOL_KIND_LABELS: Record<SymbolKind, { ja: string; en: string }> = {
  function: { ja: '関数', en: 'fn' },
  method: { ja: 'メソッド', en: 'method' },
  component: { ja: 'UI部品', en: 'UI' },
  handler: { ja: 'ハンドラ', en: 'handler' },
  class: { ja: 'クラス', en: 'class' },
  type: { ja: '型定義', en: 'type' },
  const: { ja: '定数', en: 'const' },
};

/** Generate a short human-readable role description from static symbol metadata. */
export function describeSymbolRole(sym: SymbolSummary, lang: Lang): string {
  const role: SymbolRole = sym.role ?? 'helper';
  const roleText = SYMBOL_ROLE_LABELS[role][lang];
  const parts: string[] = [];

  if (sym.isAsync) {
    parts.push(lang === 'ja' ? '非同期' : 'Async');
  }
  if (sym.parentName) {
    parts.push(`${sym.parentName} ${lang === 'ja' ? '内' : 'member'}`);
  }
  parts.push(roleText);

  const nonPureCaps = sym.capabilities.filter((c) => c !== 'pure');
  if (nonPureCaps.length > 0) {
    parts.push(nonPureCaps.slice(0, 2).map((c) => CAPABILITY_LABELS[c][lang]).join('・'));
  }

  const head = parts.join(' / ');
  if (sym.calls.length > 0) {
    const preview = sym.calls.slice(0, 3).join(', ');
    const more = sym.calls.length > 3 ? ` +${sym.calls.length - 3}` : '';
    return lang === 'ja'
      ? `${head}（${preview}${more} を呼出）`
      : `${head} (calls ${preview}${more})`;
  }
  if (sym.calledBy && sym.calledBy.length > 0) {
    return lang === 'ja'
      ? `${head}（${sym.calledBy.length}か所から参照）`
      : `${head} (called by ${sym.calledBy.length})`;
  }
  return head;
}
