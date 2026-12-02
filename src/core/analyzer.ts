import { open } from 'node:fs/promises';
import path from 'node:path';
import type {
  AnalysisRules,
  ExtensionStat,
  FileCategory,
  FolderAnnotation,
  FolderCodeSummary,
  FolderNode,
  FolderRole,
  HealthWarning,
  RelationEdge,
  RootProject,
  RuleSource,
  WorkspaceCodeAnalysis,
  WorkspaceMap,
} from '../shared/types.js';
import { analyzeCodebase } from './code/engine.js';
import { toPosixRelPath } from './ignore.js';
import { cloneDefaultRules } from './rules.js';
import { makeFolderId } from './scanner.js';

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const MAX_MD_READ_BYTES = 64 * 1024;
const MAX_MD_FILES_PER_ROOT = 200;

export interface AnalyzeWorkspaceOptions {
  rules?: AnalysisRules;
  ruleSource?: RuleSource;
  nowMs?: number;
  reuseCodeAnalysis?: boolean;
}

interface CompiledRoleRule {
  role: FolderRole;
  regexes: RegExp[];
  markers?: string[];
}

function compileRoleRules(rules: AnalysisRules): CompiledRoleRule[] {
  return rules.roles.map((rule) => {
    const regexes: RegExp[] = [];
    for (const pattern of rule.folderNamePatterns) {
      try {
        regexes.push(new RegExp(pattern, 'i'));
      } catch {
        // ignore invalid regex
      }
    }
    return { role: rule.role, regexes, markers: rule.markers };
  });
}

interface AggregateAccumulator {
  extCounts: Map<string, number>;
}

function mergeExtensionCounts(target: Map<string, number>, source: Map<string, number>): void {
  for (const [ext, count] of source.entries()) {
    target.set(ext, (target.get(ext) ?? 0) + count);
  }
}

function toTopExtensions(extCounts: Map<string, number>): ExtensionStat[] {
  return Array.from(extCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 6)
    .map(([ext, count]) => ({ ext, count }));
}

function inferRole(node: FolderNode, compiledRoles: CompiledRoleRule[]): FolderRole {
  const lower = node.name.toLowerCase();
  const markers = new Set(node.inferred.markers);
  const b = node.metrics.categoryBreakdown;
  const total = node.metrics.fileCount;

  for (const rule of compiledRoles) {
    if (rule.markers && rule.markers.some((m) => markers.has(m))) {
      if (node.depth === 0 || rule.regexes.length === 0) {
        return rule.role;
      }
    }
    if (rule.regexes.some((re) => re.test(lower))) {
      return rule.role;
    }
  }

  if (total > 0) {
    const codeRatio = b.code / total;
    const docRatio = b.doc / total;
    const mediaRatio = b.media / total;
    const configRatio = b.config / total;

    if (codeRatio >= 0.6) return 'source';
    if (docRatio >= 0.6) return 'docs';
    if (mediaRatio >= 0.55) return 'assets';
    if (configRatio >= 0.6) return 'config';

    const activeCats = (['code', 'doc', 'media'] as FileCategory[]).filter(
      (cat) => b[cat] >= 3 && b[cat] / total >= 0.2,
    );
    if (activeCats.length >= 2) {
      return 'mixed';
    }
  }

  return 'general';
}

