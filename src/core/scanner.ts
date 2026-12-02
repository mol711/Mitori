import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import type { Dirent } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  FileCategory,
  FileEntry,
  FolderMetrics,
  FolderNode,
  RootProject,
  ScanOptions,
  WorkspaceMap,
} from '../shared/types.js';
import { classifyFile, detectMarkers } from './classify.js';
import { resolveSystemBinary } from './exec-safe.js';
import {
  createIgnoreContext,
  isIgnored,
  pushGitignoreIfPresent,
  toPosixRelPath,
  type IgnoreContext,
} from './ignore.js';

const execFileAsync = promisify(execFile);

const MAX_STORED_FILES_PER_FOLDER = 200;
const README_READ_BYTES = 2048;

export interface ScanResult {
  map: WorkspaceMap;
  rootAbsPaths: Record<string, string>;
}

function emptyBreakdown(): Record<FileCategory, number> {
  return {
    code: 0,
    doc: 0,
    media: 0,
    config: 0,
    other: 0,
  };
}

export function makeFolderId(rootId: string, relPath: string): string {
  const clean = toPosixRelPath(relPath);
  return `${rootId}:${clean || '.'}`;
}

function makeWorkspaceId(canonicalRoots: string[]): string {
  const sorted = [...canonicalRoots].sort();
  return createHash('sha256').update(sorted.join('\n')).digest('hex').slice(0, 16);
}

function makeRootId(canonicalRoot: string): string {
  return createHash('sha256').update(canonicalRoot).digest('hex').slice(0, 10);
}

async function extractReadmeMeta(
  dirAbsPath: string,
  entryNames: string[],
): Promise<{ summary?: string; headings?: string[] }> {
  const readmeName = entryNames.find((n) => /^readme(\.md|\.markdown|\.txt)?$/i.test(n));
  if (!readmeName) {
    return {};
  }

  let handle;
  try {
    handle = await open(path.join(dirAbsPath, readmeName), 'r');
    const buf = Buffer.alloc(README_READ_BYTES);
    const { bytesRead } = await handle.read(buf, 0, README_READ_BYTES, 0);
    if (bytesRead <= 0) {
      return {};
    }
    const raw = buf.subarray(0, bytesRead).toString('utf8');
    return parseReadmeExcerpt(raw);
  } catch {
    return {};
  } finally {
    await handle?.close().catch(() => {});
  }
}

export function parseReadmeExcerpt(raw: string): { summary?: string; headings?: string[] } {
  // Strip UTF-8 BOM and YAML frontmatter if present
  let text = raw.replace(/^\uFEFF/, '');
  if (text.startsWith('---\n') || text.startsWith('---\r\n')) {
    const endIdx = text.indexOf('\n---', 3);
    if (endIdx !== -1) {
      text = text.slice(endIdx + 4);
    }
  }

  const lines = text.split(/\r?\n/);
  const headings: string[] = [];
  const paragraphLines: string[] = [];
  let inCodeFence = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith('```') || line.startsWith('~~~')) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence || !line) {
      if (paragraphLines.length > 0 && !line) {
        break;
      }
      continue;
    }

    const headingMatch = /^#{1,3}\s+(.+)$/.exec(line);
    if (headingMatch) {
      const h = stripMarkdownInline(headingMatch[1]);
      if (h && headings.length < 5) {
        headings.push(h);
      }
      continue;
    }

    // Skip badge-only lines, HTML tags, horizontal rules, or blockquotes at top
    if (
      /^(\[?!\[[^\]]*\]\([^)]*\)\]?(\([^)]*\))?\s*)+$/.test(line) ||
      /^(!?\[[^\]]*\]\([^)]*\)\s*)+$/.test(line) ||
      /^<[^>]+>/.test(line) ||
      /^[-*_]{3,}$/.test(line)
    ) {
      continue;
    }

    const cleaned = stripMarkdownInline(line.replace(/^>\s*/, ''));
    if (cleaned) {
      paragraphLines.push(cleaned);
      if (paragraphLines.join(' ').length >= 180) {
        break;
      }
    }
  }

  const joined = paragraphLines.join(' ').replace(/\s+/g, ' ').trim();
  const summary =
    joined.length > 180 ? `${joined.slice(0, 177).trimEnd()}...` : joined || undefined;

  return {
    summary,
    headings: headings.length > 0 ? headings : undefined,
  };
}

function stripMarkdownInline(text: string): string {
  return text
    .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[*_~]{1,3}([^*_~]+)[*_~]{1,3}/g, '$1')
    .replace(/<[^>]+>/g, '')
    .trim();
}

