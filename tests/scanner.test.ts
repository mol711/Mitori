import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { scanWorkspace } from '../src/core/scanner.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mitori-scan-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe('scanWorkspace', () => {
  it('scans multiple roots, detects markers, extracts README, and excludes presets', async () => {
    const rootA = await makeTempDir();
    const rootB = await makeTempDir();

    await mkdir(path.join(rootA, 'src'), { recursive: true });
    await mkdir(path.join(rootA, 'node_modules', 'pkg'), { recursive: true });
    await writeFile(path.join(rootA, 'package.json'), '{"name":"sample"}', 'utf8');
    await writeFile(
      path.join(rootA, 'README.md'),
      '# Sample App\n\n[![badge](https://example.com/b.svg)](https://example.com)\n\nA concise sample project overview.\n',
      'utf8',
    );
    await writeFile(path.join(rootA, 'src', 'main.ts'), 'export const x = 1;\n', 'utf8');
    await writeFile(path.join(rootA, 'node_modules', 'pkg', 'index.js'), 'module.exports = {};\n', 'utf8');

    await mkdir(path.join(rootB, 'docs'), { recursive: true });
    await writeFile(path.join(rootB, 'docs', 'guide.md'), '# Guide\nHello\n', 'utf8');

    const { map, rootAbsPaths } = await scanWorkspace([rootA, rootB]);

    expect(map.roots).toHaveLength(2);
    expect(Object.keys(rootAbsPaths)).toHaveLength(2);

    const a = map.roots[0];
    expect(a.rootNode.inferred.markers).toContain('Node');
    expect(a.rootNode.inferred.markers).toContain('README');
    expect(a.rootNode.inferred.readmeSummary).toBe('A concise sample project overview.');
    expect(a.rootNode.ignoredChildCount).toBe(1);
    expect(a.rootNode.children.map((c) => c.name)).toEqual(['src']);
    expect(a.rootNode.children[0].files[0].category).toBe('code');

    const b = map.roots[1];
    expect(b.rootNode.children[0].name).toBe('docs');
    expect(b.rootNode.children[0].files[0].category).toBe('doc');
  });

  it('skips symbolic links safely without traversing loops', async () => {
    const root = await makeTempDir();
    const target = path.join(root, 'real');
    await mkdir(target, { recursive: true });
    await writeFile(path.join(target, 'a.txt'), 'ok', 'utf8');

    try {
      await symlink(root, path.join(target, 'loop'), 'dir');
    } catch {
      // On environments where directory symlink creation is restricted, skip symlink creation check
      return;
    }

    const { map } = await scanWorkspace([root]);
    const realNode = map.roots[0].rootNode.children.find((c) => c.name === 'real');
    expect(realNode).toBeDefined();
    expect(realNode?.children).toHaveLength(0);
  });
});
