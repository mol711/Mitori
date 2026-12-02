import { open, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  AnalysisRules,
  ApiBridge,
  CapabilityTag,
  DependencyCycle,
  ExecutionFlow,
  ExecutionFlowStep,
  FileCodeAnalysis,
  FolderCodeSummary,
  FolderNode,
  RelationEdge,
  RootProject,
  RuleSource,
  ScanOptions,
  WorkspaceCodeAnalysis,
  WorkspaceMap,
} from '../../shared/types.js';
import {
  createIgnoreContext,
  isIgnored,
  pushGitignoreIfPresent,
  type IgnoreContext,
} from '../ignore.js';
import { makeFolderId } from '../scanner.js';
import { selectAnalyzerForFile } from './registry.js';
import type { GoModuleInfo, LanguageAnalyzer, RawFileAnalysis, ResolveContext } from './types.js';

const MAX_CODE_FILES_PER_ROOT = 1000;
const MAX_CODE_READ_BYTES = 256 * 1024;
const MAX_EXECUTION_FLOWS = 40;

export function makeFileKey(rootId: string, fileRelPath: string): string {
  return `${rootId}::${fileRelPath}`;
}

async function readBoundedSource(absPath: string): Promise<{ source: string; truncated: boolean } | undefined> {
  let handle;
  try {
    handle = await open(absPath, 'r');
    const buf = Buffer.alloc(MAX_CODE_READ_BYTES + 1);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    return { source: buf.subarray(0, Math.min(bytesRead, MAX_CODE_READ_BYTES)).toString('utf8'), truncated: bytesRead > MAX_CODE_READ_BYTES };
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function collectFilesFromRoot(
  root: RootProject,
  rootAbsPath: string,
  rules: AnalysisRules,
  scanOptions: ScanOptions,
): Promise<{ files: Array<{ folderId: string; fileRelPath: string }>; goModules: GoModuleInfo[] }> {
  const out: Array<{ folderId: string; fileRelPath: string }> = [];
  const goModules: GoModuleInfo[] = [];
  const rootIgnore = createIgnoreContext({
    useGitignore: scanOptions.useGitignore,
    usePresets: scanOptions.usePresets,
  });

  const walk = async (node: FolderNode, ignoreCtx: IgnoreContext) => {
    const dirAbs = node.relPath
      ? path.join(rootAbsPath, ...node.relPath.split('/'))
      : rootAbsPath;
    const nextCtx = await pushGitignoreIfPresent(ignoreCtx, dirAbs, node.relPath);
    const seenInFolder = new Set<string>();

    for (const file of node.files) {
      out.push({ folderId: node.id, fileRelPath: file.relPath });
      seenInFolder.add(file.name);
      if (file.name === 'go.mod') {
        try {
          const modText = await readFile(path.join(dirAbs, 'go.mod'), 'utf8');
          const m = /^module\s+(\S+)/m.exec(modText);
          if (m) {
            goModules.push({ dirRel: node.relPath, modulePath: m[1] });
          }
        } catch {
          // ignore unreadable go.mod
        }
      }
    }

    // If a folder exceeded the UI stored-file cap (200), read remaining code files with ignore rules
    if (node.metrics.directFileCount > node.files.length) {
      try {
        const entries = await readdir(dirAbs, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isSymbolicLink() || !entry.isFile() || seenInFolder.has(entry.name)) {
            continue;
          }
          const relPath = node.relPath ? `${node.relPath}/${entry.name}` : entry.name;
          if (isIgnored(nextCtx, relPath, false)) {
            continue;
          }
          if (selectAnalyzerForFile(relPath, rules)) {
            out.push({ folderId: node.id, fileRelPath: relPath });
          }
        }
      } catch {
        // ignore unreadable directories
      }
    }

    for (const child of node.children) {
      await walk(child, nextCtx);
    }
  };

  await walk(root.rootNode, rootIgnore);
  return { files: out, goModules };
}

function findStronglyConnectedCycles(adj: Map<string, Set<string>>): string[][] {
  let index = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];

  const strongConnect = (v: string) => {
    indices.set(v, index);
    lowlink.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);

    for (const w of adj.get(v) ?? []) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const scc: string[] = [];
      while (true) {
        const w = stack.pop()!;
        onStack.delete(w);
        scc.push(w);
        if (w === v) break;
      }
      if (scc.length > 1) {
        cycles.push(scc.reverse());
      }
    }
  };

  for (const v of adj.keys()) {
    if (!indices.has(v)) {
      strongConnect(v);
    }
  }
  return cycles;
}

