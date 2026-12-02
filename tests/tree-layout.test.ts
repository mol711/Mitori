import { describe, expect, it } from 'vitest';
import type { FileCodeAnalysis, FolderNode, RootProject } from '../src/shared/types.js';
import {
  collectFolderIdsUpToDepth,
  computeTreeLayout,
  findFolderById,
  flattenVerticalTree,
  getAncestorFolderIds,
  getInitialExpandedIds,
  scopeRootsToAnchor,
} from '../src/web/lib/treeLayout.js';

function makeFolder(
  rootId: string,
  name: string,
  relPath: string,
  depth: number,
  children: FolderNode[] = [],
  fileNames: string[] = [],
): FolderNode {
  return {
    id: `${rootId}:${relPath || '.'}`,
    rootId,
    name,
    relPath,
    depth,
    children,
    files: fileNames.map((fn) => ({
      name: fn,
      relPath: relPath ? `${relPath}/${fn}` : fn,
      ext: '.ts',
      bytes: 120,
      category: 'code',
      lastModifiedAt: '2026-12-01T00:00:00.000Z',
    })),
    metrics: {
      fileCount: fileNames.length,
      directFileCount: fileNames.length,
      totalBytes: fileNames.length * 120,
      directBytes: fileNames.length * 120,
      categoryBreakdown: { code: fileNames.length, doc: 0, media: 0, config: 0, other: 0 },
      lastModifiedAt: '2026-12-01T00:00:00.000Z',
      maxDepth: depth,
      topExtensions: [],
    },
    inferred: { role: 'source', markers: [] },
    healthWarnings: [],
    ignoredChildCount: 0,
  };
}

function makeSampleRoots(): RootProject[] {
  const leafA1 = makeFolder('r1', 'leafA1', 'src/a/leaf1', 3, [], ['a1.ts']);
  const leafA2 = makeFolder('r1', 'leafA2', 'src/a/leaf2', 3, [], ['a2.ts']);
  const branchA = makeFolder('r1', 'a', 'src/a', 2, [leafA1, leafA2], ['index.ts']);
  const branchB = makeFolder('r1', 'b', 'src/b', 2, [], ['b.ts']);
  const src = makeFolder('r1', 'src', 'src', 1, [branchA, branchB]);
  const docs = makeFolder('r1', 'docs', 'docs', 1, [], ['guide.md']);
  const root1 = makeFolder('r1', 'app', '', 0, [src, docs]);

  const root2 = makeFolder('r2', 'shared', '', 0, [
    makeFolder('r2', 'types', 'types', 1, [], ['index.ts']),
  ]);

  return [
    {
      id: 'r1',
      name: 'app',
      displayPath: 'app',
      isGitRepo: true,
      totalFiles: 5,
      totalBytes: 600,
      rootNode: root1,
    },
    {
      id: 'r2',
      name: 'shared',
      displayPath: 'shared',
      isGitRepo: false,
      totalFiles: 1,
      totalBytes: 120,
      rootNode: root2,
    },
  ];
}