function computeBaseHealthWarnings(
  node: FolderNode,
  rules: AnalysisRules,
  nowMs: number,
): HealthWarning[] {
  const warnings: HealthWarning[] = [];
  const th = rules.health;

  const directCats: Record<FileCategory, number> = {
    code: 0,
    doc: 0,
    media: 0,
    config: 0,
    other: 0,
  };
  for (const f of node.files) {
    directCats[f.category] += 1;
  }
  const substantialCats = (['code', 'doc', 'media'] as FileCategory[]).filter(
    (c) => directCats[c] >= th.mixedCategoryMinFiles,
  );
  if (substantialCats.length >= 2) {
    warnings.push({
      code: 'mixed-concerns',
      severity: 'warning',
      message: 'Mixed file categories in a single folder',
      detail: substantialCats.map((c) => `${c}: ${directCats[c]}`).join(', '),
    });
  }

  if (node.metrics.directFileCount >= th.crowdedWarningFiles) {
    warnings.push({
      code: 'crowded',
      severity: node.metrics.directFileCount >= th.crowdedHighFiles ? 'high' : 'warning',
      message: `${node.metrics.directFileCount} direct files in one folder`,
    });
  }

  if (node.depth >= th.deepNestingInfo) {
    warnings.push({
      code: 'deep-nesting',
      severity: node.depth >= th.deepNestingHigh ? 'high' : 'info',
      message: `Deeply nested folder (depth ${node.depth})`,
    });
  }

  if (node.metrics.fileCount > 0) {
    const latestIso = node.metrics.gitLastCommitAt ?? node.metrics.lastModifiedAt;
    const latestMs = Date.parse(latestIso);
    if (Number.isFinite(latestMs)) {
      const ageDays = Math.floor((nowMs - latestMs) / MS_PER_DAY);
      if (ageDays >= th.staleInfoDays) {
        warnings.push({
          code: 'stale',
          severity: ageDays >= th.staleWarningDays ? 'warning' : 'info',
          message: `No recent updates for ${ageDays} days`,
        });
      }
    }
  }

  const isLarge =
    node.metrics.fileCount >= th.undocumentedMinFiles ||
    node.metrics.totalBytes >= th.undocumentedMinBytes;
  const hasDoc = Boolean(node.inferred.readmeSummary || node.annotation?.summary);
  if (node.depth <= 2 && isLarge && !hasDoc) {
    warnings.push({
      code: 'undocumented-large',
      severity: 'info',
      message: 'Large folder without a README or summary note',
    });
  }

  return warnings;
}

function analyzeNode(
  node: FolderNode,
  annotations: Record<string, FolderAnnotation>,
  rules: AnalysisRules,
  compiledRoles: CompiledRoleRule[],
  nowMs: number,
): AggregateAccumulator {
  const extCounts = new Map<string, number>();
  for (const file of node.files) {
    const label = file.ext || '(no ext)';
    extCounts.set(label, (extCounts.get(label) ?? 0) + 1);
  }

  let fileCount = node.metrics.directFileCount;
  let totalBytes = node.metrics.directBytes;
  const directBreakdown =
    node.metrics.directCategoryBreakdown ?? node.metrics.categoryBreakdown;
  const breakdown: Record<FileCategory, number> = { ...directBreakdown };
  let newestModified = node.metrics.lastModifiedAt;
  let newestCommit = node.metrics.gitLastCommitAt;
  let maxDepth = node.depth;

  for (const child of node.children) {
    const childAcc = analyzeNode(child, annotations, rules, compiledRoles, nowMs);
    mergeExtensionCounts(extCounts, childAcc.extCounts);
    fileCount += child.metrics.fileCount;
    totalBytes += child.metrics.totalBytes;
    breakdown.code += child.metrics.categoryBreakdown.code;
    breakdown.doc += child.metrics.categoryBreakdown.doc;
    breakdown.media += child.metrics.categoryBreakdown.media;
    breakdown.config += child.metrics.categoryBreakdown.config;
    breakdown.other += child.metrics.categoryBreakdown.other;

    if (child.metrics.lastModifiedAt > newestModified) {
      newestModified = child.metrics.lastModifiedAt;
    }
    if (
      child.metrics.gitLastCommitAt &&
      (!newestCommit || child.metrics.gitLastCommitAt > newestCommit)
    ) {
      newestCommit = child.metrics.gitLastCommitAt;
    }
    if (child.metrics.maxDepth > maxDepth) {
      maxDepth = child.metrics.maxDepth;
    }
  }

  node.metrics = {
    ...node.metrics,
    fileCount,
    totalBytes,
    categoryBreakdown: breakdown,
    lastModifiedAt: newestModified,
    gitLastCommitAt: newestCommit,
    maxDepth,
    topExtensions: toTopExtensions(extCounts),
  };

  const annotation = annotations[node.id];
  if (
    annotation &&
    (annotation.summary || annotation.status || annotation.tags.length > 0 || annotation.pinned)
  ) {
    node.annotation = {
      summary: annotation.summary,
      status: annotation.status,
      tags: [...annotation.tags],
      pinned: annotation.pinned,
    };
  } else {
    node.annotation = undefined;
  }

  node.inferred.role = inferRole(node, compiledRoles);
  node.healthWarnings = computeBaseHealthWarnings(node, rules, nowMs);

  return { extCounts };
}

