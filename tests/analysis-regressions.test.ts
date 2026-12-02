import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { afterEach, expect, it } from 'vitest';
import { analyzeWorkspace } from '../src/core/analyzer.js';
import { scanWorkspace } from '../src/core/scanner.js';

const directories: string[] = [];
afterEach(async () => {
  for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true });
});
async function analyze(files: Record<string, string>) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'mitori-regression-'));
  directories.push(root);
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await writeFile(path.join(root, rel), text);
  }
  const scan = await scanWorkspace([root]);
  return (await analyzeWorkspace(scan.map, scan.rootAbsPaths, {})).codeAnalysis!;
}

it('matches colon and brace route parameters while preserving literal punctuation and HTTP methods', async () => {
  const code = await analyze({
    'server/index.ts': `app.get('/api/users/:id', handler); app.post('/api/items/{item}', handler); app.get('/api/v1.0/:id', handler);`,
    'client/main.ts': `fetch('/api/users/123'); fetch('/api/items/42', { method: 'POST' }); fetch('/api/v1X0/42'); fetch('/api/items/43'); fetch('/api/users/a/b');`,
  });
  expect(code.apiBridges.map(b => `${b.method} ${b.routePath}`).sort()).toEqual(['GET /api/users/:id', 'POST /api/items/{item}']);
});

it('excludes inline type imports and re-exports from runtime cycles, retaining mixed runtime imports', async () => {
  const code = await analyze({
    'a/index.ts': `import { type B } from '../b/index.js'; export { type B } from '../b/index.js'; export interface A { b: B }`,
    'b/index.ts': `import { type A } from '../a/index.js'; export interface B { a: A }`,
    'mixed/main.ts': `import { type A, run } from './lib.js'; run();`,
    'mixed/lib.ts': `export interface A {} export function run() {}`,
  });
  expect(code.cycles).toEqual([]);
  const files = Object.values(code.files);
  expect(files.find(f => f.fileRelPath === 'a/index.ts')!.imports.every(i => i.kind === 'type')).toBe(true);
  expect(files.find(f => f.fileRelPath === 'mixed/main.ts')!.imports[0].kind).toBe('static');
  expect(files.find(f => f.fileRelPath === 'mixed/main.ts')!.imports[0].symbols).toEqual(['run']);
  expect(files.find(f => f.fileRelPath === 'b/index.ts')!.isOrphan).toBe(false);
});

it('resolves C# references in the same namespace and multiple used types without depending on unrelated types', async () => {
  const code = await analyze({
    'app/Program.cs': 'using Services;\nnamespace Demo;\npublic class Program {\n public static void Main() { new Worker(); new Store(); new Cache(); }\n}',
    'app/Worker.cs': 'namespace Demo;\npublic class Worker {}',
    'services/Store.cs': 'namespace Services;\npublic class Store {}',
    'services/Cache.cs': 'namespace Services;\npublic class Cache {}',
    'services/Unused.cs': 'namespace Services;\npublic class Unused {}',
  });
  const files = Object.values(code.files);
  const program = files.find(f => f.fileRelPath === 'app/Program.cs')!;
  expect([...new Set(program.imports.flatMap(i => i.targetFileRelPath ? [i.targetFileRelPath] : []))].sort())
    .toEqual(['app/Worker.cs', 'services/Cache.cs', 'services/Store.cs']);
  expect(files.find(f => f.fileRelPath === 'app/Worker.cs')!.isOrphan).toBe(false);
  expect(files.find(f => f.fileRelPath === 'services/Unused.cs')!.isOrphan).toBe(true);
});

it('resolves Python package initializers and all imported submodules, including src layout', async () => {
  const code = await analyze({
    'main.py': 'from pkg import a, b\nfrom tools import helper, extra\n',
    'pkg/__init__.py': '# package', 'pkg/a.py': 'value = 1', 'pkg/b.py': 'value = 2',
    'src/tools/helper.py': 'value = 3', 'src/tools/extra.py': 'value = 4',
  });
  const files = Object.values(code.files);
  const targets = files.find(f => f.fileRelPath === 'main.py')!.imports.map(i => i.targetFileRelPath).sort();
  expect(targets).toEqual(['pkg/__init__.py', 'pkg/a.py', 'pkg/b.py', 'src/tools/extra.py', 'src/tools/helper.py']);
  expect(files.filter(f => f.fileRelPath !== 'main.py').every(f => !f.isOrphan)).toBe(true);
});

it('reports partial source reads and omitted flows instead of silently presenting them as complete', async () => {
  const files: Record<string, string> = { 'large.ts': `//${'x'.repeat(256 * 1024)}\nexport const pastLimit = 1;` };
  for (let i = 0; i < 42; i++) files[`entry${i}/main.ts`] = 'export function main() {}';
  const code = await analyze(files);
  expect(code.coverage).toMatchObject({ eligibleFiles: 43, analyzedFiles: 43, omittedFiles: 0, truncatedFiles: 1, unreadableFiles: 0, omittedFlows: 2 });
  expect(code.flows).toHaveLength(40);
});