function compilePatternList(patterns: string[], caseInsensitive = true): RegExp[] {
  const out: RegExp[] = [];
  const flags = caseInsensitive ? 'i' : '';
  for (const p of patterns) {
    try {
      out.push(new RegExp(p, flags));
    } catch {
      // ignore invalid pattern
    }
  }
  return out;
}

const routeRegexCache = new Map<string, RegExp>();

function routesMatch(callRoute: string, serverRoute: string): boolean {
  if (callRoute === serverRoute) return true;
  let re = routeRegexCache.get(serverRoute);
  if (!re) {
    const serverRegexStr =
      '^' +
      serverRoute.split(/(:[A-Za-z_]\w*|\{[A-Za-z_]\w*\})/g)
        .map((part) => /^:[A-Za-z_]\w*$|^\{[A-Za-z_]\w*\}$/.test(part)
          ? '[^/]+'
          : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        .join('') +
      '$';
    try {
      re = new RegExp(serverRegexStr);
      routeRegexCache.set(serverRoute, re);
    } catch {
      return false;
    }
  }
  return re.test(callRoute);
}

function isParentChildFolderPair(folderIdA: string, folderIdB: string): boolean {
  const colonA = folderIdA.indexOf(':');
  const colonB = folderIdB.indexOf(':');
  if (colonA === -1 || colonB === -1) return false;
  if (folderIdA.slice(0, colonA) !== folderIdB.slice(0, colonB)) return false;

  const relA = folderIdA.slice(colonA + 1);
  const relB = folderIdB.slice(colonB + 1);
  if (relA === '.' || relB === '.') return true;
  return relB.startsWith(`${relA}/`) || relA.startsWith(`${relB}/`);
}

export interface CodebaseAnalysisResult {
  codeAnalysis: WorkspaceCodeAnalysis;
  codeEdges: RelationEdge[];
  folderSummaries: Record<string, FolderCodeSummary>;
}

export async function analyzeCodebase(
  map: WorkspaceMap,
  rootAbsPaths: Record<string, string>,
  rules: AnalysisRules,
  ruleSource: RuleSource,
): Promise<CodebaseAnalysisResult> {
  // Case-sensitive for entryFilePatterns so App.tsx is not treated as app.tsx
  const entryRegexes = compilePatternList(rules.entryFilePatterns, false);
  const ignoreOrphanRegexes = compilePatternList(rules.ignoreOrphanPatterns, true);

  const fileAnalyses: Record<string, FileCodeAnalysis> = {};
  const coverage = { eligibleFiles: 0, analyzedFiles: 0, omittedFiles: 0, truncatedFiles: 0, unreadableFiles: 0, omittedFlows: 0, limitedFlows: 0 };
  const runtimeFileAdj = new Map<string, Set<string>>();
  const allImportTargets = new Map<string, Set<string>>();
  const runtimeFolderAdjByRoot = new Map<string, Map<string, Set<string>>>();
  const folderImportEdges = new Map<
    string,
    { fromId: string; toId: string; count: number; symbols: Set<string> }
  >();

  interface PendingParsed {
    rootId: string;
    folderId: string;
    fileRelPath: string;
    analyzer: LanguageAnalyzer;
    raw: RawFileAnalysis;
  }

  for (const root of map.roots) {
    const rootAbs = rootAbsPaths[root.id];
    if (!rootAbs) continue;

    const { files: allFiles, goModules } = await collectFilesFromRoot(
      root,
      rootAbs,
      rules,
      map.options,
    );
    const allFileSet = new Set(allFiles.map((f) => f.fileRelPath));
    const eligibleCount = allFiles.filter(f => selectAnalyzerForFile(f.fileRelPath, rules)).length;
    coverage.eligibleFiles += eligibleCount;
    coverage.omittedFiles += Math.max(0, eligibleCount - MAX_CODE_FILES_PER_ROOT);
    const csharpNamespaces = new Map<string, string[]>();
    const csharpTypes = new Map<string, string[]>();
    const goPackages = new Map<string, string[]>();
    const parsedList: PendingParsed[] = [];

    let count = 0;
    for (const entry of allFiles) {
      if (count >= MAX_CODE_FILES_PER_ROOT) break;
      const analyzer = selectAnalyzerForFile(entry.fileRelPath, rules);
      if (!analyzer) continue;

      count += 1;
      const absFile = path.join(rootAbs, ...entry.fileRelPath.split('/'));
      const sourceRead = await readBoundedSource(absFile);
      if (!sourceRead) { coverage.unreadableFiles++; continue; }
      if (sourceRead.truncated) coverage.truncatedFiles++;

      const raw = analyzer.analyze(entry.fileRelPath, sourceRead.source, rules);
      coverage.analyzedFiles++;
      parsedList.push({
        rootId: root.id,
        folderId: entry.folderId,
        fileRelPath: entry.fileRelPath,
        analyzer,
        raw,
      });

      if (raw.namespaces) {
        for (const ns of raw.namespaces.length ? raw.namespaces : ['']) {
          for (const symbol of raw.symbols.filter((s) => s.kind === 'class' || s.kind === 'type')) {
            const key = ns ? `${ns}.${symbol.name}` : symbol.name;
            csharpTypes.set(key, [...(csharpTypes.get(key) ?? []), entry.fileRelPath]);
          }
        }
        for (const ns of raw.namespaces) {
          const arr = csharpNamespaces.get(ns) ?? [];
          arr.push(entry.fileRelPath);
          csharpNamespaces.set(ns, arr);
        }
      }
      if (raw.packageName) {
        const dirRel = path.posix.dirname(entry.fileRelPath);
        const key = dirRel === '.' ? '' : dirRel;
        const arr = goPackages.get(key) ?? [];
        arr.push(entry.fileRelPath);
        goPackages.set(key, arr);
      }
    }

    const resolveCtx: ResolveContext = {
      rootId: root.id,
      allFileRelPaths: allFileSet,
      csharpNamespaces,
      csharpTypes,
      goPackages,
      goModules,
    };

    const rootFolderAdj = new Map<string, Set<string>>();
    runtimeFolderAdjByRoot.set(root.id, rootFolderAdj);

    for (const item of parsedList) {
      const fKey = makeFileKey(item.rootId, item.fileRelPath);
      if (!runtimeFileAdj.has(fKey)) runtimeFileAdj.set(fKey, new Set());
      if (!allImportTargets.has(fKey)) allImportTargets.set(fKey, new Set());
      if (!rootFolderAdj.has(item.folderId)) rootFolderAdj.set(item.folderId, new Set());

      item.raw.imports = item.raw.imports.flatMap((imp) => {
        const resolved = item.analyzer.resolveImport(item.fileRelPath, imp, resolveCtx);
        const targets = [...new Set(Array.isArray(resolved) ? resolved : resolved ? [resolved] : [])];
        return targets.length ? targets.map((targetFileRelPath) => ({ ...imp, targetFileRelPath })) : [imp];
      });
      for (const imp of item.raw.imports) {
        const targetRel = imp.targetFileRelPath;
        if (!targetRel || targetRel === item.fileRelPath) continue;

        const targetDir = path.posix.dirname(targetRel);
        const targetFolderId = makeFolderId(item.rootId, targetDir === '.' ? '' : targetDir);
        imp.targetFileRelPath = targetRel;
        imp.targetFolderId = targetFolderId;

        const targetKey = makeFileKey(item.rootId, targetRel);
        allImportTargets.get(fKey)!.add(targetKey);

        if (imp.kind !== 'type') {
          runtimeFileAdj.get(fKey)!.add(targetKey);
        }

        if (targetFolderId !== item.folderId) {
          if (imp.kind !== 'type') {
            rootFolderAdj.get(item.folderId)!.add(targetFolderId);
          }
          const edgeKey = `${item.folderId}->${targetFolderId}`;
          const existing = folderImportEdges.get(edgeKey);
          if (existing) {
            existing.count += 1;
            for (const s of imp.symbols.slice(0, 6)) existing.symbols.add(s);
          } else {
            folderImportEdges.set(edgeKey, {
              fromId: item.folderId,
              toId: targetFolderId,
              count: 1,
              symbols: new Set(imp.symbols.slice(0, 6)),
            });
          }
        }
      }

      const entryKinds = new Set(item.raw.entryKinds);
      const isUiFile =
        /\.(tsx|jsx)$/i.test(item.fileRelPath) ||
        item.raw.capabilities.includes('ui-state');
      if (entryRegexes.some((re) => re.test(item.fileRelPath)) && entryKinds.size === 0) {
        entryKinds.add(isUiFile ? 'ui-entry' : 'main');
      }
      // App.tsx / main.tsx that has ui-entry shouldn't also be labeled CLI
      if (entryKinds.has('ui-entry')) {
        entryKinds.delete('main');
      }

      const capabilities: CapabilityTag[] =
        item.raw.capabilities.length > 0 ? item.raw.capabilities : ['pure'];

      fileAnalyses[fKey] = {
        fileKey: fKey,
        rootId: item.rootId,
        folderId: item.folderId,
        fileRelPath: item.fileRelPath,
        language: item.raw.language,
        analyzerId: item.analyzer.id,
        imports: item.raw.imports,
        exports: item.raw.exports,
        symbols: item.raw.symbols,
        capabilities,
        endpoints: item.raw.endpoints,
        apiCalls: item.raw.apiCalls,
        isEntryPoint: entryKinds.size > 0,
        entryKinds: Array.from(entryKinds),
        isOrphan: false,
        fanIn: 0,
        fanOut: allImportTargets.get(fKey)!.size,
      };
    }
  }

  // Compute file fanIn/fanOut across all resolved imports (including type imports for orphan accuracy)
  for (const [fromKey, targets] of allImportTargets.entries()) {
    const fromAnalysis = fileAnalyses[fromKey];
    if (fromAnalysis) {
      fromAnalysis.fanOut = targets.size;
    }
    for (const targetKey of targets) {
      const target = fileAnalyses[targetKey];
      if (target) {
        target.fanIn += 1;
      }
    }
  }

  // Mark orphan files
  for (const fa of Object.values(fileAnalyses)) {
    const ignored = ignoreOrphanRegexes.some((re) => re.test(fa.fileRelPath));
    fa.isOrphan = !fa.isEntryPoint && fa.fanIn === 0 && !ignored;
  }

  // Compute same-file and cross-file symbol calledBy reverse links
  const calledByAccumulator = new Map<
    import('../../shared/types.js').SymbolSummary,
    Set<string>
  >();
  const addCallerRef = (
    targetSym: import('../../shared/types.js').SymbolSummary,
    callerLabel: string,
  ) => {
    let set = calledByAccumulator.get(targetSym);
    if (!set) {
      set = new Set<string>();
      calledByAccumulator.set(targetSym, set);
    }
    set.add(callerLabel);
  };

  for (const fa of Object.values(fileAnalyses)) {
    // 1. Same-file calls
    const sameFileMap = new Map<string, import('../../shared/types.js').SymbolSummary[]>();
    for (const sym of fa.symbols) {
      const bucket = sameFileMap.get(sym.name);
      if (bucket) bucket.push(sym);
      else sameFileMap.set(sym.name, [sym]);
    }
    for (const caller of fa.symbols) {
      const callerLabel = caller.parentName ? `${caller.parentName}.${caller.name}` : caller.name;
      for (const calleeName of caller.calls) {
        for (const callee of sameFileMap.get(calleeName) ?? []) {
          if (callee !== caller) {
            addCallerRef(callee, callerLabel);
          }
        }
      }
    }

    // 2. Cross-file calls along resolved imports
    const baseName = path.posix.basename(fa.fileRelPath);
    for (const imp of fa.imports) {
      if (!imp.targetFileRelPath) continue;
      const targetFile = fileAnalyses[makeFileKey(fa.rootId, imp.targetFileRelPath)];
      if (!targetFile) continue;

      const hasWildcardOrUnlisted =
        imp.symbols.length === 0 ||
        imp.kind === 'namespace' ||
        imp.symbols.some((s) => s.startsWith('* as '));

      const targetExportedByName = new Map<string, import('../../shared/types.js').SymbolSummary[]>();
      for (const sym of targetFile.symbols) {
        if (!sym.exported) continue;
        const bucket = targetExportedByName.get(sym.name);
        if (bucket) bucket.push(sym);
        else targetExportedByName.set(sym.name, [sym]);
      }

      for (const callerSym of fa.symbols) {
        const crossLabel = `${baseName}:${callerSym.parentName ? `${callerSym.parentName}.${callerSym.name}` : callerSym.name}`;
        for (const calleeName of callerSym.calls) {
          if (!hasWildcardOrUnlisted && !imp.symbols.includes(calleeName)) {
            continue;
          }
          for (const targetSym of targetExportedByName.get(calleeName) ?? []) {
            addCallerRef(targetSym, crossLabel);
          }
        }
      }
    }
  }

  for (const [sym, callers] of calledByAccumulator.entries()) {
    if (callers.size > 0) {
      sym.calledBy = Array.from(callers).slice(0, 12);
    }
  }

  // 1. Detect file-level cycles first (runtime imports only)
  const cycles: DependencyCycle[] = [];
  const fileSccs = findStronglyConnectedCycles(runtimeFileAdj);
  const fileCycleFolderPairs = new Set<string>();
  for (const scc of fileSccs) {
    const first = fileAnalyses[scc[0]];
    if (first) {
      cycles.push({ rootId: first.rootId, scope: 'file', nodes: scc });
    }
    for (const fKeyA of scc) {
      const fa = fileAnalyses[fKeyA];
      if (!fa) continue;
      for (const fKeyB of scc) {
        const fb = fileAnalyses[fKeyB];
        if (fb && fa.folderId !== fb.folderId) {
          fileCycleFolderPairs.add(`${fa.folderId}->${fb.folderId}`);
        }
      }
    }
  }

  // 2. Detect folder-level cycles, ignoring parent-child containment unless backed by a real file cycle
  const circularFolderPairs = new Set<string>();
  const circularWithMap = new Map<string, Set<string>>();

  for (const [rootId, rawFolderAdj] of runtimeFolderAdjByRoot.entries()) {
    const filteredFolderAdj = new Map<string, Set<string>>();
    for (const [fromId, targets] of rawFolderAdj.entries()) {
      const nextTargets = new Set<string>();
      for (const toId of targets) {
        if (!isParentChildFolderPair(fromId, toId) || fileCycleFolderPairs.has(`${fromId}->${toId}`)) {
          nextTargets.add(toId);
        }
      }
      filteredFolderAdj.set(fromId, nextTargets);
    }

    const folderSccs = findStronglyConnectedCycles(filteredFolderAdj);
    for (const scc of folderSccs) {
      cycles.push({ rootId, scope: 'folder', nodes: scc });
      for (const a of scc) {
        const peers = circularWithMap.get(a) ?? new Set<string>();
        for (const b of scc) {
          if (a !== b) {
            peers.add(b);
            if (filteredFolderAdj.get(a)?.has(b)) {
              circularFolderPairs.add(`${a}->${b}`);
            }
          }
        }
        circularWithMap.set(a, peers);
      }
    }
  }

  // Match HTTP API Bridges across ALL roots
  const apiBridges: ApiBridge[] = [];
  const serverEndpointFiles = Object.values(fileAnalyses).filter((f) => f.endpoints.length > 0);
  const clientCallFiles = Object.values(fileAnalyses).filter((f) => f.apiCalls.length > 0);
  const bridgeEdgesMap = new Map<
    string,
    { fromId: string; toId: string; count: number; symbols: Set<string> }
  >();

  for (const client of clientCallFiles) {
    for (const call of client.apiCalls) {
      for (const server of serverEndpointFiles) {
        for (const ep of server.endpoints) {
          const methodMatch =
            !call.method || ep.method === 'ANY' || call.method === 'ANY' || call.method === ep.method;
          if (!methodMatch || !routesMatch(call.routePath, ep.routePath)) {
            continue;
          }
          apiBridges.push({
            method: call.method || ep.method,
            routePath: ep.routePath,
            clientRootId: client.rootId,
            clientFolderId: client.folderId,
            clientFileRelPath: client.fileRelPath,
            serverRootId: server.rootId,
            serverFolderId: server.folderId,
            serverFileRelPath: server.fileRelPath,
            serverSymbol: ep.symbol,
          });
          if (client.folderId !== server.folderId) {
            const key = `${client.folderId}=>${server.folderId}`;
            const existing = bridgeEdgesMap.get(key);
            if (existing) {
              existing.count += 1;
              existing.symbols.add(`${call.method || ep.method} ${ep.routePath}`);
            } else {
              bridgeEdgesMap.set(key, {
                fromId: client.folderId,
                toId: server.folderId,
                count: 1,
                symbols: new Set([`${call.method || ep.method} ${ep.routePath}`]),
              });
            }
          }
        }
      }
    }
  }

  // Build Execution Flows from entry points (runtime imports + API bridges)
  const flows: ExecutionFlow[] = [];
  const entryFiles = Object.values(fileAnalyses).filter(
    (f) => f.entryKinds.some((k) => k === 'cli' || k === 'http-endpoint' || k === 'ui-entry' || k === 'main'),
  );
  coverage.omittedFlows = Math.max(0, entryFiles.length - MAX_EXECUTION_FLOWS);

  for (const entry of entryFiles) {
    if (flows.length >= MAX_EXECUTION_FLOWS) break;
    const primaryKind: ExecutionFlow['kind'] = entry.entryKinds.includes('http-endpoint')
      ? 'http-endpoint'
      : entry.entryKinds.includes('ui-entry')
        ? 'ui-entry'
        : 'cli';

    const labelPrefix =
      primaryKind === 'http-endpoint'
        ? `HTTP ${entry.endpoints[0]?.method ?? ''} ${entry.endpoints[0]?.routePath ?? ''}`.trim()
        : primaryKind === 'ui-entry'
          ? 'UI'
          : 'CLI';
    const label = `${labelPrefix}: ${path.posix.basename(entry.fileRelPath)}`;

    const steps: ExecutionFlowStep[] = [];
    let depthLimited = false;
    const visited = new Set<string>([entry.fileKey]);
    const queue: Array<{
      file: FileCodeAnalysis;
      depth: number;
      parentIndex?: number;
      via: ExecutionFlowStep['via'];
      symbol: string;
    }> = [
      {
        file: entry,
        depth: 0,
        via: 'entry',
        symbol: entry.symbols[0]?.name ?? path.posix.basename(entry.fileRelPath),
      },
    ];

    while (queue.length > 0 && steps.length < 24) {
      const cur = queue.shift()!;
      const curIndex = steps.length;
      steps.push({
        folderId: cur.file.folderId,
        fileRelPath: cur.file.fileRelPath,
        symbol: cur.symbol,
        capabilities: cur.file.capabilities,
        depth: cur.depth,
        ...(cur.parentIndex !== undefined ? { parentIndex: cur.parentIndex } : {}),
        via: cur.via,
      });

      if (cur.depth >= rules.maxFlowDepth) {
        if (cur.file.imports.some(i => i.kind !== 'type' && i.targetFileRelPath && !visited.has(makeFileKey(cur.file.rootId, i.targetFileRelPath))) ||
          apiBridges.some(b => b.clientRootId === cur.file.rootId && b.clientFileRelPath === cur.file.fileRelPath && !visited.has(makeFileKey(b.serverRootId, b.serverFileRelPath)))) depthLimited = true;
        continue;
      }

      for (const imp of cur.file.imports) {
        if (imp.kind === 'type' || !imp.targetFileRelPath) continue;
        const nextKey = makeFileKey(cur.file.rootId, imp.targetFileRelPath);
        if (visited.has(nextKey)) continue;
        const nextFile = fileAnalyses[nextKey];
        if (!nextFile) continue;
        visited.add(nextKey);
        queue.push({
          file: nextFile,
          depth: cur.depth + 1,
          parentIndex: curIndex,
          via: 'import',
          symbol: imp.symbols[0] || nextFile.exports[0] || path.posix.basename(nextFile.fileRelPath),
        });
      }

      // Cross API bridge hops
      for (const bridge of apiBridges) {
        if (
          bridge.clientRootId === cur.file.rootId &&
          bridge.clientFileRelPath === cur.file.fileRelPath
        ) {
          const srvKey = makeFileKey(bridge.serverRootId, bridge.serverFileRelPath);
          if (visited.has(srvKey)) continue;
          const srvFile = fileAnalyses[srvKey];
          if (!srvFile) continue;
          visited.add(srvKey);
          queue.push({
            file: srvFile,
            depth: cur.depth + 1,
            parentIndex: curIndex,
            via: 'api-bridge',
            symbol: `${bridge.method} ${bridge.routePath}`,
          });
        }
      }
    }

    if (queue.length || depthLimited) coverage.limitedFlows++;
    flows.push({
      id: `flow:${entry.fileKey}`,
      rootId: entry.rootId,
      label,
      kind: primaryKind,
      entryFileRelPath: entry.fileRelPath,
      entryFolderId: entry.folderId,
      steps,
    });
  }

  // Build RelationEdges
  const codeEdges: RelationEdge[] = [];
  for (const [edgeKey, edge] of folderImportEdges.entries()) {
    codeEdges.push({
      fromId: edge.fromId,
      toId: edge.toId,
      kind: 'code-import',
      count: edge.count,
      symbols: Array.from(edge.symbols).slice(0, 8),
      isCircular: circularFolderPairs.has(edgeKey) || undefined,
    });
  }
  for (const bridge of bridgeEdgesMap.values()) {
    codeEdges.push({
      fromId: bridge.fromId,
      toId: bridge.toId,
      kind: 'api-bridge',
      count: bridge.count,
      symbols: Array.from(bridge.symbols).slice(0, 6),
    });
  }

  // Aggregate FolderCodeSummary per folder
  const directFilesByFolder = new Map<string, FileCodeAnalysis[]>();
  for (const fa of Object.values(fileAnalyses)) {
    const arr = directFilesByFolder.get(fa.folderId) ?? [];
    arr.push(fa);
    directFilesByFolder.set(fa.folderId, arr);
  }

  const folderSummaries: Record<string, FolderCodeSummary> = {};
  const folderFanInMap = new Map<string, number>();
  const folderFanOutMap = new Map<string, number>();
  for (const edge of codeEdges) {
    folderFanOutMap.set(edge.fromId, (folderFanOutMap.get(edge.fromId) ?? 0) + 1);
    folderFanInMap.set(edge.toId, (folderFanInMap.get(edge.toId) ?? 0) + 1);
  }

  const aggregateFolder = (node: FolderNode): {
    languages: Set<string>;
    caps: Set<CapabilityTag>;
    symbolCount: number;
    exported: Set<string>;
    orphans: string[];
  } => {
    const languages = new Set<string>();
    const caps = new Set<CapabilityTag>();
    let symbolCount = 0;
    const exported = new Set<string>();
    const orphans: string[] = [];

    for (const fa of directFilesByFolder.get(node.id) ?? []) {
      languages.add(fa.language);
      for (const c of fa.capabilities) {
        if (c !== 'pure') caps.add(c);
      }
      symbolCount += fa.symbols.length;
      for (const ex of fa.exports) exported.add(ex);
      if (fa.isOrphan) orphans.push(fa.fileRelPath);
    }

    for (const child of node.children) {
      const sub = aggregateFolder(child);
      for (const l of sub.languages) languages.add(l);
      for (const c of sub.caps) {
        if (c !== 'pure') caps.add(c);
      }
      symbolCount += sub.symbolCount;
      for (const ex of sub.exported) exported.add(ex);
      orphans.push(...sub.orphans);
    }

    if (languages.size > 0) {
      const finalCaps: CapabilityTag[] = caps.size > 0 ? Array.from(caps) : ['pure'];
      folderSummaries[node.id] = {
        languages: Array.from(languages),
        capabilities: finalCaps,
        fanIn: folderFanInMap.get(node.id) ?? 0,
        fanOut: folderFanOutMap.get(node.id) ?? 0,
        symbolCount,
        exportedSymbols: Array.from(exported).slice(0, 20),
        orphanFiles: orphans.slice(0, 20),
        circularWith: Array.from(circularWithMap.get(node.id) ?? []),
      };
    }

    return { languages, caps, symbolCount, exported, orphans };
  };

  for (const root of map.roots) {
    aggregateFolder(root.rootNode);
  }

  return {
    codeAnalysis: {
      coverage,
      files: fileAnalyses,
      flows,
      apiBridges,
      cycles,
      ruleSource,
    },
    codeEdges,
    folderSummaries,
  };
}
