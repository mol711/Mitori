import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import type { FolderAnnotation, FolderStatus } from '../shared/types.js';
import { toPosixRelPath } from './ignore.js';
import { makeFolderId } from './scanner.js';

const VALID_STATUSES = new Set<FolderStatus>([
  'active',
  'wip',
  'experimental',
  'archive',
  'generated',
]);

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

interface StoredAnnotationEntry extends FolderAnnotation {
  _deleted?: boolean;
  _suppressedHash?: string;
}

interface RawStoreReadResult {
  entries: Record<string, StoredAnnotationEntry>;
  corrupted: boolean;
}

const storeLocks = new Map<string, Promise<unknown>>();

function withStoreLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = storeLocks.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  storeLocks.set(
    key,
    next.catch(() => {}),
  );
  return next;
}

export function isUnsafeObjectKey(key: string): boolean {
  return UNSAFE_KEYS.has(key);
}

export async function assertNotSymlink(filePath: string): Promise<void> {
  try {
    const st = await lstat(filePath);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error(`Refusing to access non-regular file or symlink: ${path.basename(filePath)}`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return;
    }
    throw err;
  }
}

export async function isRegularNonSymlinkFile(filePath: string): Promise<boolean> {
  try {
    const st = await lstat(filePath);
    return !st.isSymbolicLink() && st.isFile();
  } catch {
    return false;
  }
}

export function getStoreDir(): string {
  const envDir = process.env.MITORI_STORE_DIR?.trim();
  if (envDir) {
    return path.resolve(envDir);
  }
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(localAppData, 'mitori');
  }
  const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(xdg, 'mitori');
}

export function sanitizeAnnotation(input: unknown): FolderAnnotation {
  if (!input || typeof input !== 'object') {
    return { tags: [] };
  }
  const obj = input as Record<string, unknown>;
  const summary =
    typeof obj.summary === 'string' && obj.summary.trim()
      ? obj.summary.trim().slice(0, 500)
      : undefined;
  const status =
    typeof obj.status === 'string' && VALID_STATUSES.has(obj.status as FolderStatus)
      ? (obj.status as FolderStatus)
      : undefined;
  const tags = Array.isArray(obj.tags)
    ? Array.from(
        new Set(
          obj.tags
            .filter((t): t is string => typeof t === 'string')
            .map((t) => t.trim().slice(0, 60))
            .filter(Boolean)
            .slice(0, 20),
        ),
      )
    : [];
  const pinned = obj.pinned === true ? true : undefined;

  return {
    ...(summary !== undefined ? { summary } : {}),
    ...(status !== undefined ? { status } : {}),
    tags,
    ...(pinned !== undefined ? { pinned } : {}),
  };
}

function isAnnotationEmpty(ann: FolderAnnotation): boolean {
  return !ann.summary && !ann.status && ann.tags.length === 0 && !ann.pinned;
}

function hashAnnotation(ann: FolderAnnotation): string {
  const canonical = JSON.stringify({
    summary: ann.summary ?? '',
    status: ann.status ?? '',
    tags: [...ann.tags].sort(),
    pinned: Boolean(ann.pinned),
  });
  return createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

async function readExternalStoreRaw(workspaceId: string): Promise<RawStoreReadResult> {
  const filePath = path.join(getStoreDir(), 'annotations', `${workspaceId}.json`);
  try {
    const st = await lstat(filePath);
    if (st.isSymbolicLink() || !st.isFile()) {
      return {
        entries: Object.create(null) as Record<string, StoredAnnotationEntry>,
        corrupted: true,
      };
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return {
        entries: Object.create(null) as Record<string, StoredAnnotationEntry>,
        corrupted: false,
      };
    }
    return {
      entries: Object.create(null) as Record<string, StoredAnnotationEntry>,
      corrupted: true,
    };
  }

  try {
    const raw = await readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        entries: Object.create(null) as Record<string, StoredAnnotationEntry>,
        corrupted: true,
      };
    }
    const out = Object.create(null) as Record<string, StoredAnnotationEntry>;
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (isUnsafeObjectKey(k) || !v || typeof v !== 'object') {
        continue;
      }
      const rec = v as Record<string, unknown>;
      if (rec._deleted === true) {
        out[k] = {
          tags: [],
          _deleted: true,
          ...(typeof rec._suppressedHash === 'string'
            ? { _suppressedHash: rec._suppressedHash }
            : {}),
        };
        continue;
      }
      const sanitized = sanitizeAnnotation(v);
      if (!isAnnotationEmpty(sanitized)) {
        out[k] = sanitized;
      }
    }
    return { entries: out, corrupted: false };
  } catch {
    return {
      entries: Object.create(null) as Record<string, StoredAnnotationEntry>,
      corrupted: true,
    };
  }
}

async function backupCorruptStoreIfNeeded(workspaceId: string): Promise<void> {
  const filePath = path.join(getStoreDir(), 'annotations', `${workspaceId}.json`);
  if (!(await isRegularNonSymlinkFile(filePath))) {
    return;
  }
  const backupPath = `${filePath}.corrupt.${Date.now()}.bak`;
  await rename(filePath, backupPath).catch(() => {});
}

async function writeExternalStore(
  workspaceId: string,
  annotations: Record<string, StoredAnnotationEntry>,
): Promise<void> {
  const dirPath = path.join(getStoreDir(), 'annotations');
  await mkdir(dirPath, { recursive: true });
  const filePath = path.join(dirPath, `${workspaceId}.json`);
  await assertNotSymlink(filePath);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    await writeFile(tmpPath, JSON.stringify(annotations, null, 2), {
      encoding: 'utf8',
      flag: 'wx',
    });
    await rename(tmpPath, filePath);
  } finally {
    await rm(tmpPath, { force: true }).catch(() => {});
  }
}

