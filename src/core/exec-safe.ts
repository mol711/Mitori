import { statSync } from 'node:fs';
import path from 'node:path';

export type SafeBinaryKind = 'git' | 'cmd' | 'explorer' | 'open' | 'xdg-open' | 'code';

function isRegularFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function normalizeForCompare(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function getSafePathDirs(): string[] {
  const cwdNorm = normalizeForCompare(process.cwd());
  const raw = process.env.PATH || '';
  const dirs: string[] = [];
  for (const segment of raw.split(path.delimiter)) {
    const trimmed = segment.trim();
    if (!trimmed || !path.isAbsolute(trimmed)) {
      continue;
    }
    if (normalizeForCompare(trimmed) === cwdNorm) {
      continue;
    }
    dirs.push(trimmed);
  }
  return dirs;
}

function findInSafeDirs(dirs: string[], binaryNames: string[]): string | undefined {
  for (const dir of dirs) {
    for (const name of binaryNames) {
      const candidate = path.join(dir, name);
      if (isRegularFile(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
}

export function resolveSystemBinary(kind: SafeBinaryKind): string | undefined {
  if (process.platform === 'win32') {
    const winDir = process.env.SystemRoot || 'C:\\Windows';
    if (kind === 'cmd') {
      const candidate = path.join(winDir, 'System32', 'cmd.exe');
      return isRegularFile(candidate) ? candidate : undefined;
    }
    if (kind === 'explorer') {
      const candidate = path.join(winDir, 'explorer.exe');
      return isRegularFile(candidate) ? candidate : undefined;
    }
    if (kind === 'code') {
      const trustedDirs: string[] = [];
      if (process.env.LOCALAPPDATA) {
        trustedDirs.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code'));
      }
      if (process.env.ProgramFiles) {
        trustedDirs.push(path.join(process.env.ProgramFiles, 'Microsoft VS Code'));
      }
      const pf86 = process.env['ProgramFiles(x86)'];
      if (pf86) {
        trustedDirs.push(path.join(pf86, 'Microsoft VS Code'));
      }
      return findInSafeDirs(trustedDirs, ['Code.exe']);
    }
    if (kind === 'git') {
      const trustedGitDirs: string[] = [];
      if (process.env.ProgramFiles) {
        trustedGitDirs.push(
          path.join(process.env.ProgramFiles, 'Git', 'cmd'),
          path.join(process.env.ProgramFiles, 'Git', 'bin'),
        );
      }
      const pf86 = process.env['ProgramFiles(x86)'];
      if (pf86) {
        trustedGitDirs.push(
          path.join(pf86, 'Git', 'cmd'),
          path.join(pf86, 'Git', 'bin'),
        );
      }
      if (process.env.LOCALAPPDATA) {
        trustedGitDirs.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'Git', 'cmd'));
      }
      return (
        findInSafeDirs(trustedGitDirs, ['git.exe']) ??
        findInSafeDirs(getSafePathDirs(), ['git.exe'])
      );
    }
    return undefined;
  }

  if (kind === 'open') {
    return isRegularFile('/usr/bin/open') ? '/usr/bin/open' : undefined;
  }
  if (kind === 'xdg-open') {
    if (isRegularFile('/usr/bin/xdg-open')) return '/usr/bin/xdg-open';
    return findInSafeDirs(getSafePathDirs(), ['xdg-open']);
  }
  if (kind === 'git') {
    if (isRegularFile('/usr/bin/git')) return '/usr/bin/git';
    return findInSafeDirs(getSafePathDirs(), ['git']);
  }
  if (kind === 'code') {
    const trusted = [
      '/usr/bin/code',
      '/usr/local/bin/code',
      '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',
    ];
    for (const c of trusted) {
      if (isRegularFile(c)) return c;
    }
    return findInSafeDirs(getSafePathDirs(), ['code']);
  }
  return undefined;
}
