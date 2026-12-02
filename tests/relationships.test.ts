import { expect, it } from 'vitest';
import type { FileCodeAnalysis, WorkspaceCodeAnalysis } from '../src/shared/types.js';
import { buildRelationships, layoutRelationships, type RelationshipNode } from '../src/web/lib/relationships.js';

function file(rootId: string, fileRelPath: string): FileCodeAnalysis {
  return { fileKey: `${rootId}::${fileRelPath}`, rootId, fileRelPath, folderId: `${rootId}:.`,
    language: 'TypeScript', analyzerId: 'typescript', imports: [], exports: [], symbols: [], capabilities: ['pure'],
    endpoints: [], apiCalls: [], isEntryPoint: false, entryKinds: [], isOrphan: false, fanIn: 0, fanOut: 0 };
}
it('keeps type references separate, includes isolated files, and joins API bridges across roots', () => {
  const client = file('a', 'main.ts'), types = file('a', 'types.ts'), server = file('b', 'main.ts'), isolated = file('b', 'isolated.ts');
  client.imports = [{ specifier: './types', symbols: ['Item'], kind: 'type', targetFileRelPath: 'types.ts' }, { specifier: './missing', symbols: [], kind: 'static', targetFileRelPath: 'missing.ts' }];
  const code: WorkspaceCodeAnalysis = { files: Object.fromEntries([client, types, server, isolated].map(f => [f.fileKey, f])), flows: [], cycles: [], ruleSource: 'default', apiBridges: [{ method: 'GET', routePath: '/api/items', clientRootId: 'a', clientFolderId: 'a:.', clientFileRelPath: 'main.ts', serverRootId: 'b', serverFolderId: 'b:.', serverFileRelPath: 'main.ts' }] };
  const graph = buildRelationships('file', [], [], code);
  expect(graph.nodes).toHaveLength(4);
  expect(graph.edges.map(e => [e.from, e.to, e.kind])).toEqual([['a::main.ts', 'a::types.ts', 'type'], ['a::main.ts', 'b::main.ts', 'api']]);
});
it('lays out cycles together, places their dependencies later, and does not overlap nodes', () => {
  const nodes: RelationshipNode[] = ['a', 'b', 'c', 'isolated'].map(id => ({ id, label: id, path: id, folderId: 'r:.', rootId: 'r', language: 'TS', capabilities: ['pure'], orphan: false }));
  const graph = { nodes, edges: [['a', 'b'], ['b', 'a'], ['b', 'c']].map(([from, to]) => ({ id: `${from}-${to}`, from, to, kind: 'import' as const, label: '', circular: false })) };
  const layout = layoutRelationships(graph);
  expect(layout.positions.get('a')!.x).toBe(layout.positions.get('b')!.x);
  expect(layout.positions.get('c')!.x).toBeGreaterThan(layout.positions.get('b')!.x);
  expect(new Set([...layout.positions.values()].map(p => `${p.x}:${p.y}`)).size).toBe(4);
  expect(layoutRelationships(graph).positions).toEqual(layout.positions);
  expect(layoutRelationships({ nodes: [], edges: [] }).width).toBeGreaterThan(0);
});