async function readYamlFromRoot(
  rootId: string,
  rootAbsPath: string,
): Promise<Record<string, FolderAnnotation>> {
  const yamlPath = path.join(rootAbsPath, '.mitori.yaml');
  try {
    if (!(await isRegularNonSymlinkFile(yamlPath))) {
      return Object.create(null) as Record<string, FolderAnnotation>;
    }
    const raw = await readFile(yamlPath, 'utf8');
    const parsed = YAML.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return Object.create(null) as Record<string, FolderAnnotation>;
    }
    const rootObj = parsed as Record<string, unknown>;
    const folders =
      rootObj.folders && typeof rootObj.folders === 'object' && !Array.isArray(rootObj.folders)
        ? (rootObj.folders as Record<string, unknown>)
        : rootObj;

    const out = Object.create(null) as Record<string, FolderAnnotation>;
    for (const [relKey, value] of Object.entries(folders)) {
      if (isUnsafeObjectKey(relKey)) continue;
      const normRel = relKey === '.' || relKey === '/' ? '' : toPosixRelPath(relKey);
      const folderId = makeFolderId(rootId, normRel);
      const sanitized = sanitizeAnnotation(value);
      if (!isAnnotationEmpty(sanitized)) {
        out[folderId] = sanitized;
      }
    }
    return out;
  } catch {
    return Object.create(null) as Record<string, FolderAnnotation>;
  }
}

async function readAllYamlAnnotations(
  rootAbsPaths: Record<string, string>,
): Promise<Record<string, FolderAnnotation>> {
  const merged = Object.create(null) as Record<string, FolderAnnotation>;
  for (const [rootId, rootAbsPath] of Object.entries(rootAbsPaths)) {
    const fromYaml = await readYamlFromRoot(rootId, rootAbsPath);
    for (const [k, v] of Object.entries(fromYaml)) {
      if (!isUnsafeObjectKey(k)) {
        merged[k] = v;
      }
    }
  }
  return merged;
}

export async function loadAnnotations(
  workspaceId: string,
  rootAbsPaths: Record<string, string>,
): Promise<Record<string, FolderAnnotation>> {
  const merged = await readAllYamlAnnotations(rootAbsPaths);
  const { entries: fromStore } = await readExternalStoreRaw(workspaceId);

  for (const [k, v] of Object.entries(fromStore)) {
    if (isUnsafeObjectKey(k)) continue;
    if (v._deleted) {
      const yamlAnn = merged[k];
      if (!yamlAnn) {
        continue;
      }
      // If a suppressed hash is recorded and the repo .mitori.yaml changed, resurface the updated note
      if (v._suppressedHash && hashAnnotation(yamlAnn) !== v._suppressedHash) {
        continue;
      }
      delete merged[k];
    } else {
      merged[k] = sanitizeAnnotation(v);
    }
  }

  return { ...merged };
}

export async function saveAnnotation(
  workspaceId: string,
  folderId: string,
  annotationInput: FolderAnnotation,
  rootAbsPaths?: Record<string, string>,
): Promise<Record<string, FolderAnnotation>> {
  if (isUnsafeObjectKey(folderId)) {
    throw new Error('Invalid folderId');
  }
  return withStoreLock(`ann:${workspaceId}`, async () => {
    const { entries: existing, corrupted } = await readExternalStoreRaw(workspaceId);
    if (corrupted) {
      await backupCorruptStoreIfNeeded(workspaceId);
    }

    const sanitized = sanitizeAnnotation(annotationInput);
    if (isAnnotationEmpty(sanitized)) {
      if (rootAbsPaths) {
        const yamlAll = await readAllYamlAnnotations(rootAbsPaths);
        const yamlEntry = yamlAll[folderId];
        if (yamlEntry) {
          existing[folderId] = {
            tags: [],
            _deleted: true,
            _suppressedHash: hashAnnotation(yamlEntry),
          };
        } else {
          delete existing[folderId];
        }
      } else {
        existing[folderId] = { tags: [], _deleted: true };
      }
    } else {
      existing[folderId] = sanitized;
    }

    await writeExternalStore(workspaceId, existing);

    const clean: Record<string, FolderAnnotation> = {};
    for (const [k, v] of Object.entries(existing)) {
      if (!v._deleted) {
        clean[k] = sanitizeAnnotation(v);
      }
    }
    return clean;
  });
}

export async function exportYamlToRoot(
  rootAbsPath: string,
  rootId: string,
  annotations: Record<string, FolderAnnotation>,
): Promise<string> {
  const yamlPath = path.join(rootAbsPath, '.mitori.yaml');
  await assertNotSymlink(yamlPath);

  const prefix = `${rootId}:`;
  const folders: Record<string, FolderAnnotation> = {};
  const sortedEntries = Object.entries(annotations)
    .filter(([id]) => id.startsWith(prefix))
    .sort((a, b) => a[0].localeCompare(b[0]));

  for (const [id, ann] of sortedEntries) {
    const rel = id.slice(prefix.length) || '.';
    if (isUnsafeObjectKey(rel)) continue;
    const sanitized = sanitizeAnnotation(ann);
    if (!isAnnotationEmpty(sanitized)) {
      folders[rel] = sanitized;
    }
  }

  const doc = {
    version: 1,
    folders,
  };
  const tmpPath = `${yamlPath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    await writeFile(tmpPath, YAML.stringify(doc), { encoding: 'utf8', flag: 'wx' });
    await rename(tmpPath, yamlPath);
  } finally {
    await rm(tmpPath, { force: true }).catch(() => {});
  }
  return '.mitori.yaml';
}
