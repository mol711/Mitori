import type { CapabilityTag, FolderNode, RelationEdge, WorkspaceCodeAnalysis } from '../../shared/types.js';

export interface RelationshipNode {
  id: string;
  label: string;
  path: string;
  rootId: string;
  folderId: string;
  language: string;
  capabilities: CapabilityTag[];
  orphan: boolean;
}
export interface RelationshipEdge {
  id: string;
  from: string;
  to: string;
  kind: 'import' | 'type' | 'api';
  label: string;
  circular: boolean;
}
export interface RelationshipGraph { nodes: RelationshipNode[]; edges: RelationshipEdge[] }

export function buildRelationships(
  mode: 'file' | 'folder', folders: FolderNode[], edges: RelationEdge[], code?: WorkspaceCodeAnalysis,
): RelationshipGraph {
  if (mode === 'folder') {
    const nodes: RelationshipNode[] = folders.filter(f => f.codeSummary).map(f => ({
      id: f.id, label: f.name, path: f.relPath || '.', rootId: f.rootId, folderId: f.id,
      language: f.codeSummary!.languages.join(' / '), capabilities: f.codeSummary!.capabilities, orphan: false,
    }));
    const ids = new Set(nodes.map(n => n.id));
    return { nodes, edges: edges.filter(e => e.kind !== 'markdown-link' && ids.has(e.fromId) && ids.has(e.toId)).map((e, i) => ({
      id: `folder:${i}`, from: e.fromId, to: e.toId, kind: e.kind === 'api-bridge' ? 'api' : 'import',
      label: e.symbols?.join(', ') || `${e.count}`, circular: Boolean(e.isCircular),
    })) };
  }
  const files = Object.values(code?.files ?? {});
  const nodes: RelationshipNode[] = files.map(f => ({
    id: f.fileKey, label: f.fileRelPath.split('/').pop()!, path: f.fileRelPath, rootId: f.rootId,
    folderId: f.folderId, language: f.language, capabilities: f.capabilities, orphan: f.isOrphan,
  }));
  const ids = new Set(nodes.map(n => n.id));
  const cycleGroups = (code?.cycles ?? []).filter(c => c.scope === 'file').map(c => new Set(c.nodes));
  const relationships = new Map<string, RelationshipEdge>();
  for (const f of files) {
    for (const imp of f.imports) {
      if (!imp.targetFileRelPath) continue;
      const target = `${f.rootId}::${imp.targetFileRelPath}`;
      if (!ids.has(target) || target === f.fileKey) continue;
      const kind = imp.kind === 'type' ? 'type' : 'import';
      const id = `${f.fileKey}>${target}:${kind}`;
      const previous = relationships.get(id);
      relationships.set(id, { id, from: f.fileKey, to: target, kind,
        label: [...new Set([...(previous?.label.split(', ').filter(Boolean) ?? []), ...imp.symbols])].join(', '),
        circular: kind !== 'type' && cycleGroups.some(group => group.has(f.fileKey) && group.has(target)),
      });
    }
  }
  for (const bridge of code?.apiBridges ?? []) {
    const from = `${bridge.clientRootId}::${bridge.clientFileRelPath}`;
    const to = `${bridge.serverRootId}::${bridge.serverFileRelPath}`;
    if (!ids.has(from) || !ids.has(to)) continue;
    const id = `${from}>${to}:api:${bridge.method}:${bridge.routePath}`;
    relationships.set(id, { id, from, to, kind: 'api', label: `${bridge.method} ${bridge.routePath}`, circular: false });
  }
  return { nodes, edges: [...relationships.values()] };
}

// Condense strongly connected components before assigning layers: cycles remain together.
export function layoutRelationships(graph: RelationshipGraph) {
  const adjacency = new Map(graph.nodes.map(n => [n.id, new Set<string>()]));
  for (const edge of graph.edges) if (adjacency.has(edge.from) && adjacency.has(edge.to)) adjacency.get(edge.from)!.add(edge.to);
  let nextIndex = 0;
  const indices = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const active = new Set<string>();
  const groups: string[][] = [];
  const visit = (id: string) => {
    indices.set(id, nextIndex); low.set(id, nextIndex++); stack.push(id); active.add(id);
    for (const target of adjacency.get(id) ?? []) {
      if (!indices.has(target)) { visit(target); low.set(id, Math.min(low.get(id)!, low.get(target)!)); }
      else if (active.has(target)) low.set(id, Math.min(low.get(id)!, indices.get(target)!));
    }
    if (low.get(id) === indices.get(id)) {
      const group: string[] = [];
      let member: string;
      do { member = stack.pop()!; active.delete(member); group.push(member); } while (member !== id);
      groups.push(group.sort());
    }
  };
  for (const id of [...adjacency.keys()].sort()) if (!indices.has(id)) visit(id);
  const groupById = new Map(groups.flatMap((group, i) => group.map(id => [id, i] as const)));
  const groupAdj = groups.map(() => new Set<number>());
  const inDegree = groups.map(() => 0);
  const layers = groups.map(() => 0);
  for (const edge of graph.edges) {
    const from = groupById.get(edge.from), to = groupById.get(edge.to);
    if (from === undefined || to === undefined || from === to || groupAdj[from].has(to)) continue;
    groupAdj[from].add(to); inDegree[to]++;
  }
  const queue = groups.flatMap((_, i) => inDegree[i] === 0 ? [i] : []);
  for (let i = 0; i < queue.length; i++) {
    const from = queue[i];
    for (const to of groupAdj[from]) {
      layers[to] = Math.max(layers[to], layers[from] + 1);
      if (--inDegree[to] === 0) queue.push(to);
    }
  }
  const columns = new Map<number, RelationshipNode[]>();
  for (const node of graph.nodes) {
    const layer = Math.min(5, layers[groupById.get(node.id)!]);
    columns.set(layer, [...(columns.get(layer) ?? []), node]);
  }
  const positions = new Map<string, { x: number; y: number }>();
  let maxRows = 1;
  for (const [layer, nodes] of columns) {
    nodes.sort((a, b) => a.path.localeCompare(b.path) || a.id.localeCompare(b.id));
    maxRows = Math.max(maxRows, nodes.length);
    nodes.forEach((node, row) => positions.set(node.id, { x: 52 + layer * 320, y: 52 + row * 126 }));
  }
  return { positions, width: Math.max(640, 104 + (Math.max(0, ...columns.keys()) + 1) * 320 - 80),
    height: Math.max(380, 104 + maxRows * 126 - 30), nodeWidth: 240, nodeHeight: 96 };
}