describe('treeLayout', () => {
  it('computes initial expanded IDs, ancestor chains, and depth presets', () => {
    const roots = makeSampleRoots();
    const initial = getInitialExpandedIds(roots);
    expect(initial.has('r1:.')).toBe(true);
    expect(initial.has('r2:.')).toBe(true);
    expect(initial.has('r1:src')).toBe(true);

    expect(getAncestorFolderIds(roots, 'r1:src/a/leaf1')).toEqual([
      'r1:.',
      'r1:src',
      'r1:src/a',
    ]);

    const depth1 = collectFolderIdsUpToDepth(roots, 1);
    expect(depth1.has('r1:.')).toBe(true);
    expect(depth1.has('r1:src')).toBe(false);
  });

  it('lays out expanded multi-root trees with zero overlapping nodes', () => {
    const roots = makeSampleRoots();
    const expanded = collectFolderIdsUpToDepth(roots, 10);
    const layout = computeTreeLayout({
      roots,
      expandedIds: expanded,
      showFiles: true,
      filteredIds: null,
    });

    expect(layout.nodes.length).toBeGreaterThan(8);
    expect(layout.connectors.length).toBe(layout.nodes.length - 2); // 2 roots

    // Verify zero pairwise bounding-box overlap
    for (let i = 0; i < layout.nodes.length; i++) {
      const a = layout.nodes[i];
      for (let j = i + 1; j < layout.nodes.length; j++) {
        const b = layout.nodes[j];
        const overlapsX = a.x < b.x + b.w && a.x + a.w > b.x;
        const overlapsY = a.y < b.y + b.h && a.y + a.h > b.y;
        expect(overlapsX && overlapsY).toBe(false);
      }
    }
  });

  it('auto-expands ancestor paths when filteredIds targets a deep leaf', () => {
    const roots = makeSampleRoots();
    const layout = computeTreeLayout({
      roots,
      expandedIds: new Set(['r1:.']),
      showFiles: false,
      filteredIds: new Set(['r1:src/a/leaf2']),
    });

    const ids = layout.nodes.map((n) => n.id);
    expect(ids).toContain('r1:.');
    expect(ids).toContain('r1:src');
    expect(ids).toContain('r1:src/a');
    expect(ids).toContain('r1:src/a/leaf2');
    expect(ids).not.toContain('r1:docs');
    expect(ids).not.toContain('r2:.');
  });

  it('flattenVerticalTree preserves depth-first order and guide connector flags', () => {
    const roots = makeSampleRoots();
    const expanded = collectFolderIdsUpToDepth(roots, 64);
    const rows = flattenVerticalTree({
      roots,
      expandedIds: expanded,
      showFiles: false,
      filteredIds: null,
    });

    expect(rows.map((r) => r.id)).toEqual([
      'r1:.',
      'r1:src',
      'r1:src/a',
      'r1:src/a/leaf1',
      'r1:src/a/leaf2',
      'r1:src/b',
      'r1:docs',
      'r2:.',
      'r2:types',
    ]);

    const r1Src = rows.find((r) => r.id === 'r1:src');
    expect(r1Src?.isLast).toBe(false); // followed by r1:docs
    expect(r1Src?.ancestorHasNext).toEqual([true]); // r1 has sibling r2

    const r1SrcA = rows.find((r) => r.id === 'r1:src/a');
    expect(r1SrcA?.isLast).toBe(false); // followed by r1:src/b
    expect(r1SrcA?.ancestorHasNext).toEqual([true, true]); // r1 has r2, src has docs

    const r1Leaf2 = rows.find((r) => r.id === 'r1:src/a/leaf2');
    expect(r1Leaf2?.isLast).toBe(true);
    expect(r1Leaf2?.ancestorHasNext).toEqual([true, true, true]);

    const r1Docs = rows.find((r) => r.id === 'r1:docs');
    expect(r1Docs?.isLast).toBe(true);

    const r2Root = rows.find((r) => r.id === 'r2:.');
    expect(r2Root?.isLast).toBe(true);
    expect(r2Root?.ancestorHasNext).toEqual([]);

    const r2Types = rows.find((r) => r.id === 'r2:types');
    expect(r2Types?.isLast).toBe(true);
    expect(r2Types?.ancestorHasNext).toEqual([false]);
  });

  it('flattenVerticalTree includes files and auto-expands filtered deep matches', () => {
    const roots = makeSampleRoots();
    const rows = flattenVerticalTree({
      roots,
      expandedIds: new Set(), // empty, yet filter must auto-expand ancestors down to r1:src/a/leaf2
      showFiles: true,
      filteredIds: new Set(['r1:src/a/leaf2']),
    });

    expect(rows.map((r) => r.id)).toEqual([
      'r1:.',
      'r1:src',
      'r1:src/a',
      'r1:src/a/leaf2',
      'file:r1:src/a/index.ts',
    ]);
    const fileRow = rows[rows.length - 1];
    expect(fileRow.kind).toBe('file');
    expect(fileRow.depth).toBe(3);
    expect(fileRow.isLast).toBe(true);
    // Single visible root (r2 filtered out) and single visible branch at each depth
    expect(fileRow.ancestorHasNext).toEqual([false, false, false]);
  });

  it('flattenVerticalTree emits symbol child rows under expanded files with exact guide flags', () => {
    const roots = makeSampleRoots();
    const expanded = new Set(['r1:.', 'r1:src', 'r1:src/a']);
    const fileCodeMap: Record<string, FileCodeAnalysis> = {
      'r1::src/a/index.ts': {
        fileKey: 'r1::src/a/index.ts',
        rootId: 'r1',
        folderId: 'r1:src/a',
        fileRelPath: 'src/a/index.ts',
        language: 'TypeScript',
        analyzerId: 'typescript',
        imports: [],
        exports: ['buildMap', 'MyType'],
        symbols: [
          {
            name: 'MyType',
            kind: 'type',
            exported: true,
            calls: [],
            capabilities: [],
            line: 2,
            role: 'model',
          },
          {
            name: 'buildMap',
            kind: 'function',
            exported: true,
            calls: ['scanRoot'],
            capabilities: ['pure'],
            line: 6,
            endLine: 15,
            role: 'transform',
          },
        ],
        capabilities: ['pure'],
        endpoints: [],
        apiCalls: [],
        isEntryPoint: false,
        entryKinds: [],
        isOrphan: false,
        fanIn: 1,
        fanOut: 0,
      },
    };

    const rows = flattenVerticalTree({
      roots,
      expandedIds: expanded,
      showFiles: true,
      filteredIds: null,
      fileCodeMap,
      expandedFileKeys: new Set(['r1::src/a/index.ts']),
    });

    const symRows = rows.filter((r) => r.kind === 'symbol');
    // Callable functions are prioritized before type definitions
    expect(symRows.map((r) => r.symbol?.name)).toEqual(['buildMap', 'MyType']);
    expect(symRows[0].depth).toBe(4);
    expect(symRows[0].isLast).toBe(false);
    expect(symRows[1].isLast).toBe(true);
    // File row is last under r1:src/a, so its guide column at depth 3 has no vertical continuation
    expect(symRows[0].ancestorHasNext).toEqual([true, true, true, false]);
  });

  it('findFolderById and scopeRootsToAnchor re-root subtrees cleanly with full anchorPath', () => {
    const roots = makeSampleRoots();
    const found = findFolderById(roots, 'r1:src/a');
    expect(found?.node.id).toBe('r1:src/a');
    expect(found?.path.map((n) => n.id)).toEqual(['r1:.', 'r1:src', 'r1:src/a']);

    const scoped = scopeRootsToAnchor(roots, 'r1:src/a');
    expect(scoped.anchorNode?.id).toBe('r1:src/a');
    expect(scoped.anchorPath.map((n) => n.id)).toEqual(['r1:.', 'r1:src', 'r1:src/a']);
    expect(scoped.scopedRoots).toHaveLength(1);
    expect(scoped.scopedRoots[0].rootNode.id).toBe('r1:src/a');
    // Original node.depth is not mutated
    expect(scoped.anchorNode?.depth).toBe(2);

    const missing = scopeRootsToAnchor(roots, 'r1:does-not-exist');
    expect(missing.anchorNode).toBeNull();
    expect(missing.anchorPath).toEqual([]);
    expect(missing.scopedRoots).toEqual(roots);
  });

  it('collectFolderIdsUpToDepth and maxDepth restrict depth relative to any selected anchor', () => {
    const roots = makeSampleRoots();
    const { scopedRoots } = scopeRootsToAnchor(roots, 'r1:src');

    // Relative depth 1 expands r1:src (relDepth 0), stopping before r1:src/a (relDepth 1)
    const expDepth1 = collectFolderIdsUpToDepth(scopedRoots, 1);
    expect(Array.from(expDepth1)).toEqual(['r1:src']);

    const verticalRows = flattenVerticalTree({
      roots: scopedRoots,
      expandedIds: collectFolderIdsUpToDepth(scopedRoots, 64),
      showFiles: false,
      filteredIds: null,
      maxDepth: 1,
    });
    expect(verticalRows.map((r) => r.id)).toEqual(['r1:src', 'r1:src/a', 'r1:src/b']);
    const cappedA = verticalRows.find((r) => r.id === 'r1:src/a');
    expect(cappedA?.depth).toBe(1);
    expect(cappedA?.depthCappedCount).toBe(2);
    expect(cappedA?.isExpanded).toBe(false);

    const horizLayout = computeTreeLayout({
      roots: scopedRoots,
      expandedIds: collectFolderIdsUpToDepth(scopedRoots, 64),
      showFiles: false,
      filteredIds: null,
      maxDepth: 1,
    });
    expect(horizLayout.nodes.map((n) => n.id)).toEqual(['r1:src', 'r1:src/a', 'r1:src/b']);
    const horizA = horizLayout.nodes.find((n) => n.id === 'r1:src/a');
    expect(horizA?.depthCappedCount).toBe(2);
    expect(horizA?.isExpanded).toBe(false);
  });
});
