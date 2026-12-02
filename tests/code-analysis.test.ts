import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { analyzeWorkspace } from '../src/core/analyzer.js';
import { makeFileKey } from '../src/core/code/engine.js';
import { cloneDefaultRules } from '../src/core/rules.js';
import { makeFolderId, scanWorkspace } from '../src/core/scanner.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe('multi-language code analysis', () => {
  it('analyzes TS relationships, circular deps, orphan files, API bridges, and execution flows', async () => {
    const root = await makeTempDir('mitori-ts-code-');
    await mkdir(path.join(root, 'src', 'cli'), { recursive: true });
    await mkdir(path.join(root, 'src', 'web'), { recursive: true });
    await mkdir(path.join(root, 'src', 'cycleA'), { recursive: true });
    await mkdir(path.join(root, 'src', 'cycleB'), { recursive: true });
    await mkdir(path.join(root, 'src', 'unused'), { recursive: true });

    await writeFile(
      path.join(root, 'src', 'cli', 'server.ts'),
      `import http from 'node:http';
import { readFile } from 'node:fs/promises';
export function startServer() {
  return http.createServer(async (req, res) => {
    const urlPath = req.url || '/';
    if (urlPath === '/api/items') {
      const data = await readFile('items.json', 'utf8');
      res.end(data);
    }
  });
}
`,
      'utf8',
    );

    await writeFile(
      path.join(root, 'src', 'web', 'client.ts'),
      `import { useState } from 'react';
export function App() {
  const [items, setItems] = useState([]);
  return fetch('/api/items', { method: 'GET' }).then(r => setItems(r));
}
export function boot() { return createRoot(); }
`,
      'utf8',
    );

    await writeFile(
      path.join(root, 'src', 'cycleA', 'a.ts'),
      `import { b } from '../cycleB/b.js';
export function a() { return b(); }
`,
      'utf8',
    );
    await writeFile(
      path.join(root, 'src', 'cycleB', 'b.ts'),
      `import { a } from '../cycleA/a.js';
export function b() { return a(); }
`,
      'utf8',
    );
    await writeFile(
      path.join(root, 'src', 'unused', 'dead.ts'),
      `export function unusedHelper(x: number) { return x + 1; }
`,
      'utf8',
    );

    const { map, rootAbsPaths } = await scanWorkspace([root]);
    const analyzed = await analyzeWorkspace(map, rootAbsPaths, {});
    const rootId = analyzed.roots[0].id;

    const code = analyzed.codeAnalysis!;
    expect(code).toBeDefined();

    // API bridge between client.ts and server.ts
    expect(code.apiBridges.some((b) => b.routePath === '/api/items')).toBe(true);

    // Circular dependency between cycleA and cycleB
    const cycleAId = makeFolderId(rootId, 'src/cycleA');
    const cycleBId = makeFolderId(rootId, 'src/cycleB');
    const hasFolderCycle = code.cycles.some(
      (c) => c.scope === 'folder' && c.nodes.includes(cycleAId) && c.nodes.includes(cycleBId),
    );
    expect(hasFolderCycle).toBe(true);

    // Orphan detection
    const deadKey = makeFileKey(rootId, 'src/unused/dead.ts');
    expect(code.files[deadKey]?.isOrphan).toBe(true);
    expect(code.files[deadKey]?.capabilities).toEqual(['pure']);

    // Execution flow spans client -> server via api-bridge
    const uiFlow = code.flows.find((f) => f.entryFileRelPath === 'src/web/client.ts');
    expect(uiFlow).toBeDefined();
    expect(uiFlow?.steps.some((s) => s.via === 'api-bridge' && s.fileRelPath === 'src/cli/server.ts')).toBe(true);
  });

  it('analyzes Python, C#, Rust, and Go modules and respects custom rule overrides', async () => {
    const root = await makeTempDir('mitori-polyglot-');
    await mkdir(path.join(root, 'py_app', 'utils'), { recursive: true });
    await mkdir(path.join(root, 'cs_app', 'Services'), { recursive: true });
    await mkdir(path.join(root, 'rs_app', 'src'), { recursive: true });
    await mkdir(path.join(root, 'go_app', 'pkg'), { recursive: true });

    await writeFile(
      path.join(root, 'py_app', 'main.py'),
      `from .utils import (
    helper,
)
import requests
@app.get('/api/py')
def get_py():
    return helper.run()
if __name__ == '__main__':
    get_py()
`,
      'utf8',
    );
    await writeFile(
      path.join(root, 'py_app', 'utils', 'helper.py'),
      `from pathlib import Path
def run():
    return Path('a.txt').read_text()
`,
      'utf8',
    );

    await writeFile(
      path.join(root, 'cs_app', 'Program.cs'),
      `using App.Services;
namespace App {
  public class Program {
    public static void Main() {
      var svc = new DataService();
    }
  }
}
`,
      'utf8',
    );
    await writeFile(
      path.join(root, 'cs_app', 'Services', 'DataService.cs'),
      `using System.IO;
namespace App.Services {
  public class DataService {
    [HttpGet("/api/cs")]
    public string Load() => File.ReadAllText("x.txt");
  }
}
`,
      'utf8',
    );

    await writeFile(
      path.join(root, 'rs_app', 'src', 'main.rs'),
      `mod store;
use crate::store::save;
fn main() { save(); }
`,
      'utf8',
    );
    await writeFile(
      path.join(root, 'rs_app', 'src', 'store.rs'),
      `use std::fs;
pub fn save() { let _ = fs::write("out.txt", "ok"); }
`,
      'utf8',
    );

    await writeFile(
      path.join(root, 'go_app', 'go.mod'),
      'module example.com/app\n\ngo 1.22\n',
      'utf8',
    );
    await writeFile(
      path.join(root, 'go_app', 'main.go'),
      `package main
import (
  "net/http"
  "example.com/app/pkg"
)
func main() {
  http.HandleFunc("/api/go", pkg.Serve)
}
`,
      'utf8',
    );
    // Decoy local folder named "http" must NOT match stdlib "net/http"
    await mkdir(path.join(root, 'go_app', 'http'), { recursive: true });
    await writeFile(path.join(root, 'go_app', 'http', 'decoy.go'), 'package http\n', 'utf8');
    await writeFile(
      path.join(root, 'go_app', 'pkg', 'serve.go'),
      `package pkg
import "os/exec"
func Serve() { exec.Command("echo", "hi") }
`,
      'utf8',
    );

    const { map, rootAbsPaths } = await scanWorkspace([root]);
    const rules = cloneDefaultRules();
    // Add custom capability pattern via rule override
    rules.capabilities[0].callPatterns.push('\\bCustomSpecialRead\\b');

    const analyzed = await analyzeWorkspace(map, rootAbsPaths, {}, { rules });
    const rootId = analyzed.roots[0].id;
    const files = analyzed.codeAnalysis!.files;

    expect(files[makeFileKey(rootId, 'py_app/main.py')]?.capabilities).toContain('http-server');
    expect(files[makeFileKey(rootId, 'py_app/utils/helper.py')]?.capabilities).toContain('fs-read');
    expect(files[makeFileKey(rootId, 'cs_app/Services/DataService.cs')]?.capabilities).toContain('http-server');
    expect(files[makeFileKey(rootId, 'rs_app/src/store.rs')]?.capabilities).toContain('fs-write');
    expect(files[makeFileKey(rootId, 'go_app/pkg/serve.go')]?.capabilities).toContain('process');

    // Cross-folder imports resolved for all 4 languages (including Rust subcrate src/ and Go go.mod, without stdlib decoy)
    const codeImportEdges = analyzed.edges.filter((e) => e.kind === 'code-import');
    expect(codeImportEdges.some((e) => e.fromId === makeFolderId(rootId, 'py_app') && e.toId === makeFolderId(rootId, 'py_app/utils'))).toBe(true);
    expect(codeImportEdges.some((e) => e.fromId === makeFolderId(rootId, 'cs_app') && e.toId === makeFolderId(rootId, 'cs_app/Services'))).toBe(true);
    expect(codeImportEdges.some((e) => e.fromId === makeFolderId(rootId, 'go_app') && e.toId === makeFolderId(rootId, 'go_app/pkg'))).toBe(true);
    expect(codeImportEdges.some((e) => e.fromId === makeFolderId(rootId, 'go_app') && e.toId === makeFolderId(rootId, 'go_app/http'))).toBe(false);
    expect(files[makeFileKey(rootId, 'rs_app/src/main.rs')]?.imports.some((i) => i.targetFileRelPath === 'rs_app/src/store.rs')).toBe(true);
  });
});
