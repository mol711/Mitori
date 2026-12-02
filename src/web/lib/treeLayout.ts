import type {
  FileCodeAnalysis,
  FileEntry,
  FolderNode,
  RootProject,
  SymbolSummary,
} from '../../shared/types.js';

export const TREE_NODE_W = 192;
export const TREE_NODE_H = 64;
export const TREE_FILE_W = 168;
export const TREE_FILE_H = 28;
export const TREE_COL_GAP = 36;
export const TREE_ROW_GAP = 10;
export const TREE_ROOT_GAP = 28;
export const TREE_PADDING = 28;
const MAX_FILES_PER_FOLDER = 30;

export interface PositionedTreeNode {
  id: string;
  kind: 'folder' | 'file';
  x: number;
  y: number;
  w: number;
  h: number;
  depth: number;
  folder: FolderNode;
  file?: FileEntry;
  hasChildren: boolean;
  isExpanded: boolean;
  childCount: number;
  extraFilesCount?: number;
  depthCappedCount?: number;
}

export interface TreeConnector {
  id: string;
  fromId: string;
  toId: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  kind: 'folder' | 'file';
}

export interface TreeLayoutResult {
  nodes: PositionedTreeNode[];
  connectors: TreeConnector[];
  width: number;
  height: number;
}

export function getInitialExpandedIds(roots: RootProject[]): Set<string> {
  const expanded = new Set<string>();
  let visibleCount = roots.length;

  for (const r of roots) {
    expanded.add(r.rootNode.id);
    visibleCount += r.rootNode.children.length;
  }

  if (visibleCount <= 45) {
    const depth1Candidates: FolderNode[] = [];
    for (const r of roots) {
      for (const child of r.rootNode.children) {
        if (child.children.length > 0) {
          depth1Candidates.push(child);
        }
      }
    }
    let projected = visibleCount;
    for (const c of depth1Candidates) {
      if (projected + c.children.length <= 45) {
        expanded.add(c.id);
        projected += c.children.length;
      }
    }
  }

  return expanded;
}

export function getAncestorFolderIds(roots: RootProject[], targetId: string): string[] {
  const walk = (node: FolderNode, ancestors: string[]): string[] | null => {
    if (node.id === targetId) return ancestors;
    const next = [...ancestors, node.id];
    for (const child of node.children) {
      const found = walk(child, next);
      if (found) return found;
    }
    return null;
  };
  for (const r of roots) {
    const found = walk(r.rootNode, []);
    if (found) return found;
  }
  return [];
}

export function findFolderById(
  roots: RootProject[],
  targetId: string,
): { root: RootProject; node: FolderNode; path: FolderNode[] } | null {
  const walk = (
    node: FolderNode,
    acc: FolderNode[],
  ): { node: FolderNode; path: FolderNode[] } | null => {
    const next = [...acc, node];
    if (node.id === targetId) {
      return { node, path: next };
    }
    for (const child of node.children) {
      const found = walk(child, next);
      if (found) return found;
    }
    return null;
  };
  for (const r of roots) {
    const found = walk(r.rootNode, []);
    if (found) {
      return { root: r, node: found.node, path: found.path };
    }
  }
  return null;
}

export function scopeRootsToAnchor(
  roots: RootProject[],
  anchorId: string | null,
): { scopedRoots: RootProject[]; anchorPath: FolderNode[]; anchorNode: FolderNode | null } {
  if (!anchorId) {
    return { scopedRoots: roots, anchorPath: [], anchorNode: null };
  }
  const found = findFolderById(roots, anchorId);
  if (!found) {
    return { scopedRoots: roots, anchorPath: [], anchorNode: null };
  }
  return {
    scopedRoots: [{ ...found.root, rootNode: found.node }],
    anchorPath: found.path,
    anchorNode: found.node,
  };
}

export function collectFolderIdsUpToDepth(
  roots: RootProject[],
  maxDepth: number,
): Set<string> {
  const out = new Set<string>();
  const walk = (node: FolderNode, relDepth: number) => {
    if (relDepth < maxDepth && node.children.length > 0) {
      out.add(node.id);
    }
    if (relDepth + 1 < maxDepth) {
      for (const child of node.children) {
        walk(child, relDepth + 1);
      }
    }
  };
  for (const r of roots) {
    walk(r.rootNode, 0);
  }
  return out;
}

