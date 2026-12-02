import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, readFile, stat } from 'node:fs/promises';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeWorkspace } from '../core/analyzer.js';
import { resolveSystemBinary } from '../core/exec-safe.js';
import { exportStandaloneHtml, exportStructureMarkdown } from '../core/exporter.js';
import {
  cloneDefaultRules,
  exportRulesToRoot,
  loadRules,
  resetLocalRules,
  saveLocalRules,
  validateAndNormalizeRules,
} from '../core/rules.js';
import { scanWorkspace } from '../core/scanner.js';
import {
  exportYamlToRoot,
  loadAnnotations,
  sanitizeAnnotation,
  saveAnnotation,
} from '../core/store.js';
import type {
  AnalysisRules,
  FolderNode,
  RuleSource,
  ScanOptions,
  WorkspaceMap,
} from '../shared/types.js';

export interface ServerContext {
  rootInputs: string[];
  map: WorkspaceMap;
  rootAbsPaths: Record<string, string>;
  rules: AnalysisRules;
  ruleSource: RuleSource;
  cliRulesPath?: string;
  allowRepoWrite?: boolean;
  trustRepoRules?: boolean;
}

class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

export function isAllowedHost(hostHeader: string | undefined, port: number): boolean {
  if (!hostHeader) return false;
  const lower = hostHeader.trim().toLowerCase();
  return lower === `127.0.0.1:${port}` || lower === `localhost:${port}`;
}

export function isAllowedOrigin(originHeader: string | undefined, port: number): boolean {
  if (!originHeader) return true;
  try {
    const u = new URL(originHeader);
    if (u.protocol !== 'http:') return false;
    const host = u.hostname.toLowerCase();
    return (host === '127.0.0.1' || host === 'localhost') && u.port === String(port);
  } catch {
    return false;
  }
}

export function isValidSessionToken(
  provided: string | string[] | undefined,
  expected: string,
): boolean {
  if (typeof provided !== 'string' || !provided || !expected) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function applySecurityHeaders(headers: Record<string, string>): Record<string, string> {
  return {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    ...headers,
  };
}

function resolveWebDistDir(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const adjacent = path.resolve(currentDir, 'web');
  if (existsSync(path.join(adjacent, 'index.html'))) {
    return adjacent;
  }
  const cwdWeb = path.resolve(process.cwd(), 'dist', 'web');
  if (existsSync(path.join(cwdWeb, 'index.html'))) {
    return cwdWeb;
  }
  return adjacent;
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(
    status,
    applySecurityHeaders({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    }),
  );
  res.end(body);
}

function sendText(
  res: ServerResponse,
  status: number,
  contentType: string,
  body: string,
  downloadFilename?: string,
): void {
  const headers: Record<string, string> = {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
  };
  if (downloadFilename) {
    headers['Content-Disposition'] = `attachment; filename="${downloadFilename}"`;
  }
  res.writeHead(status, applySecurityHeaders(headers));
  res.end(body);
}

async function readJsonBody(
  req: IncomingMessage,
  maxBytes = 512 * 1024,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new HttpError(413, 'Request body too large');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new HttpError(400, 'Malformed JSON request body');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'Expected JSON object');
  }
  return parsed as Record<string, unknown>;
}

function findFolderById(map: WorkspaceMap, folderId: string): FolderNode | undefined {
  for (const root of map.roots) {
    const stack: FolderNode[] = [root.rootNode];
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (node.id === folderId) {
        return node;
      }
      for (const child of node.children) {
        stack.push(child);
      }
    }
  }
  return undefined;
}

function resolveSafeFolderAbsPath(
  ctx: ServerContext,
  folder: FolderNode,
): string | undefined {
  const rootAbs = ctx.rootAbsPaths[folder.rootId];
  if (!rootAbs) {
    return undefined;
  }
  const target = folder.relPath
    ? path.resolve(rootAbs, ...folder.relPath.split('/'))
    : path.resolve(rootAbs);
  const rel = path.relative(path.resolve(rootAbs), target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return undefined;
  }
  return target;
}

