import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { analyzeWorkspace } from '../src/core/analyzer.js';
import { makeFolderId, scanWorkspace } from '../src/core/scanner.js';
import { exportYamlToRoot, loadAnnotations, saveAnnotation } from '../src/core/store.js';

const tempDirs: string[] = [];
const prevStoreDir = process.env.MITORI_STORE_DIR;

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  process.env.MITORI_STORE_DIR = prevStoreDir;
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe('analyzeWorkspace and store', () => {
  it('infers roles, detects clutter warnings, discovers markdown links, and merges annotations', async () => {
    const root = await makeTempDir('mitori-analyze-');
    const storeDir = await makeTempDir('mitori-store-');
    process.env.MITORI_STORE_DIR = storeDir;

    await mkdir(path.join(root, 'docs'), { recursive: true });
    await mkdir(path.join(root, 'src'), { recursive: true });
    await mkdir(path.join(root, 'messy'), { recursive: true });
    await mkdir(path.join(root, 'a', 'b', 'c', 'd', 'e', 'f'), { recursive: true });

    await writeFile(path.join(root, 'docs', 'overview.md'), 'See [source](../src/index.ts)\n', 'utf8');
    await writeFile(path.join(root, 'src', 'index.ts'), 'export const ok = true;\n', 'utf8');
    await writeFile(path.join(root, 'a', 'b', 'c', 'd', 'e', 'f', 'deep.txt'), 'deep', 'utf8');

    // Mixed concerns: 3 code + 3 media files + crowded check? 30 files triggers crowded
    for (let i = 0; i < 3; i++) {
      await writeFile(path.join(root, 'messy', `file${i}.ts`), 'const x = 1;', 'utf8');
      await writeFile(path.join(root, 'messy', `img${i}.png`), 'png', 'utf8');
    }
    for (let i = 0; i < 25; i++) {
      await writeFile(path.join(root, 'messy', `note${i}.txt`), 'txt', 'utf8');
    }

    const { map, rootAbsPaths } = await scanWorkspace([root]);
    const rootId = map.roots[0].id;
    const docsId = makeFolderId(rootId, 'docs');
    const srcId = makeFolderId(rootId, 'src');

    await saveAnnotation(map.id, docsId, {
      summary: 'Architecture notes',
      status: 'active',
      tags: ['design'],
      pinned: true,
    });
    const annotations = await loadAnnotations(map.id, rootAbsPaths);
    await exportYamlToRoot(root, rootId, annotations);

    const analyzed = await analyzeWorkspace(map, rootAbsPaths, annotations);
    const docsNode = analyzed.roots[0].rootNode.children.find((c) => c.name === 'docs');
    const messyNode = analyzed.roots[0].rootNode.children.find((c) => c.name === 'messy');
    const srcNode = analyzed.roots[0].rootNode.children.find((c) => c.name === 'src');

    expect(docsNode?.inferred.role).toBe('docs');
    expect(docsNode?.annotation?.summary).toBe('Architecture notes');
    expect(docsNode?.annotation?.pinned).toBe(true);
    expect(srcNode?.inferred.role).toBe('source');

    const messyCodes = messyNode?.healthWarnings.map((w) => w.code) ?? [];
    expect(messyCodes).toContain('mixed-concerns');
    expect(messyCodes).toContain('crowded');
    expect(messyCodes).toContain('undocumented-large');

    expect(analyzed.edges).toEqual([
      { fromId: docsId, toId: srcId, kind: 'markdown-link', count: 1 },
    ]);

    // Verify .mitori.yaml reloads cleanly even without external store
    const emptyStore = await makeTempDir('mitori-empty-store-');
    process.env.MITORI_STORE_DIR = emptyStore;
    const reloaded = await loadAnnotations(map.id, rootAbsPaths);
    expect(reloaded[docsId]?.summary).toBe('Architecture notes');
  });
});