interface InternalTreeItem {
  id: string;
  kind: 'folder' | 'file';
  w: number;
  h: number;
  depth: number;
  folder: FolderNode;
  file?: FileEntry;
  hasChildren: boolean;
  isExpanded: boolean;
  childCount: number;
  extraFilesCount?: number;
  depthCappedCount?: number;
  children: InternalTreeItem[];
  subtreeHeight: number;
}

function buildFilteredBranch(
  folder: FolderNode,
  depth: number,
  expandedIds: Set<string>,
  showFiles: boolean,
  filteredIds: Set<string> | null,
  maxDepth?: number | null,
): InternalTreeItem | null {
  if (maxDepth != null && depth > maxDepth) {
    return null;
  }

  const atDepthCap = maxDepth != null && depth >= maxDepth;
  const visibleFolderChildren: InternalTreeItem[] = [];
  let hasMatchingDescendant = false;

  if (!atDepthCap) {
    for (const child of folder.children) {
      const childBranch = buildFilteredBranch(
        child,
        depth + 1,
        expandedIds,
        showFiles,
        filteredIds,
        maxDepth,
      );
      if (childBranch) {
        hasMatchingDescendant = true;
        visibleFolderChildren.push(childBranch);
      }
    }
  }

  if (filteredIds && !filteredIds.has(folder.id) && !hasMatchingDescendant) {
    return null;
  }

  const fileItems: InternalTreeItem[] = [];
  const totalDirectFiles = folder.files.length;
  const shownFiles = showFiles ? folder.files.slice(0, MAX_FILES_PER_FOLDER) : [];
  const extraFiles = showFiles && totalDirectFiles > MAX_FILES_PER_FOLDER
    ? totalDirectFiles - MAX_FILES_PER_FOLDER
    : 0;

  const hasExpandableChildren =
    folder.children.length > 0 || (showFiles && folder.files.length > 0);
  const canShowAnyChildAtCap = !atDepthCap
    ? hasExpandableChildren
    : showFiles && folder.files.length > 0;
  const isExpanded =
    canShowAnyChildAtCap &&
    (expandedIds.has(folder.id) || (Boolean(filteredIds) && hasMatchingDescendant));
  const depthCappedCount =
    atDepthCap && folder.children.length > 0 ? folder.children.length : undefined;

  const children: InternalTreeItem[] = [];
  if (isExpanded) {
    children.push(...visibleFolderChildren);
    if (showFiles) {
      for (const file of shownFiles) {
        fileItems.push({
          id: `file:${folder.rootId}:${file.relPath}`,
          kind: 'file',
          w: TREE_FILE_W,
          h: TREE_FILE_H,
          depth: depth + 1,
          folder,
          file,
          hasChildren: false,
          isExpanded: false,
          childCount: 0,
          children: [],
          subtreeHeight: TREE_FILE_H,
        });
      }
      if (extraFiles > 0) {
        fileItems.push({
          id: `file-more:${folder.id}`,
          kind: 'file',
          w: TREE_FILE_W,
          h: TREE_FILE_H,
          depth: depth + 1,
          folder,
          hasChildren: false,
          isExpanded: false,
          childCount: 0,
          extraFilesCount: extraFiles,
          children: [],
          subtreeHeight: TREE_FILE_H,
        });
      }
      children.push(...fileItems);
    }
  }

  const childrenTotalH =
    children.length > 0
      ? children.reduce((sum, c) => sum + c.subtreeHeight, 0) +
        TREE_ROW_GAP * (children.length - 1)
      : 0;
  const subtreeHeight = Math.max(TREE_NODE_H, childrenTotalH);

  return {
    id: folder.id,
    kind: 'folder',
    w: TREE_NODE_W,
    h: TREE_NODE_H,
    depth,
    folder,
    hasChildren: hasExpandableChildren,
    isExpanded,
    childCount: folder.children.length + (showFiles ? folder.files.length : 0),
    depthCappedCount,
    children,
    subtreeHeight,
  };
}