async function launchExternalTool(
  folderAbsPath: string,
  target: 'explorer' | 'vscode',
): Promise<void> {
  if (/[\0\r\n]/.test(folderAbsPath)) {
    throw new HttpError(400, 'Invalid folder path');
  }

  try {
    const st = await lstat(folderAbsPath);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new HttpError(403, 'Target is not a real directory');
    }
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(404, 'Target directory not found');
  }

  if (target === 'vscode') {
    const codeBin = resolveSystemBinary('code');
    if (!codeBin) {
      throw new HttpError(400, 'VS Code executable not found');
    }
    const child = spawn(codeBin, [folderAbsPath], {
      detached: true,
      stdio: 'ignore',
      shell: false,
    });
    child.unref();
    return;
  }

  if (process.platform === 'win32') {
    if (!/^[A-Za-z]:\\|^\\\\/.test(folderAbsPath)) {
      throw new HttpError(400, 'Invalid Windows directory path');
    }
    const explorerBin = resolveSystemBinary('explorer');
    if (!explorerBin) {
      throw new HttpError(400, 'Windows Explorer executable not found');
    }
    const child = spawn(explorerBin, [folderAbsPath], {
      detached: true,
      stdio: 'ignore',
      shell: false,
    });
    child.unref();
  } else if (process.platform === 'darwin') {
    const openBin = resolveSystemBinary('open');
    if (!openBin) {
      throw new HttpError(400, 'open executable not found');
    }
    const child = spawn(openBin, [folderAbsPath], {
      detached: true,
      stdio: 'ignore',
      shell: false,
    });
    child.unref();
  } else {
    const xdgBin = resolveSystemBinary('xdg-open');
    if (!xdgBin) {
      throw new HttpError(400, 'xdg-open executable not found');
    }
    const child = spawn(xdgBin, [folderAbsPath], {
      detached: true,
      stdio: 'ignore',
      shell: false,
    });
    child.unref();
  }
}

async function serveStatic(webDir: string, urlPath: string, res: ServerResponse): Promise<void> {
  let cleanPath: string;
  try {
    cleanPath = decodeURIComponent(urlPath.split('?')[0]);
  } catch {
    sendText(res, 400, 'text/plain; charset=utf-8', 'Bad request');
    return;
  }
  const rel = cleanPath === '/' ? 'index.html' : cleanPath.replace(/^\/+/, '');
  let target = path.resolve(webDir, rel);
  const base = path.resolve(webDir);

  const relCheck = path.relative(base, target);
  if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
    sendText(res, 403, 'text/plain; charset=utf-8', 'Forbidden');
    return;
  }

  let fileExists = false;
  try {
    const st = await stat(target);
    fileExists = st.isFile();
  } catch {
    fileExists = false;
  }

  if (!fileExists) {
    target = path.join(base, 'index.html');
  }

  try {
    const content = await readFile(target);
    const ext = path.extname(target).toLowerCase();
    const mime = MIME_TYPES[ext] || 'application/octet-stream';
    const headers: Record<string, string> = { 'Content-Type': mime };
    if (ext === '.html') {
      headers['Content-Security-Policy'] =
        "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:;";
    }
    res.writeHead(200, applySecurityHeaders(headers));
    res.end(content);
  } catch {
    sendText(
      res,
      404,
      'text/plain; charset=utf-8',
      'Web UI bundle not found. Run "npm run build" first.',
    );
  }
}