async function collectGitCommits(
  rootAbsPath: string,
): Promise<{ isGitRepo: boolean; folderCommitAt: Map<string, string> }> {
  const folderCommitAt = new Map<string, string>();
  const gitBin = resolveSystemBinary('git');
  if (!gitBin) {
    return { isGitRepo: false, folderCommitAt };
  }
  try {
    const { stdout } = await execFileAsync(
      gitBin,
      [
        '--no-pager',
        '-c',
        'core.quotePath=false',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.pager=cat',
        '-c',
        'protocol.ext.allow=never',
        '-c',
        'diff.external=',
        '-C',
        rootAbsPath,
        'log',
        '--relative',
        '--format=__COMMIT__%cI',
        '--name-only',
        '-n',
        '300',
      ],
      {
        timeout: 5000,
        maxBuffer: 4 * 1024 * 1024,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          GIT_CONFIG_NOSYSTEM: '1',
        },
      },
    );

    let currentCommitAt: string | undefined;
    for (const rawLine of stdout.split(/\r?\n/)) {
      let line = rawLine.trim();
      if (!line) {
        continue;
      }
      if (line.startsWith('__COMMIT__')) {
        currentCommitAt = line.slice('__COMMIT__'.length);
        continue;
      }
      if (!currentCommitAt) {
        continue;
      }
      if (line.startsWith('"') && line.endsWith('"') && line.length >= 2) {
        line = line.slice(1, -1);
      }

      const relFile = toPosixRelPath(line);
      let dir = path.posix.dirname(relFile);
      if (dir === '.') {
        dir = '';
      }

      while (true) {
        const existing = folderCommitAt.get(dir);
        if (!existing || currentCommitAt > existing) {
          folderCommitAt.set(dir, currentCommitAt);
        }
        if (!dir) {
          break;
        }
        const parent = path.posix.dirname(dir);
        dir = parent === '.' ? '' : parent;
      }
    }

    return { isGitRepo: true, folderCommitAt };
  } catch {
    return { isGitRepo: false, folderCommitAt };
  }
}

async function scanDirectory(
  rootId: string,
  rootAbsPath: string,
  relPosix: string,
  depth: number,
  ignoreCtx: IgnoreContext,
  options: ScanOptions,
  gitCommits: Map<string, string>,
): Promise<FolderNode> {
  const dirAbsPath = relPosix ? path.join(rootAbsPath, ...relPosix.split('/')) : rootAbsPath;
  const name = relPosix ? path.posix.basename(relPosix) : path.basename(rootAbsPath) || 'root';
  const nextIgnoreCtx = await pushGitignoreIfPresent(ignoreCtx, dirAbsPath, relPosix);

  let dirEntries: Dirent[];
  try {
    dirEntries = await readdir(dirAbsPath, { withFileTypes: true });
  } catch {
    dirEntries = [];
  }

  const visibleEntryNames: string[] = [];
  const childDirs: Array<{ name: string; relPosix: string }> = [];
  const rawFiles: FileEntry[] = [];
  let ignoredChildCount = 0;
  let directBytes = 0;
  let directFileCount = 0;
  const directBreakdown = emptyBreakdown();
  let newestDirectModifiedMs = 0;

  for (const entry of dirEntries) {
    // Skip symlinks to prevent directory traversal loops
    if (entry.isSymbolicLink()) {
      continue;
    }

    const entryRel = relPosix ? `${relPosix}/${entry.name}` : entry.name;
    const isDir = entry.isDirectory();

    if (!isDir && !entry.isFile()) {
      continue;
    }

    if (isIgnored(nextIgnoreCtx, entryRel, isDir)) {
      ignoredChildCount += 1;
      continue;
    }

    visibleEntryNames.push(entry.name);

    if (isDir) {
      if (depth < options.maxDepth) {
        childDirs.push({ name: entry.name, relPosix: entryRel });
      }
    } else {
      const fileAbs = path.join(dirAbsPath, entry.name);
      try {
        const st = await stat(fileAbs);
        const ext = path.posix.extname(entry.name).toLowerCase();
        const category = classifyFile(entry.name);
        const mtimeIso = st.mtime.toISOString();
        const mtimeMs = st.mtimeMs;
        if (mtimeMs > newestDirectModifiedMs) {
          newestDirectModifiedMs = mtimeMs;
        }
        directFileCount += 1;
        directBytes += st.size;
        directBreakdown[category] += 1;

        rawFiles.push({
          name: entry.name,
          relPath: entryRel,
          ext,
          bytes: st.size,
          category,
          lastModifiedAt: mtimeIso,
        });
      } catch {
        // Ignore unreadable files
      }
    }
  }

  // Sort files by bytes desc and cap stored entries
  rawFiles.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));
  const files = rawFiles.slice(0, MAX_STORED_FILES_PER_FOLDER);

  const markers = detectMarkers(visibleEntryNames);
  const readmeMeta = await extractReadmeMeta(dirAbsPath, visibleEntryNames);

  // Scan children sequentially/in small batches to avoid EMFILE on large trees
  childDirs.sort((a, b) => a.name.localeCompare(b.name));
  const children: FolderNode[] = [];
  for (const child of childDirs) {
    const childNode = await scanDirectory(
      rootId,
      rootAbsPath,
      child.relPosix,
      depth + 1,
      nextIgnoreCtx,
      options,
      gitCommits,
    );
    children.push(childNode);
  }

  if (newestDirectModifiedMs === 0) {
    try {
      const dirStat = await stat(dirAbsPath);
      newestDirectModifiedMs = dirStat.mtimeMs;
    } catch {
      newestDirectModifiedMs = Date.now();
    }
  }

  const metrics: FolderMetrics = {
    fileCount: directFileCount,
    directFileCount,
    totalBytes: directBytes,
    directBytes,
    categoryBreakdown: directBreakdown,
    directCategoryBreakdown: { ...directBreakdown },
    lastModifiedAt: new Date(newestDirectModifiedMs).toISOString(),
    gitLastCommitAt: gitCommits.get(relPosix),
    maxDepth: depth,
    topExtensions: [],
  };

  return {
    id: makeFolderId(rootId, relPosix),
    rootId,
    name,
    relPath: relPosix,
    depth,
    children,
    files,
    metrics,
    inferred: {
      role: 'general',
      markers,
      readmeSummary: readmeMeta.summary,
      readmeHeadings: readmeMeta.headings,
    },
    healthWarnings: [],
    ignoredChildCount,
  };
}