export function computeTreeLayout(options: {
  roots: RootProject[];
  expandedIds: Set<string>;
  showFiles: boolean;
  filteredIds: Set<string> | null;
  maxDepth?: number | null;
}): TreeLayoutResult {
  const rootTrees: InternalTreeItem[] = [];
  for (const r of options.roots) {
    const built = buildFilteredBranch(
      r.rootNode,
      0,
      options.expandedIds,
      options.showFiles,
      options.filteredIds,
      options.maxDepth,
    );
    if (built) {
      rootTrees.push(built);
    }
  }

  const nodes: PositionedTreeNode[] = [];
  const connectors: TreeConnector[] = [];
  let maxRight = 0;
  let maxBottom = 0;

  const placeItem = (
    item: InternalTreeItem,
    bandTop: number,
    parentNode?: PositionedTreeNode,
  ) => {
    const x = TREE_PADDING + item.depth * (TREE_NODE_W + TREE_COL_GAP);
    const y = bandTop + (item.subtreeHeight - item.h) / 2;

    const positioned: PositionedTreeNode = {
      id: item.id,
      kind: item.kind,
      x,
      y,
      w: item.w,
      h: item.h,
      depth: item.depth,
      folder: item.folder,
      file: item.file,
      hasChildren: item.hasChildren,
      isExpanded: item.isExpanded,
      childCount: item.childCount,
      extraFilesCount: item.extraFilesCount,
      depthCappedCount: item.depthCappedCount,
    };
    nodes.push(positioned);

    if (x + item.w > maxRight) maxRight = x + item.w;
    if (y + item.h > maxBottom) maxBottom = y + item.h;

    if (parentNode) {
      connectors.push({
        id: `${parentNode.id}->${positioned.id}`,
        fromId: parentNode.id,
        toId: positioned.id,
        x1: parentNode.x + parentNode.w,
        y1: parentNode.y + parentNode.h / 2,
        x2: positioned.x,
        y2: positioned.y + positioned.h / 2,
        kind: item.kind,
      });
    }

    if (item.children.length > 0) {
      const childrenTotalH =
        item.children.reduce((sum, c) => sum + c.subtreeHeight, 0) +
        TREE_ROW_GAP * (item.children.length - 1);
      let childTop = bandTop + Math.max(0, (item.subtreeHeight - childrenTotalH) / 2);
      for (const child of item.children) {
        placeItem(child, childTop, positioned);
        childTop += child.subtreeHeight + TREE_ROW_GAP;
      }
    }
  };

  let curY = TREE_PADDING;
  rootTrees.forEach((rootItem, idx) => {
    if (idx > 0) {
      curY += TREE_ROOT_GAP;
    }
    placeItem(rootItem, curY);
    curY += rootItem.subtreeHeight;
  });

  return {
    nodes,
    connectors,
    width: Math.max(640, maxRight + TREE_PADDING),
    height: Math.max(400, maxBottom + TREE_PADDING),
  };
}

const MAX_SYMBOLS_PER_FILE = 40;

export interface VerticalTreeRow {
  id: string;
  kind: 'folder' | 'file' | 'symbol';
  depth: number;
  folder: FolderNode;
  file?: FileEntry;
  fileKey?: string;
  fileCode?: FileCodeAnalysis;
  symbol?: SymbolSummary;
  hasChildren: boolean;
  isExpanded: boolean;
  childCount: number;
  extraFilesCount?: number;
  extraSymbolsCount?: number;
  depthCappedCount?: number;
  /** Length === depth; entry k is true when ancestor at depth k has a following sibling. */
  ancestorHasNext: boolean[];
  /** True when this row is the last visible sibling in its parent list. */
  isLast: boolean;
}

function selectTreeSymbols(symbols: SymbolSummary[]): SymbolSummary[] {
  const callable = symbols.filter(
    (s) =>
      s.kind === 'function' ||
      s.kind === 'method' ||
      s.kind === 'component' ||
      s.kind === 'handler' ||
      s.kind === 'class',
  );
  const secondary = symbols.filter((s) => s.kind === 'type' || s.kind === 'const');
  return [...callable, ...secondary];
}

