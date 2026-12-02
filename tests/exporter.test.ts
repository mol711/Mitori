import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { analyzeWorkspace } from '../src/core/analyzer.js';
import { exportStandaloneHtml, exportStructureMarkdown } from '../src/core/exporter.js';
import { scanWorkspace } from '../src/core/scanner.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mitori-export-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe('exporters', () => {
  it('exports STRUCTURE.md and standalone HTML without leaking raw host paths', async () => {
    const root = await makeTempDir();
    await mkdir(path.join(root, 'src'), { recursive: true });
    await writeFile(path.join(root, 'src', 'app.ts'), 'console.log("hi");\n', 'utf8');

    const { map, rootAbsPaths } = await scanWorkspace([root]);
    const analyzed = await analyzeWorkspace(map, rootAbsPaths, {
      [`${map.roots[0].id}:src`]: {
        summary: 'Test </script><script>alert(1)</script>',
        status: 'active',
        tags: ['core'],
      },
    });

    const md = exportStructureMarkdown(analyzed);
    expect(md).toContain('# Workspace Structure:');
    expect(md).toContain('```mermaid');
    expect(md).toContain('src/');
    expect(md).not.toContain(root);

    const html = exportStandaloneHtml(analyzed);
    expect(html).toContain('<!doctype html>');
    expect(html).not.toContain(root);
    // Embedded JSON must escape </script> so it cannot prematurely close the script tag
    expect(html).not.toContain('</script><script>alert(1)</script>');
    expect(html).toContain('\\u003c/script\\u003e');
  });
});
