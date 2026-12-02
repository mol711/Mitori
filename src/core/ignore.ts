import { readFile } from 'node:fs/promises';
import path from 'node:path';
import ignore, { type Ignore } from 'ignore';

export const PRESET_IGNORE_DIRS = new Set<string>([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.vite',
  '.turbo',
  'coverage',
  '.cache',
  'bin',
  'obj',
  '.vs',
  'Library',
  'Temp',
  'Logs',
  'UserSettings',
  'MemoryCaptures',
  '__pycache__',
  '.venv',
  'venv',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  'target',
  '.gradle',
  '.idea',
]);

export const PRESET_IGNORE_FILES = new Set<string>([
  '.DS_Store',
  'Thumbs.db',
  'desktop.ini',
]);

export interface IgnoreEntry {
  baseRelPosix: string;
  matcher: Ignore;
}

export interface IgnoreContext {
  useGitignore: boolean;
  usePresets: boolean;
  stack: IgnoreEntry[];
}

export function toPosixRelPath(p: string): string {
  const normalized = path.sep === '\\' ? p.replace(/\\/g, '/') : p;
  const posix = normalized.replace(/^\.\//, '').replace(/^\/+/, '');
  return posix === '.' ? '' : posix;
}

export function createIgnoreContext(options: {
  useGitignore: boolean;
  usePresets: boolean;
}): IgnoreContext {
  return {
    useGitignore: options.useGitignore,
    usePresets: options.usePresets,
    stack: [],
  };
}

export async function pushGitignoreIfPresent(
  ctx: IgnoreContext,
  dirAbsPath: string,
  dirRelPosix: string,
): Promise<IgnoreContext> {
  if (!ctx.useGitignore) {
    return ctx;
  }

  const gitignorePath = path.join(dirAbsPath, '.gitignore');
  try {
    const content = await readFile(gitignorePath, 'utf8');
    const matcher = ignore().add(content);
    return {
      ...ctx,
      stack: [
        ...ctx.stack,
        {
          baseRelPosix: toPosixRelPath(dirRelPosix),
          matcher,
        },
      ],
    };
  } catch {
    return ctx;
  }
}

export function isIgnored(
  ctx: IgnoreContext,
  relPosix: string,
  isDir: boolean,
): boolean {
  const cleanRel = toPosixRelPath(relPosix);
  if (!cleanRel) {
    return false;
  }

  const segments = cleanRel.split('/');
  const baseName = segments[segments.length - 1];

  if (ctx.usePresets) {
    if (isDir && PRESET_IGNORE_DIRS.has(baseName)) {
      return true;
    }
    if (!isDir && PRESET_IGNORE_FILES.has(baseName)) {
      return true;
    }
  }

  if (ctx.useGitignore) {
    // Check from outermost to innermost .gitignore using standard ignore semantics.
    let ignored = false;
    for (const entry of ctx.stack) {
      let subRel = cleanRel;
      if (entry.baseRelPosix) {
        if (!cleanRel.startsWith(entry.baseRelPosix + '/')) {
          continue;
        }
        subRel = cleanRel.slice(entry.baseRelPosix.length + 1);
      }
      if (!subRel) {
        continue;
      }
      const candidate = isDir ? `${subRel}/` : subRel;
      const result = entry.matcher.test(candidate);
      if (result.ignored) {
        ignored = true;
      } else if (result.unignored) {
        ignored = false;
      }
    }
    if (ignored) {
      return true;
    }
  }

  return false;
}