/** Flatten visible folders, files, and optional functions into depth-first indented rows. */
export function flattenVerticalTree(options: {
  roots: RootProject[];
  expandedIds: Set<string>;
  showFiles: boolean;
  filteredIds: Set<string> | null;
  maxDepth?: number | null;
  fileCodeMap?: Record<string, FileCodeAnalysis>;
  expandedFileKeys?: Set<string>;
  collapsedFileKeys?: Set<string>;
  expandAllFiles?: boolean;
}): VerticalTreeRow[] {
  const rootTrees: InternalTreeItem[] = [];
  for (const r of options.roots) {
    const built = buildFilteredBranch(
      r.rootNode,
      0,
      options.expandedIds,
      options.showFiles,
      options.filteredIds,
      options.maxDepth,
    );
    if (built) {
      rootTrees.push(built);
    }
  }

  const rows: VerticalTreeRow[] = [];
  const visit = (
    item: InternalTreeItem,
    ancestorHasNext: boolean[],
    isLast: boolean,
  ) => {
    if (item.kind === 'file' && item.file) {
      const fileKey = `${item.folder.rootId}::${item.file.relPath}`;
      const fileCode = options.fileCodeMap?.[fileKey];
      const orderedSymbols = fileCode ? selectTreeSymbols(fileCode.symbols) : [];
      const visibleSymbols = orderedSymbols.slice(0, MAX_SYMBOLS_PER_FILE);
      const extraSymbolsCount = Math.max(0, orderedSymbols.length - visibleSymbols.length);
      const hasSymChildren = visibleSymbols.length > 0;
      const isFileExpanded =
        hasSymChildren &&
        (options.expandAllFiles
          ? !options.collapsedFileKeys?.has(fileKey)
          : Boolean(options.expandedFileKeys?.has(fileKey)));

      rows.push({
        id: item.id,
        kind: 'file',
        depth: item.depth,
        folder: item.folder,
        file: item.file,
        fileKey,
        fileCode,
        hasChildren: hasSymChildren,
        isExpanded: isFileExpanded,
        childCount: orderedSymbols.length,
        ancestorHasNext,
        isLast,
      });

      if (isFileExpanded) {
        const symAncestors = [...ancestorHasNext, !isLast];
        visibleSymbols.forEach((sym, idx) => {
          const qualifier = sym.parentName ? `${sym.parentName}.${sym.name}` : sym.name;
          rows.push({
            id: `sym:${fileKey}:${qualifier}:${sym.line}`,
            kind: 'symbol',
            depth: item.depth + 1,
            folder: item.folder,
            file: item.file,
            fileKey,
            fileCode,
            symbol: sym,
            hasChildren: false,
            isExpanded: false,
            childCount: sym.calls.length,
            ancestorHasNext: symAncestors,
            isLast: extraSymbolsCount === 0 && idx === visibleSymbols.length - 1,
          });
        });
        if (extraSymbolsCount > 0) {
          rows.push({
            id: `sym-more:${fileKey}`,
            kind: 'symbol',
            depth: item.depth + 1,
            folder: item.folder,
            file: item.file,
            fileKey,
            fileCode,
            hasChildren: false,
            isExpanded: false,
            childCount: 0,
            extraSymbolsCount,
            ancestorHasNext: symAncestors,
            isLast: true,
          });
        }
      }
      return;
    }

    rows.push({
      id: item.id,
      kind: item.kind,
      depth: item.depth,
      folder: item.folder,
      file: item.file,
      hasChildren: item.hasChildren,
      isExpanded: item.isExpanded,
      childCount: item.childCount,
      extraFilesCount: item.extraFilesCount,
      depthCappedCount: item.depthCappedCount,
      ancestorHasNext,
      isLast,
    });

    if (item.children.length > 0) {
      const nextAncestors = [...ancestorHasNext, !isLast];
      item.children.forEach((child, idx) => {
        visit(child, nextAncestors, idx === item.children.length - 1);
      });
    }
  };

  rootTrees.forEach((rootItem, idx) => {
    visit(rootItem, [], idx === rootTrees.length - 1);
  });

  return rows;
}