export async function startMitoriServer(
  initialCtx: ServerContext,
  preferredPort: number = 4173,
): Promise<{ server: http.Server; port: number; url: string }> {
  const webDir = resolveWebDistDir();
  const sessionToken = randomBytes(32).toString('hex');
  let ctx: ServerContext = {
    ...initialCtx,
    allowRepoWrite: Boolean(initialCtx.allowRepoWrite),
    trustRepoRules: Boolean(initialCtx.trustRepoRules),
  };
  let boundPort = preferredPort;
  let opQueue: Promise<unknown> = Promise.resolve();
  const enqueueMutation = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = opQueue.then(fn, fn);
    opQueue = next.catch(() => {});
    return next;
  };

  const server = http.createServer(async (req, res) => {
    const method = req.method || 'GET';
    const rawUrl = req.url || '/';
    const urlPath = rawUrl.split('?')[0];

    try {
      // Strict Host header validation (DNS rebinding protection)
      if (!isAllowedHost(req.headers.host, boundPort)) {
        sendJson(res, 403, { error: 'Forbidden host' });
        return;
      }

      // Guard all state-changing POST requests against CSRF
      if (method === 'POST' && urlPath.startsWith('/api/')) {
        if (req.headers['sec-fetch-site'] === 'cross-site') {
          sendJson(res, 403, { error: 'Cross-site requests are forbidden' });
          return;
        }
        if (!isAllowedOrigin(req.headers.origin, boundPort)) {
          sendJson(res, 403, { error: 'Forbidden origin' });
          return;
        }
        const contentType = req.headers['content-type'] || '';
        if (!contentType.toLowerCase().includes('application/json')) {
          sendJson(res, 415, { error: 'Content-Type must be application/json' });
          return;
        }
        if (!isValidSessionToken(req.headers['x-mitori-token'], sessionToken)) {
          sendJson(res, 403, { error: 'Invalid or missing session token' });
          return;
        }
      }

      if (method === 'GET' && urlPath === '/api/session') {
        if (
          req.headers['sec-fetch-site'] === 'cross-site' ||
          !isAllowedOrigin(req.headers.origin, boundPort)
        ) {
          sendJson(res, 403, { error: 'Forbidden' });
          return;
        }
        sendJson(res, 200, {
          token: sessionToken,
          allowRepoWrite: Boolean(ctx.allowRepoWrite),
          trustRepoRules: Boolean(ctx.trustRepoRules),
        });
        return;
      }

      if (method === 'GET' && urlPath === '/api/map') {
        sendJson(res, 200, ctx.map);
        return;
      }

      if (method === 'POST' && urlPath === '/api/rescan') {
        const body = await readJsonBody(req);
        const updatedMap = await enqueueMutation(async () => {
          const nextOpts: Partial<ScanOptions> = {
            useGitignore:
              typeof body.useGitignore === 'boolean'
                ? body.useGitignore
                : ctx.map.options.useGitignore,
            usePresets:
              typeof body.usePresets === 'boolean'
                ? body.usePresets
                : ctx.map.options.usePresets,
            maxDepth:
              typeof body.maxDepth === 'number' && Number.isFinite(body.maxDepth)
                ? Math.max(1, Math.min(32, Math.floor(body.maxDepth)))
                : ctx.map.options.maxDepth,
          };
          const scanned = await scanWorkspace(ctx.rootInputs, nextOpts);
          const annotations = await loadAnnotations(scanned.map.id, scanned.rootAbsPaths);
          const analyzed = await analyzeWorkspace(scanned.map, scanned.rootAbsPaths, annotations, {
            rules: ctx.rules,
            ruleSource: ctx.ruleSource,
          });
          ctx = {
            ...ctx,
            map: analyzed,
            rootAbsPaths: scanned.rootAbsPaths,
          };
          return ctx.map;
        });
        sendJson(res, 200, updatedMap);
        return;
      }

      if (method === 'POST' && urlPath === '/api/annotations') {
        const body = await readJsonBody(req);
        const folderId = typeof body.folderId === 'string' ? body.folderId : '';
        const sanitized = sanitizeAnnotation(body.annotation);
        const updatedMap = await enqueueMutation(async () => {
          const folder = findFolderById(ctx.map, folderId);
          if (!folder) {
            throw new HttpError(404, 'Unknown folderId');
          }
          await saveAnnotation(ctx.map.id, folderId, sanitized, ctx.rootAbsPaths);
          const annotations = await loadAnnotations(ctx.map.id, ctx.rootAbsPaths);
          ctx.map = await analyzeWorkspace(ctx.map, ctx.rootAbsPaths, annotations, {
            rules: ctx.rules,
            ruleSource: ctx.ruleSource,
            reuseCodeAnalysis: true,
          });
          return ctx.map;
        });
        sendJson(res, 200, updatedMap);
        return;
      }

      if (method === 'GET' && urlPath === '/api/rules') {
        sendJson(res, 200, {
          rules: ctx.rules,
          defaults: cloneDefaultRules(),
          source: ctx.ruleSource,
        });
        return;
      }

      if (method === 'POST' && urlPath === '/api/rules') {
        const body = await readJsonBody(req);
        const candidate = body.rules ?? body;
        const validated = validateAndNormalizeRules(candidate);
        if (!validated.ok) {
          sendJson(res, 400, {
            error: validated.errors[0] || 'Invalid analysis rules',
            errors: validated.errors,
          });
          return;
        }
        const result = await enqueueMutation(async () => {
          const saved = await saveLocalRules(ctx.map.id, validated.rules);
          const annotations = await loadAnnotations(ctx.map.id, ctx.rootAbsPaths);
          ctx.rules = saved;
          ctx.ruleSource = 'local-store';
          ctx.map = await analyzeWorkspace(ctx.map, ctx.rootAbsPaths, annotations, {
            rules: ctx.rules,
            ruleSource: ctx.ruleSource,
          });
          return {
            map: ctx.map,
            rules: ctx.rules,
            source: ctx.ruleSource,
          };
        });
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && urlPath === '/api/rules/reset') {
        await readJsonBody(req);
        const result = await enqueueMutation(async () => {
          await resetLocalRules(ctx.map.id);
          const loaded = await loadRules(ctx.map.id, ctx.rootAbsPaths, {
            cliRulesPath: ctx.cliRulesPath,
            trustRepoRules: ctx.trustRepoRules,
          });
          const annotations = await loadAnnotations(ctx.map.id, ctx.rootAbsPaths);
          ctx.rules = loaded.rules;
          ctx.ruleSource = loaded.source;
          ctx.map = await analyzeWorkspace(ctx.map, ctx.rootAbsPaths, annotations, {
            rules: ctx.rules,
            ruleSource: ctx.ruleSource,
          });
          return {
            map: ctx.map,
            rules: ctx.rules,
            source: ctx.ruleSource,
          };
        });
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && urlPath === '/api/rules/export') {
        if (!ctx.allowRepoWrite) {
          sendJson(res, 403, {
            error: 'Repository file writes are disabled. Restart with --allow-repo-write to enable.',
          });
          return;
        }
        const body = await readJsonBody(req);
        const rootId = typeof body.rootId === 'string' ? body.rootId : '';
        const rootAbs = ctx.rootAbsPaths[rootId];
        if (!rootAbs) {
          sendJson(res, 404, { error: 'Unknown rootId' });
          return;
        }
        let rulesToExport = ctx.rules;
        if (body.rules !== undefined) {
          const validated = validateAndNormalizeRules(body.rules);
          if (!validated.ok) {
            sendJson(res, 400, {
              error: validated.errors[0] || 'Invalid analysis rules',
              errors: validated.errors,
            });
            return;
          }
          rulesToExport = validated.rules;
        }
        const filename = await exportRulesToRoot(rootAbs, rulesToExport);
        sendJson(res, 200, { ok: true, filename });
        return;
      }

      if (method === 'POST' && urlPath === '/api/yaml/export') {
        if (!ctx.allowRepoWrite) {
          sendJson(res, 403, {
            error: 'Repository file writes are disabled. Restart with --allow-repo-write to enable.',
          });
          return;
        }
        const body = await readJsonBody(req);
        const rootId = typeof body.rootId === 'string' ? body.rootId : '';
        const rootAbs = ctx.rootAbsPaths[rootId];
        if (!rootAbs) {
          sendJson(res, 404, { error: 'Unknown rootId' });
          return;
        }
        const annotations = await loadAnnotations(ctx.map.id, ctx.rootAbsPaths);
        const filename = await exportYamlToRoot(rootAbs, rootId, annotations);
        sendJson(res, 200, { ok: true, filename });
        return;
      }

      if (method === 'GET' && urlPath === '/api/export/markdown') {
        const md = exportStructureMarkdown(ctx.map);
        sendText(res, 200, 'text/markdown; charset=utf-8', md, 'STRUCTURE.md');
        return;
      }

      if (method === 'GET' && urlPath === '/api/export/html') {
        const html = exportStandaloneHtml(ctx.map);
        sendText(res, 200, 'text/html; charset=utf-8', html, 'mitori-map.html');
        return;
      }

      if (method === 'POST' && urlPath === '/api/open') {
        const body = await readJsonBody(req);
        const folderId = typeof body.folderId === 'string' ? body.folderId : '';
        const target =
          body.target === 'vscode'
            ? 'vscode'
            : body.target === 'explorer'
              ? 'explorer'
              : null;
        if (!target) {
          sendJson(res, 400, { error: 'Invalid target' });
          return;
        }
        const folder = findFolderById(ctx.map, folderId);
        if (!folder) {
          sendJson(res, 404, { error: 'Unknown folderId' });
          return;
        }
        const safePath = resolveSafeFolderAbsPath(ctx, folder);
        if (!safePath) {
          sendJson(res, 403, { error: 'Path outside workspace roots' });
          return;
        }
        await launchExternalTool(safePath, target);
        sendJson(res, 200, { ok: true });
        return;
      }

      if (urlPath.startsWith('/api/')) {
        sendJson(res, 404, { error: 'Not found' });
        return;
      }

      await serveStatic(webDir, rawUrl, res);
    } catch (err) {
      if (err instanceof HttpError) {
        sendJson(res, err.status, { error: err.message });
        return;
      }
      sendJson(res, 500, { error: 'Internal server error' });
    }
  });

  const maxAttempts = 21;
  let port = preferredPort;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    boundPort = port;
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (err: NodeJS.ErrnoException) => {
          server.off('listening', onListen);
          reject(err);
        };
        const onListen = () => {
          server.off('error', onError);
          resolve();
        };
        server.once('error', onError);
        server.once('listening', onListen);
        server.listen(port, '127.0.0.1');
      });
      const url = `http://127.0.0.1:${port}`;
      return { server, port, url };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EADDRINUSE' && attempt < maxAttempts - 1) {
        port += 1;
        continue;
      }
      throw err;
    }
  }

  throw new Error('Unable to bind to a local port');
}
