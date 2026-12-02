import type { FolderNode, RootProject, WorkspaceMap } from '../shared/types.js';

function formatBytesShort(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function escapeMermaidLabel(text: string): string {
  return text
    .replace(/`/g, "'")
    .replace(/"/g, "'")
    .replace(/[<>[\]{};]/g, ' ')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeMdText(text: string): string {
  return text
    .replace(/[\r\n]+/g, ' ')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .trim();
}

function escapeMdTableCell(text: string): string {
  return escapeMdText(text).replace(/\|/g, '\\|').replace(/`/g, "'");
}

function escapeMdCodeSpan(text: string): string {
  return text.replace(/[\r\n]+/g, ' ').replace(/`/g, "'").replace(/\|/g, '\\|');
}

function sanitizeFenceLine(text: string): string {
  return text.replace(/[\r\n]+/g, ' ').replace(/`{3,}/g, "'''");
}

/**
 * Replace host-path-derived SHA-256 IDs with neutral sequential IDs before exporting.
 */
export function sanitizeMapForExport(map: WorkspaceMap): WorkspaceMap {
  const cloned = structuredClone(map);
  const rootIdMap = new Map<string, string>();
  const folderIdMap = new Map<string, string>();

  cloned.roots.forEach((root, idx) => {
    const neutralRootId = `r${idx + 1}`;
    rootIdMap.set(root.id, neutralRootId);
    root.id = neutralRootId;

    const remapNode = (node: FolderNode) => {
      const neutralFolderId = `${neutralRootId}:${node.relPath || '.'}`;
      folderIdMap.set(node.id, neutralFolderId);
      node.id = neutralFolderId;
      node.rootId = neutralRootId;
      for (const child of node.children) {
        remapNode(child);
      }
    };
    remapNode(root.rootNode);

    const remapCircular = (node: FolderNode) => {
      if (node.codeSummary) {
        node.codeSummary.circularWith = node.codeSummary.circularWith.map(
          (id) => folderIdMap.get(id) ?? id,
        );
      }
      for (const child of node.children) {
        remapCircular(child);
      }
    };
    remapCircular(root.rootNode);
  });

  cloned.id = 'workspace';
  cloned.edges = cloned.edges.map((e) => ({
    ...e,
    fromId: folderIdMap.get(e.fromId) ?? e.fromId,
    toId: folderIdMap.get(e.toId) ?? e.toId,
  }));

  if (cloned.codeAnalysis) {
    const nextFiles: typeof cloned.codeAnalysis.files = {};
    for (const fa of Object.values(cloned.codeAnalysis.files)) {
      const nextRootId = rootIdMap.get(fa.rootId) ?? fa.rootId;
      const nextFileKey = `${nextRootId}::${fa.fileRelPath}`;
      nextFiles[nextFileKey] = {
        ...fa,
        fileKey: nextFileKey,
        rootId: nextRootId,
        folderId: folderIdMap.get(fa.folderId) ?? fa.folderId,
        imports: fa.imports.map((imp) => ({
          ...imp,
          ...(imp.targetFolderId
            ? { targetFolderId: folderIdMap.get(imp.targetFolderId) ?? imp.targetFolderId }
            : {}),
        })),
      };
    }

    cloned.codeAnalysis = {
      ...cloned.codeAnalysis,
      files: nextFiles,
      flows: cloned.codeAnalysis.flows.map((flow) => {
        const nextRootId = rootIdMap.get(flow.rootId) ?? flow.rootId;
        return {
          ...flow,
          id: `flow:${nextRootId}::${flow.entryFileRelPath}`,
          rootId: nextRootId,
          entryFolderId: folderIdMap.get(flow.entryFolderId) ?? flow.entryFolderId,
          steps: flow.steps.map((s) => ({
            ...s,
            folderId: folderIdMap.get(s.folderId) ?? s.folderId,
          })),
        };
      }),
      apiBridges: cloned.codeAnalysis.apiBridges.map((b) => ({
        ...b,
        clientRootId: rootIdMap.get(b.clientRootId) ?? b.clientRootId,
        clientFolderId: folderIdMap.get(b.clientFolderId) ?? b.clientFolderId,
        serverRootId: rootIdMap.get(b.serverRootId) ?? b.serverRootId,
        serverFolderId: folderIdMap.get(b.serverFolderId) ?? b.serverFolderId,
      })),
      cycles: cloned.codeAnalysis.cycles.map((c) => ({
        ...c,
        rootId: rootIdMap.get(c.rootId) ?? c.rootId,
        nodes: c.nodes.map((n) =>
          c.scope === 'folder' ? (folderIdMap.get(n) ?? n) : n.replace(/^([^:]+)::/, (_, r) => `${rootIdMap.get(r) ?? r}::`),
        ),
      })),
    };
  }

  return cloned;
}

function collectNodes(node: FolderNode, out: FolderNode[] = []): FolderNode[] {
  out.push(node);
  for (const child of node.children) {
    collectNodes(child, out);
  }
  return out;
}

function renderTreeLines(
  node: FolderNode,
  prefix: string,
  isLast: boolean,
  isRoot: boolean,
  lines: string[],
): void {
  const connector = isRoot ? '' : isLast ? '└── ' : '├── ';
  const roleTag = `[${node.inferred.role}]`;
  const statusTag = node.annotation?.status ? ` (${node.annotation.status})` : '';
  const caps =
    node.codeSummary && node.codeSummary.capabilities.length > 0
      ? ` {${node.codeSummary.capabilities.join(', ')}}`
      : '';
  const summary = node.annotation?.summary || node.inferred.readmeSummary;
  const summaryPart = summary ? ` — ${sanitizeFenceLine(summary)}` : '';
  const counts = ` (${node.metrics.fileCount} files, ${formatBytesShort(node.metrics.totalBytes)})`;

  lines.push(
    sanitizeFenceLine(
      `${prefix}${connector}${node.name}/${counts} ${roleTag}${statusTag}${caps}${summaryPart}`,
    ),
  );

  const nextPrefix = isRoot ? '' : `${prefix}${isLast ? '    ' : '│   '}`;
  node.children.forEach((child, idx) => {
    renderTreeLines(child, nextPrefix, idx === node.children.length - 1, false, lines);
  });
}

function renderMermaidSection(map: WorkspaceMap): string[] {
  const lines: string[] = ['```mermaid', 'flowchart TD'];
  const idToAlias = new Map<string, string>();
  let counter = 0;

  const getAlias = (id: string): string => {
    let alias = idToAlias.get(id);
    if (!alias) {
      alias = `n${counter++}`;
      idToAlias.set(id, alias);
    }
    return alias;
  };

  for (const root of map.roots) {
    const rootAlias = getAlias(root.rootNode.id);
    lines.push(
      `  ${rootAlias}["${escapeMermaidLabel(root.displayPath)} (${root.rootNode.inferred.role})"]`,
    );

    const queue: FolderNode[] = [...root.rootNode.children];
    while (queue.length > 0) {
      const child = queue.shift()!;
      if (child.depth > 2) continue;
      const parentRel = child.relPath.includes('/')
        ? child.relPath.slice(0, child.relPath.lastIndexOf('/'))
        : '';
      const parentId = `${root.id}:${parentRel || '.'}`;
      const parentAlias = getAlias(parentId);
      const childAlias = getAlias(child.id);
      lines.push(
        `  ${childAlias}["${escapeMermaidLabel(child.name)}/ (${child.inferred.role}, ${child.metrics.fileCount})"]`,
      );
      lines.push(`  ${parentAlias} --> ${childAlias}`);
      for (const grand of child.children) {
        if (grand.depth <= 2) {
          queue.push(grand);
        }
      }
    }
  }

  for (const edge of map.edges.slice(0, 40)) {
    const fromAlias = idToAlias.get(edge.fromId);
    const toAlias = idToAlias.get(edge.toId);
    if (fromAlias && toAlias) {
      const label =
        edge.kind === 'api-bridge'
          ? `api (${edge.count})`
          : edge.kind === 'code-import'
            ? `${edge.isCircular ? 'CIRCULAR ' : ''}imports (${edge.count})`
            : `links (${edge.count})`;
      lines.push(`  ${fromAlias} -.->|"${escapeMermaidLabel(label)}"| ${toAlias}`);
    }
  }

  lines.push('```');
  return lines;
}

export function exportStructureMarkdown(rawMap: WorkspaceMap): string {
  const map = sanitizeMapForExport(rawMap);
  const lines: string[] = [];
  lines.push(`# Workspace Structure: ${escapeMdText(map.name)}`);
  lines.push('');
  lines.push(`Generated by Mitori at ${escapeMdText(map.scannedAt)}`);
  lines.push('');

  lines.push('## Overview');
  lines.push('');
  lines.push('| Root | Folders | Files | Size | Git |');
  lines.push('|---|---:|---:|---:|:---:|');
  for (const root of map.roots) {
    const folderCount = collectNodes(root.rootNode).length;
    lines.push(
      `| ${escapeMdTableCell(root.displayPath)} | ${folderCount} | ${root.totalFiles} | ${formatBytesShort(root.totalBytes)} | ${root.isGitRepo ? 'Yes' : 'No'} |`,
    );
  }
  lines.push('');

  lines.push('## Architecture Diagram');
  lines.push('');
  lines.push(...renderMermaidSection(map));
  lines.push('');

  lines.push('## Folder Trees');
  lines.push('');
  for (const root of map.roots) {
    if (map.roots.length > 1) {
      lines.push(`### ${escapeMdText(root.displayPath)}`);
      lines.push('');
    }
    lines.push('```text');
    renderTreeLines(root.rootNode, '', true, true, lines);
    lines.push('```');
    lines.push('');
  }

  // Code Capabilities & Coupling
  const codeFolders: Array<{ root: RootProject; node: FolderNode }> = [];
  for (const root of map.roots) {
    for (const node of collectNodes(root.rootNode)) {
      if (node.codeSummary) {
        codeFolders.push({ root, node });
      }
    }
  }
  if (codeFolders.length > 0) {
    lines.push('## Code Capabilities & Coupling');
    lines.push('');
    lines.push('| Folder | Languages | Fan-In | Fan-Out | Capabilities |');
    lines.push('|---|---|---:|---:|---|');
    for (const { root, node } of codeFolders.slice(0, 40)) {
      const loc = node.relPath ? `${root.displayPath}/${node.relPath}` : root.displayPath;
      const cs = node.codeSummary!;
      lines.push(
        `| \`${escapeMdCodeSpan(loc)}/\` | ${escapeMdTableCell(cs.languages.join(', '))} | ${cs.fanIn} | ${cs.fanOut} | ${escapeMdTableCell(cs.capabilities.join(', '))} |`,
      );
    }
    lines.push('');
  }

  // API Bridges
  const bridges = map.codeAnalysis?.apiBridges ?? [];
  if (bridges.length > 0) {
    lines.push('## API Bridges');
    lines.push('');
    lines.push('| Method | Route | Client | Server |');
    lines.push('|---|---|---|---|');
    for (const b of bridges.slice(0, 30)) {
      lines.push(
        `| \`${escapeMdCodeSpan(b.method)}\` | \`${escapeMdCodeSpan(b.routePath)}\` | \`${escapeMdCodeSpan(b.clientFileRelPath)}\` | \`${escapeMdCodeSpan(b.serverFileRelPath)}\` |`,
      );
    }
    lines.push('');
  }

  // Execution Flows
  const flows = map.codeAnalysis?.flows ?? [];
  if (flows.length > 0) {
    lines.push('## Execution Flows');
    lines.push('');
    for (const flow of flows.slice(0, 6)) {
      lines.push(`### ${escapeMdText(flow.label)}`);
      lines.push('');
      lines.push('```mermaid');
      lines.push('flowchart LR');
      flow.steps.forEach((step, idx) => {
        const caps = step.capabilities.join(', ');
        lines.push(
          `  s${idx}["${escapeMermaidLabel(step.fileRelPath)} :: ${escapeMermaidLabel(step.symbol)} (${caps})"]`,
        );
        if (idx > 0) {
          const parent = step.parentIndex !== undefined ? step.parentIndex : idx - 1;
          lines.push(`  s${parent} -->|${step.via}| s${idx}`);
        }
      });
      lines.push('```');
      lines.push('');
    }
  }

  const allWarnings: Array<{ root: RootProject; node: FolderNode }> = [];
  for (const root of map.roots) {
    for (const node of collectNodes(root.rootNode)) {
      if (node.healthWarnings.length > 0) {
        allWarnings.push({ root, node });
      }
    }
  }

  lines.push('## Health Diagnostics');
  lines.push('');
  if (allWarnings.length === 0) {
    lines.push('No structural warnings detected.');
  } else {
    for (const { root, node } of allWarnings) {
      const loc = node.relPath ? `${root.displayPath}/${node.relPath}` : root.displayPath;
      for (const w of node.healthWarnings) {
        const detail = w.detail ? ` (${escapeMdText(w.detail)})` : '';
        lines.push(
          `- **[${w.severity.toUpperCase()}]** \`${escapeMdCodeSpan(loc)}/\` — ${escapeMdText(w.message)}${detail}`,
        );
      }
    }
  }
  lines.push('');

  return lines.join('\n');
}

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function serializeForInlineScript(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function exportStandaloneHtml(rawMap: WorkspaceMap): string {
  const sanitizedMap = sanitizeMapForExport(rawMap);
  const safeJson = serializeForInlineScript(sanitizedMap);
  const title = escapeHtmlText(`Mitori — ${sanitizedMap.name}`);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';" />
<title>${title}</title>
<style>
  :root {
    --bg: #f6f8fa; --surface: #ffffff; --surface-2: #f0f3f6;
    --border: #d0d7de; --text: #1f2328; --muted: #656d76;
    --accent: #0969da; --warn: #bf8700; --danger: #cf222e; --ok: #1a7f37;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: var(--bg); color: var(--text); }
  header { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between; padding: 12px 18px; background: var(--surface); border-bottom: 1px solid var(--border); position: sticky; top: 0; z-index: 10; }
  .brand { font-weight: 700; font-size: 16px; display: flex; align-items: center; gap: 8px; }
  .controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .btn-group { display: inline-flex; border: 1px solid var(--border); border-radius: 6px; overflow: hidden; }
  button { background: var(--surface); color: var(--text); border: 1px solid var(--border); padding: 6px 10px; font-size: 12px; cursor: pointer; }
  .btn-group button { border: 0; border-right: 1px solid var(--border); }
  .btn-group button:last-child { border-right: 0; }
  button.active { background: var(--accent); color: #fff; }
  input[type="search"] { padding: 6px 10px; border: 1px solid var(--border); border-radius: 6px; font-size: 13px; min-width: 220px; }
  .layout { display: grid; grid-template-columns: 1fr 350px; min-height: calc(100vh - 57px); }
  @media (max-width: 900px) { .layout { grid-template-columns: 1fr; } }
  main { padding: 16px; overflow: auto; }
  aside { background: var(--surface); border-left: 1px solid var(--border); padding: 16px; overflow: auto; }
  .breadcrumbs { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-bottom: 12px; font-size: 13px; color: var(--muted); }
  .breadcrumbs button { border-radius: 4px; padding: 3px 8px; }
  .zone-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); gap: 12px; }
  .card { background: var(--surface); border: 1px solid var(--border); border-left: 4px solid var(--accent); border-radius: 8px; padding: 12px; cursor: pointer; display: flex; flex-direction: column; gap: 6px; }
  .card.selected { outline: 2px solid var(--accent); }
  .card-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; font-weight: 600; font-size: 14px; }
  .badge { display: inline-block; font-size: 11px; padding: 2px 6px; border-radius: 99px; background: var(--surface-2); color: var(--muted); border: 1px solid var(--border); margin: 2px 3px 2px 0; }
  .meta { font-size: 12px; color: var(--muted); }
  .summary { font-size: 12px; color: var(--text); line-height: 1.4; }
  .treemap { position: relative; width: 100%; height: 520px; background: var(--surface-2); border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }
  .tm-item { position: absolute; border: 1px solid rgba(255,255,255,.7); padding: 6px; overflow: hidden; cursor: pointer; font-size: 12px; color: #1f2328; }
  .section-title { font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); margin: 14px 0 6px; }
  .warning { font-size: 12px; padding: 6px 8px; border-radius: 6px; background: #fff8c5; border: 1px solid #d4a72c; margin-bottom: 6px; }
  .file-row { display: flex; justify-content: space-between; font-size: 12px; padding: 3px 0; border-bottom: 1px solid var(--surface-2); }
</style>
</head>
<body>
<header>
  <div class="brand">Mitori <span class="badge" id="ws-name"></span></div>
  <div class="controls">
    <div class="btn-group" id="view-switch">
      <button data-view="zone" class="active">Zone Map</button>
      <button data-view="treemap">Treemap</button>
    </div>
    <div class="btn-group" id="lens-switch">
      <button data-lens="type" class="active">Type</button>
      <button data-lens="freshness">Freshness</button>
      <button data-lens="status">Status</button>
      <button data-lens="health">Health</button>
      <button data-lens="behavior">Behavior</button>
    </div>
    <input type="search" id="search" placeholder="Search folders or files (Ctrl+K)..." />
  </div>
</header>
<div class="layout">
  <main>
    <div class="breadcrumbs" id="breadcrumbs"></div>
    <div id="canvas"></div>
  </main>
  <aside id="inspector"></aside>
</div>
<script>
const MAP = ${safeJson};
let state = { view: 'zone', lens: 'type', rootIdx: 0, focusId: MAP.roots[0]?.rootNode.id || '', selectedId: MAP.roots[0]?.rootNode.id || '', query: '' };

function fmtBytes(b) {
  if (b < 1024) return b + ' B';
  if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
  if (b < 1073741824) return (b / 1048576).toFixed(1) + ' MB';
  return (b / 1073741824).toFixed(2) + ' GB';
}

function findNode(node, id) {
  if (node.id === id) return node;
  for (const c of node.children) { const f = findNode(c, id); if (f) return f; }
  return null;
}

function findPath(node, id, acc = []) {
  const next = [...acc, node];
  if (node.id === id) return next;
  for (const c of node.children) { const p = findPath(c, id, next); if (p) return p; }
  return null;
}

function lensColor(node) {
  if (state.lens === 'behavior') {
    const caps = node.codeSummary?.capabilities || [];
    if (caps.includes('http-server')) return '#0969da';
    if (caps.includes('process')) return '#cf222e';
    if (caps.includes('fs-write') || caps.includes('db-storage')) return '#bf8700';
    if (caps.includes('ui-state')) return '#8250df';
    if (caps.includes('pure')) return '#1a7f37';
    return '#6e7781';
  }
  if (state.lens === 'health') {
    if (node.healthWarnings.some(w => w.severity === 'high')) return '#cf222e';
    if (node.healthWarnings.some(w => w.severity === 'warning')) return '#bf8700';
    if (node.healthWarnings.length > 0) return '#0969da';
    return '#1a7f37';
  }
  if (state.lens === 'status') {
    const s = node.annotation?.status || 'active';
    return { active: '#1a7f37', wip: '#0969da', experimental: '#8250df', archive: '#6e7781', generated: '#9a6700' }[s] || '#0969da';
  }
  if (state.lens === 'freshness') {
    const days = (Date.now() - Date.parse(node.metrics.gitLastCommitAt || node.metrics.lastModifiedAt)) / 86400000;
    if (days <= 7) return '#1a7f37';
    if (days <= 30) return '#0969da';
    if (days <= 180) return '#bf8700';
    return '#cf222e';
  }
  const b = node.metrics.categoryBreakdown;
  const top = Object.entries(b).sort((a, z) => z[1] - a[1])[0]?.[0] || 'other';
  return { code: '#0969da', doc: '#1a7f37', media: '#8250df', config: '#bf8700', other: '#6e7781' }[top] || '#6e7781';
}

function flatten(node, out = []) {
  out.push(node);
  for (const c of node.children) flatten(c, out);
  return out;
}

function render() {
  document.getElementById('ws-name').textContent = MAP.name;
  const root = MAP.roots[state.rootIdx];
  if (!root) return;
  const focus = findNode(root.rootNode, state.focusId) || root.rootNode;
  const selected = findNode(root.rootNode, state.selectedId) || focus;

  const bc = document.getElementById('breadcrumbs');
  bc.innerHTML = '';
  MAP.roots.forEach((r, idx) => {
    const btn = document.createElement('button');
    btn.textContent = r.displayPath;
    if (idx === state.rootIdx) btn.className = 'active';
    btn.onclick = () => { state.rootIdx = idx; state.focusId = r.rootNode.id; state.selectedId = r.rootNode.id; render(); };
    bc.appendChild(btn);
  });
  const pathNodes = findPath(root.rootNode, focus.id) || [root.rootNode];
  pathNodes.forEach((n, i) => {
    if (i > 0) { const sep = document.createElement('span'); sep.textContent = '/'; bc.appendChild(sep); }
    const b = document.createElement('button');
    b.textContent = n.name;
    b.onclick = () => { state.focusId = n.id; state.selectedId = n.id; render(); };
    bc.appendChild(b);
  });

  const canvas = document.getElementById('canvas');
  canvas.innerHTML = '';
  const q = state.query.trim().toLowerCase();
  const items = q
    ? flatten(root.rootNode).filter(n => n.name.toLowerCase().includes(q) || n.relPath.toLowerCase().includes(q) || (n.annotation?.summary || '').toLowerCase().includes(q) || n.files.some(f => f.name.toLowerCase().includes(q)))
    : (focus.children.length > 0 ? focus.children : [focus]);

  if (state.view === 'zone') {
    const grid = document.createElement('div');
    grid.className = 'zone-grid';
    items.forEach(n => {
      const card = document.createElement('div');
      card.className = 'card' + (n.id === selected.id ? ' selected' : '');
      card.style.borderLeftColor = lensColor(n);
      card.onclick = () => { state.selectedId = n.id; render(); };
      card.ondblclick = () => { if (n.children.length > 0) { state.focusId = n.id; state.selectedId = n.id; state.query = ''; document.getElementById('search').value = ''; render(); } };
      const sum = n.annotation?.summary || n.inferred.readmeSummary || '';
      const caps = (n.codeSummary?.capabilities || []).slice(0, 3).map(c => '<span class="badge">' + escapeHtml(c) + '</span>').join('');
      card.innerHTML = '<div class="card-head"><span>' + escapeHtml(n.name) + '/</span><span class="badge">' + escapeHtml(n.inferred.role) + '</span></div>'
        + '<div class="meta">' + n.metrics.fileCount + ' files · ' + fmtBytes(n.metrics.totalBytes) + (n.healthWarnings.length ? ' · ' + n.healthWarnings.length + ' warnings' : '') + '</div>'
        + (caps ? '<div>' + caps + '</div>' : '')
        + (sum ? '<div class="summary">' + escapeHtml(sum) + '</div>' : '');
      grid.appendChild(card);
    });
    canvas.appendChild(grid);
  } else {
    const tm = document.createElement('div');
    tm.className = 'treemap';
    const total = items.reduce((s, n) => s + Math.max(1, n.metrics.totalBytes), 0) || 1;
    let x = 0;
    items.forEach(n => {
      const wPct = (Math.max(1, n.metrics.totalBytes) / total) * 100;
      const box = document.createElement('div');
      box.className = 'tm-item';
      box.style.left = x + '%';
      box.style.top = '0%';
      box.style.width = wPct + '%';
      box.style.height = '100%';
      box.style.background = lensColor(n) + '33';
      box.title = n.name + ' (' + fmtBytes(n.metrics.totalBytes) + ')';
      box.innerHTML = '<strong>' + escapeHtml(n.name) + '</strong><br><small>' + fmtBytes(n.metrics.totalBytes) + '</small>';
      box.onclick = () => { state.selectedId = n.id; render(); };
      box.ondblclick = () => { if (n.children.length > 0) { state.focusId = n.id; state.selectedId = n.id; render(); } };
      tm.appendChild(box);
      x += wPct;
    });
    canvas.appendChild(tm);
  }

  const ins = document.getElementById('inspector');
  const sumText = selected.annotation?.summary || selected.inferred.readmeSummary || 'No description';
  const cs = selected.codeSummary;
  const codeBlock = cs
    ? '<div class="section-title">Code Analysis</div>'
      + '<div class="meta">Languages: ' + escapeHtml(cs.languages.join(', ')) + ' · Fan-in: ' + cs.fanIn + ' · Fan-out: ' + cs.fanOut + '</div>'
      + '<div>' + cs.capabilities.map(c => '<span class="badge">' + escapeHtml(c) + '</span>').join('') + '</div>'
    : '';
  ins.innerHTML = '<h2 style="margin:0 0 4px;font-size:16px">' + escapeHtml(selected.name) + '/</h2>'
    + '<div class="meta">' + escapeHtml(selected.relPath || '.') + ' · Role: ' + escapeHtml(selected.inferred.role) + '</div>'
    + '<div class="section-title">Summary</div><div class="summary">' + escapeHtml(sumText) + '</div>'
    + '<div class="section-title">Metrics</div><div class="meta">' + selected.metrics.fileCount + ' files · ' + fmtBytes(selected.metrics.totalBytes) + '</div>'
    + codeBlock
    + '<div class="section-title">Diagnostics</div>'
    + (selected.healthWarnings.length ? selected.healthWarnings.map(w => '<div class="warning">' + escapeHtml(w.message) + '</div>').join('') : '<div class="meta">No warnings</div>')
    + '<div class="section-title">Direct Files (' + selected.files.length + ')</div>'
    + selected.files.slice(0, 30).map(f => '<div class="file-row"><span>' + escapeHtml(f.name) + '</span><span>' + fmtBytes(f.bytes) + '</span></div>').join('');
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

document.querySelectorAll('#view-switch button').forEach(btn => {
  btn.onclick = () => {
    state.view = btn.dataset.view;
    document.querySelectorAll('#view-switch button').forEach(b => b.classList.toggle('active', b === btn));
    render();
  };
});
document.querySelectorAll('#lens-switch button').forEach(btn => {
  btn.onclick = () => {
    state.lens = btn.dataset.lens;
    document.querySelectorAll('#lens-switch button').forEach(b => b.classList.toggle('active', b === btn));
    render();
  };
});
document.getElementById('search').addEventListener('input', (e) => { state.query = e.target.value; render(); });
window.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); document.getElementById('search').focus(); } });
render();
</script>
</body>
</html>`;
}