function attachCodeSummaryAndWarnings(
  node: FolderNode,
  folderSummaries: Record<string, FolderCodeSummary>,
  codeAnalysis: WorkspaceCodeAnalysis,
  rules: AnalysisRules,
): void {
  const summary = folderSummaries[node.id];
  node.codeSummary = summary;

  if (summary) {
    if (summary.circularWith.length > 0) {
      node.healthWarnings.push({
        code: 'circular-dependency',
        severity: 'high',
        message: 'Circular dependency detected between folders',
        detail: `${summary.circularWith.length} coupled peer(s)`,
      });
    }

    if (summary.fanIn >= rules.health.highCouplingFanIn || summary.fanOut >= rules.health.highCouplingFanOut) {
      node.healthWarnings.push({
        code: 'high-coupling',
        severity: 'warning',
        message: `High folder coupling (fan-in ${summary.fanIn}, fan-out ${summary.fanOut})`,
      });
    }

    const directOrphans = Object.values(codeAnalysis.files)
      .filter((f) => f.folderId === node.id && f.isOrphan)
      .map((f) => path.posix.basename(f.fileRelPath));
    if (directOrphans.length > 0) {
      node.healthWarnings.push({
        code: 'orphan-files',
        severity: 'info',
        message: `${directOrphans.length} unreferenced code file(s) in folder`,
        detail: directOrphans.slice(0, 5).join(', '),
      });
    }
  }

  for (const child of node.children) {
    attachCodeSummaryAndWarnings(child, folderSummaries, codeAnalysis, rules);
  }
}

function collectFolderIndex(root: RootProject): Set<string> {
  const relSet = new Set<string>();
  const stack: FolderNode[] = [root.rootNode];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    relSet.add(cur.relPath);
    for (const child of cur.children) {
      stack.push(child);
    }
  }
  return relSet;
}

function collectMarkdownFiles(
  node: FolderNode,
  out: Array<{ folderRel: string; fileRel: string }>,
): void {
  for (const file of node.files) {
    if (file.ext === '.md' || file.ext === '.markdown') {
      out.push({ folderRel: node.relPath, fileRel: file.relPath });
    }
  }
  for (const child of node.children) {
    collectMarkdownFiles(child, out);
  }
}

