import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { isAllowedHost, isAllowedOrigin, isValidSessionToken } from '../src/cli/server.js';
import { analyzeWorkspace } from '../src/core/analyzer.js';
import { makeFileKey } from '../src/core/code/engine.js';
import { resolveSystemBinary } from '../src/core/exec-safe.js';
import { exportStandaloneHtml, exportStructureMarkdown, sanitizeMapForExport } from '../src/core/exporter.js';
import {
  cloneDefaultRules,
  exportRulesToRoot,
  isLikelyUnsafeRegex,
  loadRules,
  validateAndNormalizeRules,
} from '../src/core/rules.js';
import { makeFolderId, scanWorkspace } from '../src/core/scanner.js';
import {
  assertNotSymlink,
  exportYamlToRoot,
  isRegularNonSymlinkFile,
  loadAnnotations,
  saveAnnotation,
} from '../src/core/store.js';

const execFileAsync = promisify(execFile);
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

describe('security hardening and bug regressions', () => {
  it('validates Host, Origin, and timing-safe session tokens', () => {
    expect(isAllowedHost('127.0.0.1:4173', 4173)).toBe(true);
    expect(isAllowedHost('localhost:4173', 4173)).toBe(true);
    expect(isAllowedHost('evil.example.com:4173', 4173)).toBe(false);
    expect(isAllowedHost('127.0.0.1:9999', 4173)).toBe(false);
    expect(isAllowedHost(undefined, 4173)).toBe(false);

    expect(isAllowedOrigin(undefined, 4173)).toBe(true);
    expect(isAllowedOrigin('http://127.0.0.1:4173', 4173)).toBe(true);
    expect(isAllowedOrigin('http://localhost:4173', 4173)).toBe(true);
    expect(isAllowedOrigin('https://attacker.example', 4173)).toBe(false);
    expect(isAllowedOrigin('http://127.0.0.1:4174', 4173)).toBe(false);

    expect(isValidSessionToken('secret123', 'secret123')).toBe(true);
    expect(isValidSessionToken('secret124', 'secret123')).toBe(false);
    expect(isValidSessionToken('short', 'secret123')).toBe(false);
    expect(isValidSessionToken(undefined, 'secret123')).toBe(false);
  });

  it('never resolves system binaries from process.cwd()', () => {
    const gitBin = resolveSystemBinary('git');
    if (gitBin) {
      expect(path.isAbsolute(gitBin)).toBe(true);
      expect(path.dirname(gitBin).toLowerCase()).not.toBe(process.cwd().toLowerCase());
    }
  });

  it('keeps analyzeWorkspace immutable and idempotent across repeated runs', async () => {
    const root = await makeTempDir('mitori-idempotent-');
    await mkdir(path.join(root, 'src'), { recursive: true });
    await writeFile(path.join(root, 'src', 'a.ts'), 'export const a = 1;\n', 'utf8');
    await writeFile(path.join(root, 'src', 'b.ts'), 'export const b = 2;\n', 'utf8');
    await writeFile(path.join(root, 'README.md'), '# App\nHello\n', 'utf8');

    const { map, rootAbsPaths } = await scanWorkspace([root]);
    const run1 = await analyzeWorkspace(map, rootAbsPaths, {});
    const run2 = await analyzeWorkspace(run1, rootAbsPaths, {});
    const run3 = await analyzeWorkspace(run2, rootAbsPaths, {}, { reuseCodeAnalysis: true });

    expect(run3.roots[0].rootNode.metrics.categoryBreakdown).toEqual({
      code: 2,
      doc: 1,
      media: 0,
      config: 0,
      other: 0,
    });
  });

  it('rejects ReDoS patterns (nested quantifiers, quantified alternations, backreferences) and invalid threshold ordering', () => {
    expect(isLikelyUnsafeRegex('(a+)+')).toBe(true);
    expect(isLikelyUnsafeRegex('([a-z]*)*')).toBe(true);
    expect(isLikelyUnsafeRegex('(a|aa)+')).toBe(true);
    expect(isLikelyUnsafeRegex('([a-z]+)\\1')).toBe(true);
    expect(isLikelyUnsafeRegex('.*foo.*')).toBe(true);
    expect(isLikelyUnsafeRegex('^node:fs$')).toBe(false);

    // Default rules must pass validation cleanly
    expect(validateAndNormalizeRules(cloneDefaultRules()).ok).toBe(true);

    const badRegexRules = cloneDefaultRules();
    badRegexRules.capabilities[0].callPatterns.push('(a|aa)+');
    expect(validateAndNormalizeRules(badRegexRules).ok).toBe(false);

    const badThresholdRules = cloneDefaultRules();
    badThresholdRules.health.crowdedWarningFiles = 100;
    badThresholdRules.health.crowdedHighFiles = 50;
    expect(validateAndNormalizeRules(badThresholdRules).ok).toBe(false);
  });

  it('backs up corrupt external store instead of silently wiping annotations', async () => {
    const storeDir = await makeTempDir('mitori-corrupt-store-');
    process.env.MITORI_STORE_DIR = storeDir;
    const annDir = path.join(storeDir, 'annotations');
    await mkdir(annDir, { recursive: true });
    const wsId = 'corruptws123';
    const storeFile = path.join(annDir, `${wsId}.json`);
    await writeFile(storeFile, '{corrupt json', 'utf8');

    await saveAnnotation(wsId, 'r1:src', { summary: 'Recovered', tags: ['safe'] });
    const files = await readdir(annDir);
    expect(files.some((f) => f.startsWith(`${wsId}.json.corrupt.`))).toBe(true);
    const loaded = await loadAnnotations(wsId, {});
    expect(loaded['r1:src']?.summary).toBe('Recovered');
  });

  it('uses smart tombstones for .mitori.yaml so updated repo notes reappear and non-YAML deletes leave no tombstones', async () => {
    const root = await makeTempDir('mitori-tombstone-root-');
    const storeDir = await makeTempDir('mitori-tombstone-store-');
    process.env.MITORI_STORE_DIR = storeDir;

    await mkdir(path.join(root, 'docs'), { recursive: true });
    await mkdir(path.join(root, 'src'), { recursive: true });
    await writeFile(
      path.join(root, '.mitori.yaml'),
      'version: 1\nfolders:\n  docs:\n    summary: Repo v1\n    status: active\n    tags:\n      - docs\n',
      'utf8',
    );

    const { map, rootAbsPaths } = await scanWorkspace([root]);
    const docsId = makeFolderId(map.roots[0].id, 'docs');
    const srcId = makeFolderId(map.roots[0].id, 'src');

    expect((await loadAnnotations(map.id, rootAbsPaths))[docsId]?.summary).toBe('Repo v1');

    // Delete docs (from .mitori.yaml) -> suppressed while repo hash matches v1
    await saveAnnotation(map.id, docsId, { tags: [] }, rootAbsPaths);
    expect((await loadAnnotations(map.id, rootAbsPaths))[docsId]).toBeUndefined();

    // Save & delete src (not in .mitori.yaml) -> cleanly deleted with no tombstone
    await saveAnnotation(map.id, srcId, { summary: 'Temp', tags: [] }, rootAbsPaths);
    await saveAnnotation(map.id, srcId, { tags: [] }, rootAbsPaths);
    const rawStore = JSON.parse(
      await readFile(path.join(storeDir, 'annotations', `${map.id}.json`), 'utf8'),
    ) as Record<string, unknown>;
    expect(rawStore[srcId]).toBeUndefined();

    // Team updates .mitori.yaml to v2 -> updated note resurfaces automatically
    await writeFile(
      path.join(root, '.mitori.yaml'),
      'version: 1\nfolders:\n  docs:\n    summary: Repo v2\n    status: active\n    tags:\n      - docs\n',
      'utf8',
    );
    expect((await loadAnnotations(map.id, rootAbsPaths))[docsId]?.summary).toBe('Repo v2');
  });

  it('unconditionally rejects non-regular directory paths in assertNotSymlink and isRegularNonSymlinkFile', async () => {
    const dir = await makeTempDir('mitori-nonreg-');
    await expect(assertNotSymlink(dir)).rejects.toThrow(/non-regular|symlink/i);
    expect(await isRegularNonSymlinkFile(dir)).toBe(false);
  });

  it('rejects symlinks for .mitori.yaml and .mitori.rules.json reads and writes', async () => {
    const root = await makeTempDir('mitori-sym-root-');
    const outside = await makeTempDir('mitori-sym-outside-');
    const outsideFile = path.join(outside, 'secret.txt');
    await writeFile(outsideFile, 'DO_NOT_OVERWRITE', 'utf8');

    try {
      await symlink(outsideFile, path.join(root, '.mitori.yaml'), 'file');
      await symlink(outsideFile, path.join(root, '.mitori.rules.json'), 'file');
    } catch {
      return;
    }

    const { map, rootAbsPaths } = await scanWorkspace([root]);
    const rootId = map.roots[0].id;

    const anns = await loadAnnotations(map.id, rootAbsPaths);
    expect(Object.keys(anns)).toHaveLength(0);
    const loadedRules = await loadRules(map.id, rootAbsPaths, { trustRepoRules: true });
    expect(loadedRules.source).toBe('default');

    await expect(exportYamlToRoot(root, rootId, {})).rejects.toThrow(/symlink/i);
    await expect(exportRulesToRoot(root, cloneDefaultRules())).rejects.toThrow(/symlink/i);
    expect(await readFile(outsideFile, 'utf8')).toBe('DO_NOT_OVERWRITE');
  });

  it('collects Git timestamps accurately for repo subfolders and non-ASCII paths', async () => {
    const gitBin = resolveSystemBinary('git');
    if (!gitBin) return;

    const repoRoot = await makeTempDir('mitori-git-sub-');
    const subRoot = path.join(repoRoot, 'packages', 'app');
    await mkdir(path.join(subRoot, '資料'), { recursive: true });
    await writeFile(path.join(subRoot, '資料', '設計.md'), '# Design\n', 'utf8');

    await execFileAsync(gitBin, ['-C', repoRoot, 'init']);
    await execFileAsync(gitBin, ['-C', repoRoot, 'config', 'user.email', 'test@example.com']);
    await execFileAsync(gitBin, ['-C', repoRoot, 'config', 'user.name', 'Test']);
    await execFileAsync(gitBin, ['-C', repoRoot, 'add', '.']);
    await execFileAsync(gitBin, ['-C', repoRoot, 'commit', '-m', 'init']);

    const { map } = await scanWorkspace([subRoot]);
    const docsChild = map.roots[0].rootNode.children.find((c) => c.name === '資料');
    expect(docsChild?.metrics.gitLastCommitAt).toBeDefined();
  });

  it('preserves template URLs, regex literals, JSX apostrophes, detects API wrappers, excludes type-only flows, and avoids parent-child cycles', async () => {
    const root = await makeTempDir('mitori-ts-accuracy-');
    await mkdir(path.join(root, 'src', 'core', 'sub'), { recursive: true });
    await mkdir(path.join(root, 'src', 'web'), { recursive: true });
    await mkdir(path.join(root, 'src', 'cli'), { recursive: true });
    await mkdir(path.join(root, 'src', 'shared'), { recursive: true });

    await writeFile(
      path.join(root, 'src', 'shared', 'types.ts'),
      'export interface Item { id: string; }\n',
      'utf8',
    );
    await writeFile(
      path.join(root, 'src', 'core', 'entry.ts'),
      `import type { Item } from '../shared/types.js';
import { childFn } from './sub/child.js';
// Do not trigger fetch or spawn in comments
export function run(x: Item): string {
  const url = \`http://example.com/\${x.id}\`;
  const re = /https?:\\/\\//;
  return re.test(url) ? childFn() : '';
}
`,
      'utf8',
    );
    await writeFile(
      path.join(root, 'src', 'core', 'sub', 'child.ts'),
      `import type { Item } from '../../shared/types.js';
import { run } from '../entry.js';
export function childFn(): string { return String(typeof run); }
`,
      'utf8',
    );
    await writeFile(
      path.join(root, 'src', 'web', 'App.tsx'),
      `import type { Item } from '../shared/types.js';
import { useState } from 'react';
async function postJson(url: string, body: unknown) {
  return fetch(url, { method: 'POST', body: JSON.stringify(body) });
}
export function App() {
  const [ok] = useState(true);
  const save = () => postJson('/api/save', { ok });
  return <div>It don't break {String(save)}</div>;
}
`,
      'utf8',
    );
    await writeFile(
      path.join(root, 'src', 'cli', 'server.ts'),
      `import http from 'node:http';
export function start() {
  return http.createServer((req, res) => {
    const urlPath = req.url || '/';
    if (req.method === 'POST' && urlPath === '/api/save') res.end('ok');
  });
}
`,
      'utf8',
    );

    const { map, rootAbsPaths } = await scanWorkspace([root]);
    const analyzed = await analyzeWorkspace(map, rootAbsPaths, {});
    const rootId = analyzed.roots[0].id;
    const code = analyzed.codeAnalysis!;

    // 1. Wrapper call postJson('/api/save') matched to server
    expect(code.apiBridges.some((b) => b.routePath === '/api/save' && b.method === 'POST')).toBe(true);

    // 2. App.tsx is classified as ui-entry, NOT CLI
    const appFlow = code.flows.find((f) => f.entryFileRelPath === 'src/web/App.tsx');
    expect(appFlow?.kind).toBe('ui-entry');
    expect(appFlow?.label.startsWith('UI:')).toBe(true);

    // 3. Type-only import (shared/types.ts) is NOT in ExecutionFlow steps and NOT flagged orphan
    expect(appFlow?.steps.some((s) => s.fileRelPath === 'src/shared/types.ts')).toBe(false);
    expect(code.files[makeFileKey(rootId, 'src/shared/types.ts')]?.isOrphan).toBe(false);

    // 4. Template literal / regex / JSX apostrophe did not break comment stripping
    expect(code.files[makeFileKey(rootId, 'src/core/entry.ts')]?.capabilities).toEqual(['pure']);
  });

  it('escapes Markdown injection vectors and anonymizes host-path hashes on export', async () => {
    const root = await makeTempDir('mitori-export-sec-');
    await mkdir(path.join(root, 'src'), { recursive: true });
    await writeFile(
      path.join(root, 'src', 'index.ts'),
      `import { a } from './a.js';
import { b } from './b.js';
export function main() { return a() + b(); }
`,
      'utf8',
    );
    await writeFile(path.join(root, 'src', 'a.ts'), 'export const a = () => 1;\n', 'utf8');
    await writeFile(path.join(root, 'src', 'b.ts'), 'export const b = () => 2;\n', 'utf8');

    const { map, rootAbsPaths } = await scanWorkspace([root]);
    const rawRootId = map.roots[0].id;
    const analyzed = await analyzeWorkspace(map, rootAbsPaths, {
      [`${rawRootId}:src`]: {
        summary: 'Code ```fence``` | <script>alert(1)</script>',
        tags: [],
      },
    });

    const sanitized = sanitizeMapForExport(analyzed);
    expect(sanitized.id).toBe('workspace');
    expect(sanitized.roots[0].id).toBe('r1');

    // Inject unsafe HTML / pipe characters in root displayPath & diagnostic detail
    analyzed.name = 'ws <script>alert(1)</script>';
    analyzed.roots[0].displayPath = 'app|pipe<tag>';

    const md = exportStructureMarkdown(analyzed);
    expect(md).toContain('s0 -->|import| s1');
    expect(md).toContain('s0 -->|import| s2');
    expect(md).not.toContain('s1 -->|import| s2');
    expect(md).toContain('# Workspace Structure: ws &lt;script&gt;alert(1)&lt;/script&gt;');
    expect(md).toContain('| app\\|pipe&lt;tag&gt; |');
    expect(md).toContain("'''fence'''");

    const html = exportStandaloneHtml(analyzed);
    expect(html).toContain('Content-Security-Policy');
    expect(html).not.toContain(rawRootId);
  });
});
