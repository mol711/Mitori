import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createIgnoreContext,
  isIgnored,
  pushGitignoreIfPresent,
} from '../src/core/ignore.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mitori-ignore-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe('ignore rules', () => {
  it('excludes preset directories and OS junk files when enabled', () => {
    const ctx = createIgnoreContext({ useGitignore: false, usePresets: true });
    expect(isIgnored(ctx, 'node_modules', true)).toBe(true);
    expect(isIgnored(ctx, 'src/dist', true)).toBe(true);
    expect(isIgnored(ctx, '.DS_Store', false)).toBe(true);
    expect(isIgnored(ctx, 'src/index.ts', false)).toBe(false);
  });

  it('includes preset directories when usePresets is false', () => {
    const ctx = createIgnoreContext({ useGitignore: false, usePresets: false });
    expect(isIgnored(ctx, 'node_modules', true)).toBe(false);
    expect(isIgnored(ctx, 'dist', true)).toBe(false);
  });

  it('applies root and nested .gitignore files', async () => {
    const root = await makeTempDir();
    await mkdir(path.join(root, 'sub'), { recursive: true });
    await writeFile(path.join(root, '.gitignore'), '*.log\nsecret/\n!keep.log\n', 'utf8');
    await writeFile(path.join(root, 'sub', '.gitignore'), '*.tmp\n', 'utf8');

    let ctx = createIgnoreContext({ useGitignore: true, usePresets: true });
    ctx = await pushGitignoreIfPresent(ctx, root, '');

    expect(isIgnored(ctx, 'debug.log', false)).toBe(true);
    expect(isIgnored(ctx, 'keep.log', false)).toBe(false);
    expect(isIgnored(ctx, 'secret', true)).toBe(true);
    expect(isIgnored(ctx, 'sub/data.tmp', false)).toBe(false);

    const subCtx = await pushGitignoreIfPresent(ctx, path.join(root, 'sub'), 'sub');
    expect(isIgnored(subCtx, 'sub/data.tmp', false)).toBe(true);
    expect(isIgnored(subCtx, 'sub/code.ts', false)).toBe(false);
  });
});