async function readBoundedText(fileAbsPath: string): Promise<string> {
  let handle;
  try {
    handle = await open(fileAbsPath, 'r');
    const buf = Buffer.alloc(MAX_MD_READ_BYTES);
    const { bytesRead } = await handle.read(buf, 0, MAX_MD_READ_BYTES, 0);
    return buf.subarray(0, bytesRead).toString('utf8');
  } catch {
    return '';
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function extractMarkdownEdges(
  root: RootProject,
  rootAbsPath: string,
): Promise<RelationEdge[]> {
  const folderSet = collectFolderIndex(root);
  const mdFiles: Array<{ folderRel: string; fileRel: string }> = [];
  collectMarkdownFiles(root.rootNode, mdFiles);

  const edgeCounts = new Map<string, { fromId: string; toId: string; count: number }>();
  const linkRegex = /(?<!!)\[[^\]]*\]\(([^)]+)\)/g;

  for (const entry of mdFiles.slice(0, MAX_MD_FILES_PER_ROOT)) {
    const absFile = path.join(rootAbsPath, ...entry.fileRel.split('/'));
    const text = await readBoundedText(absFile);
    if (!text) continue;

    let match: RegExpExecArray | null;
    linkRegex.lastIndex = 0;
    while ((match = linkRegex.exec(text)) !== null) {
      let rawTarget = match[1].trim();
      if (!rawTarget || rawTarget.startsWith('#')) continue;
      if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawTarget)) continue;
      rawTarget = rawTarget.split(/\s+/)[0].split('#')[0].split('?')[0];
      if (!rawTarget) continue;
      try {
        rawTarget = decodeURIComponent(rawTarget);
      } catch {
        // Keep raw target
      }

      const resolvedPosix = rawTarget.startsWith('/')
        ? toPosixRelPath(rawTarget)
        : toPosixRelPath(path.posix.normalize(path.posix.join(entry.folderRel || '.', rawTarget)));

      if (resolvedPosix.startsWith('..')) continue;

      let targetFolderRel: string | undefined;
      if (folderSet.has(resolvedPosix)) {
        targetFolderRel = resolvedPosix;
      } else {
        const parentRel = path.posix.dirname(resolvedPosix);
        const normalizedParent = parentRel === '.' ? '' : parentRel;
        if (folderSet.has(normalizedParent)) {
          targetFolderRel = normalizedParent;
        }
      }

      if (targetFolderRel === undefined || targetFolderRel === entry.folderRel) continue;

      const fromId = makeFolderId(root.id, entry.folderRel);
      const toId = makeFolderId(root.id, targetFolderRel);
      const key = `${fromId}->${toId}`;
      const existing = edgeCounts.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        edgeCounts.set(key, { fromId, toId, count: 1 });
      }
    }
  }

  return Array.from(edgeCounts.values()).map((e) => ({
    fromId: e.fromId,
    toId: e.toId,
    kind: 'markdown-link',
    count: e.count,
  }));
}

export async function analyzeWorkspace(
  map: WorkspaceMap,
  rootAbsPaths: Record<string, string>,
  annotations: Record<string, FolderAnnotation>,
  optionsOrNowMs: AnalyzeWorkspaceOptions | number = {},
): Promise<WorkspaceMap> {
  const opts: AnalyzeWorkspaceOptions =
    typeof optionsOrNowMs === 'number' ? { nowMs: optionsOrNowMs } : optionsOrNowMs;
  const rules = opts.rules ?? cloneDefaultRules();
  const ruleSource = opts.ruleSource ?? 'default';
  const nowMs = opts.nowMs ?? Date.now();
  const compiledRoles = compileRoleRules(rules);

  // Clone roots so concurrent readers never observe half-mutated nodes
  const clonedRoots = structuredClone(map.roots);
  const workingMap: WorkspaceMap = {
    ...map,
    roots: clonedRoots,
  };

  for (const root of workingMap.roots) {
    analyzeNode(root.rootNode, annotations, rules, compiledRoles, nowMs);
    root.totalFiles = root.rootNode.metrics.fileCount;
    root.totalBytes = root.rootNode.metrics.totalBytes;
  }

  if (opts.reuseCodeAnalysis && map.codeAnalysis) {
    const existingSummaries: Record<string, FolderCodeSummary> = {};
    const collectSummaries = (n: FolderNode) => {
      if (n.codeSummary) existingSummaries[n.id] = n.codeSummary;
      for (const c of n.children) collectSummaries(c);
    };
    for (const r of workingMap.roots) {
      collectSummaries(r.rootNode);
      attachCodeSummaryAndWarnings(r.rootNode, existingSummaries, map.codeAnalysis, rules);
    }
    return {
      ...workingMap,
      edges: [...map.edges],
      codeAnalysis: map.codeAnalysis,
    };
  }

  const mdEdges: RelationEdge[] = [];
  for (const root of workingMap.roots) {
    const abs = rootAbsPaths[root.id];
    if (abs) {
      const edges = await extractMarkdownEdges(root, abs);
      mdEdges.push(...edges);
    }
  }

  const { codeAnalysis, codeEdges, folderSummaries } = await analyzeCodebase(
    workingMap,
    rootAbsPaths,
    rules,
    ruleSource,
  );

  for (const root of workingMap.roots) {
    attachCodeSummaryAndWarnings(root.rootNode, folderSummaries, codeAnalysis, rules);
  }

  return {
    ...workingMap,
    edges: [...mdEdges, ...codeEdges],
    codeAnalysis,
  };
}
