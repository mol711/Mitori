import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { analyzeWorkspace } from '../src/core/analyzer.js';
import { makeFileKey } from '../src/core/code/engine.js';
import { csharpAnalyzer } from '../src/core/code/analyzers/csharp.js';
import { goAnalyzer } from '../src/core/code/analyzers/go.js';
import { pythonAnalyzer } from '../src/core/code/analyzers/python.js';
import { rustAnalyzer } from '../src/core/code/analyzers/rust.js';
import { typescriptAnalyzer } from '../src/core/code/analyzers/typescript.js';
import { cloneDefaultRules } from '../src/core/rules.js';
import { scanWorkspace } from '../src/core/scanner.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe('function-level symbol analysis', () => {
  it('extracts TS functions, class methods, object methods, docs, signatures, and roles', () => {
    const rules = cloneDefaultRules();
    const source = [
      "import { readFile } from 'node:fs/promises';",
      '',
      '/** Load configuration from disk. */',
      'export async function loadConfig(filePath: string): Promise<string> {',
      "  return readFile(filePath, 'utf8');",
      '}',
      '',
      'export function validateInput(name: string): boolean {',
      '  return name.trim().length > 0;',
      '}',
      '',
      'export class UserService {',
      '  /** Fetch current profile from API. */',
      '  async fetchProfile(userId: string) {',
      "    return fetch('/api/users/' + userId);",
      '  }',
      '',
      '  private normalize(raw: string) {',
      '    return raw.trim();',
      '  }',
      '}',
      '',
      'export const handlers = {',
      '  onSubmit(data: string) {',
      '    return validateInput(data);',
      '  },',
      '};',
    ].join('\n');

    const res = typescriptAnalyzer.analyze('src/service.ts', source, rules);

    const loadFn = res.symbols.find((s) => s.name === 'loadConfig');
    expect(loadFn).toBeDefined();
    expect(loadFn?.isAsync).toBe(true);
    expect(loadFn?.role).toBe('io-read');
    expect(loadFn?.doc).toBe('Load configuration from disk.');
    expect(loadFn?.signature).toContain('(filePath): Promise<string>');
    expect(loadFn?.endLine).toBeGreaterThan(loadFn!.line);
    expect(loadFn?.calls).toContain('readFile');
    expect(loadFn?.capabilities).toContain('fs-read');

    const validateFn = res.symbols.find((s) => s.name === 'validateInput');
    expect(validateFn?.role).toBe('validate');

    const methodFetch = res.symbols.find(
      (s) => s.name === 'fetchProfile' && s.parentName === 'UserService',
    );
    expect(methodFetch).toBeDefined();
    expect(methodFetch?.kind).toBe('method');
    expect(methodFetch?.exported).toBe(true);
    expect(methodFetch?.isAsync).toBe(true);
    expect(methodFetch?.role).toBe('data-fetch');
    expect(methodFetch?.doc).toBe('Fetch current profile from API.');
    expect(methodFetch?.calls).toContain('fetch');

    const privateMethod = res.symbols.find(
      (s) => s.name === 'normalize' && s.parentName === 'UserService',
    );
    expect(privateMethod?.exported).toBe(false);

    const objMethod = res.symbols.find(
      (s) => s.name === 'onSubmit' && s.parentName === 'handlers',
    );
    expect(objMethod).toBeDefined();
    expect(objMethod?.kind).toBe('method');
    expect(objMethod?.role).toBe('event-handler');
    expect(objMethod?.calls).toContain('validateInput');
  });

  it('extracts Python class methods, docstrings, calls, and endpoint roles', () => {
    const rules = cloneDefaultRules();
    const source = [
      'class Store:',
      '    def save_item(self, path, data):',
      '        """Persist serialized item to file."""',
      "        with open(path, 'w') as f:",
      '            f.write(data)',
      '',
      '@app.get("/api/items")',
      'async def list_items():',
      '    """List all stored items."""',
      '    return fetch_items()',
    ].join('\n');

    const res = pythonAnalyzer.analyze('app/main.py', source, rules);
    const method = res.symbols.find((s) => s.name === 'save_item');
    expect(method?.kind).toBe('method');
    expect(method?.parentName).toBe('Store');
    expect(method?.doc).toBe('Persist serialized item to file.');
    expect(method?.role).toBe('io-write');
    expect(method?.calls).toContain('write');

    const routeFn = res.symbols.find((s) => s.name === 'list_items');
    expect(routeFn?.isAsync).toBe(true);
    expect(routeFn?.role).toBe('server-route');
    expect(routeFn?.calls).toContain('fetch_items');
    expect(res.endpoints[0]?.symbol).toBe('list_items');
  });

  it('extracts Go, Rust, and C# methods with docs, calls, and roles', () => {
    const rules = cloneDefaultRules();

    const goSource = [
      'package main',
      '',
      '// ValidateToken checks whether a token is non-empty.',
      'func (s *AuthService) ValidateToken(tok string) bool {',
      '    return checkFormat(tok)',
      '}',
    ].join('\n');
    const goRes = goAnalyzer.analyze('auth/service.go', goSource, rules);
    const goSym = goRes.symbols.find((s) => s.name === 'ValidateToken');
    expect(goSym?.kind).toBe('method');
    expect(goSym?.parentName).toBe('AuthService');
    expect(goSym?.doc).toContain('ValidateToken checks whether a token is non-empty.');
    expect(goSym?.calls).toContain('checkFormat');
    expect(goSym?.role).toBe('validate');

    const rustSource = [
      'pub struct Repo;',
      'impl Repo {',
      '    /// Load bytes from storage.',
      '    pub async fn read_entry(&self) -> Vec<u8> {',
      '        read_raw()',
      '    }',
      '}',
    ].join('\n');
    const rustRes = rustAnalyzer.analyze('src/repo.rs', rustSource, rules);
    const rustSym = rustRes.symbols.find((s) => s.name === 'read_entry');
    expect(rustSym?.kind).toBe('method');
    expect(rustSym?.parentName).toBe('Repo');
    expect(rustSym?.isAsync).toBe(true);
    expect(rustSym?.doc).toBe('Load bytes from storage.');
    expect(rustSym?.role).toBe('io-read');
    expect(rustSym?.calls).toContain('read_raw');

    const csSource = [
      'namespace App.Controllers;',
      'public class ItemsController {',
      '    /// <summary>Handle item creation request.</summary>',
      '    [HttpPost("/api/items")]',
      '    public async Task CreateItem(string name) {',
      '        await SaveRecord(name);',
      '    }',
      '}',
    ].join('\n');
    const csRes = csharpAnalyzer.analyze('Controllers/ItemsController.cs', csSource, rules);
    const csSym = csRes.symbols.find((s) => s.name === 'CreateItem');
    expect(csSym?.kind).toBe('method');
    expect(csSym?.parentName).toBe('ItemsController');
    expect(csSym?.isAsync).toBe(true);
    expect(csSym?.doc).toBe('Handle item creation request.');
    expect(csSym?.role).toBe('server-route');
    expect(csSym?.calls).toContain('SaveRecord');
    expect(csRes.endpoints[0]?.symbol).toBe('CreateItem');
  });

  it('computes same-file and cross-file calledBy reverse links in analyzeCodebase', async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'mitori-sym-calls-'));
    tempDirs.push(tmp);
    await mkdir(path.join(tmp, 'src'), { recursive: true });

    await writeFile(
      path.join(tmp, 'src', 'math.ts'),
      [
        'export function normalizeNum(v: number): number {',
        '  return Math.max(0, v);',
        '}',
        '',
        'export function computeScore(v: number): number {',
        '  return normalizeNum(v) * 2;',
        '}',
      ].join('\n'),
    );

    await writeFile(
      path.join(tmp, 'src', 'main.ts'),
      [
        "import { computeScore } from './math.js';",
        '',
        'export function main() {',
        '  return computeScore(5);',
        '}',
      ].join('\n'),
    );

    const { map, rootAbsPaths } = await scanWorkspace([tmp], {
      useGitignore: false,
      usePresets: true,
      maxDepth: 6,
    });
    const analyzed = await analyzeWorkspace(map, rootAbsPaths, {});
    const rootId = analyzed.roots[0].id;
    const codeAnalysis = analyzed.codeAnalysis!;

    const mathFile = codeAnalysis.files[makeFileKey(rootId, 'src/math.ts')];
    const normalizeSym = mathFile.symbols.find((s) => s.name === 'normalizeNum');
    const scoreSym = mathFile.symbols.find((s) => s.name === 'computeScore');

    expect(normalizeSym?.calledBy).toContain('computeScore');
    expect(scoreSym?.calledBy).toContain('main.ts:main');
  });
});