export async function scanWorkspace(
  rootPaths: string[],
  partialOptions: Partial<ScanOptions> = {},
): Promise<ScanResult> {
  const options: ScanOptions = {
    useGitignore: partialOptions.useGitignore ?? true,
    usePresets: partialOptions.usePresets ?? true,
    maxDepth: partialOptions.maxDepth ?? 16,
  };

  const canonicalRoots = Array.from(new Set(rootPaths.map((p) => path.resolve(p))));
  const workspaceId = makeWorkspaceId(canonicalRoots);
  const rootAbsPaths: Record<string, string> = {};
  const roots: RootProject[] = [];

  for (const canonicalRoot of canonicalRoots) {
    const rootId = makeRootId(canonicalRoot);
    rootAbsPaths[rootId] = canonicalRoot;
    const baseName = path.basename(canonicalRoot) || 'root';
    const { isGitRepo, folderCommitAt } = await collectGitCommits(canonicalRoot);
    const ignoreCtx = createIgnoreContext({
      useGitignore: options.useGitignore,
      usePresets: options.usePresets,
    });

    const rootNode = await scanDirectory(
      rootId,
      canonicalRoot,
      '',
      0,
      ignoreCtx,
      options,
      folderCommitAt,
    );

    roots.push({
      id: rootId,
      name: baseName,
      displayPath: baseName,
      isGitRepo,
      totalFiles: rootNode.metrics.fileCount,
      totalBytes: rootNode.metrics.totalBytes,
      rootNode,
    });
  }

  // Disambiguate display names if multiple roots share the same basename
  const nameCounts = new Map<string, number>();
  for (const r of roots) {
    nameCounts.set(r.name, (nameCounts.get(r.name) ?? 0) + 1);
  }
  const seenCounts = new Map<string, number>();
  for (const r of roots) {
    if ((nameCounts.get(r.name) ?? 0) > 1) {
      const idx = (seenCounts.get(r.name) ?? 0) + 1;
      seenCounts.set(r.name, idx);
      r.displayPath = `${r.name} (${idx})`;
    }
  }

  const workspaceName =
    roots.length === 1
      ? roots[0].displayPath
      : `${roots.length} roots (${roots.map((r) => r.name).join(', ')})`;

  return {
    map: {
      id: workspaceId,
      name: workspaceName,
      roots,
      edges: [],
      scannedAt: new Date().toISOString(),
      options,
    },
    rootAbsPaths,
  };
}
