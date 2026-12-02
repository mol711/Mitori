import path from 'node:path';
import type {
  AnalysisRules,
  ApiCallInfo,
  CodeImportRef,
  EndpointInfo,
  SymbolSummary,
} from '../../../shared/types.js';
import {
  compileCapabilityRules,
  matchCapabilities,
  normalizeRoutePath,
  type LanguageAnalyzer,
  type RawFileAnalysis,
  type ResolveContext,
} from '../types.js';
import {
  compactSignature,
  extractCallsFromSnippet,
  extractLeadingDocComment,
  extractPythonBlock,
  inferSymbolRole,
} from '../symbol-role.js';

export const pythonAnalyzer: LanguageAnalyzer = {
  id: 'python',
  displayName: 'Python',

  analyze(_fileRelPath: string, source: string, rules: AnalysisRules): RawFileAnalysis {
    const compiled = compileCapabilityRules(rules);
    const imports: CodeImportRef[] = [];
    const exportsSet = new Set<string>();
    const symbols: SymbolSummary[] = [];
    const endpoints: EndpointInfo[] = [];
    const apiCalls: ApiCallInfo[] = [];
    const entryKinds = new Set<'cli' | 'http-endpoint' | 'ui-entry' | 'main'>();

    const lines = source.split(/\r?\n/);
    let pendingFromSpec: string | null = null;
    let pendingFromChunks: string[] = [];
    const classStack: Array<{ name: string; indent: number }> = [];
    let pendingEndpointIdx: number | null = null;

    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const trimmed = raw.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;

      const indent = raw.match(/^\s*/)?.[0].length ?? 0;
      while (classStack.length > 0 && indent <= classStack[classStack.length - 1].indent) {
        classStack.pop();
      }

      if (pendingFromSpec !== null) {
        const cleanPart = trimmed.split('#')[0].trim();
        const closeIdx = cleanPart.indexOf(')');
        if (closeIdx !== -1) {
          pendingFromChunks.push(cleanPart.slice(0, closeIdx));
          const syms = pendingFromChunks
            .join(',')
            .split(',')
            .map((s) => s.trim().split(/\s+as\s+/)[0].trim())
            .filter(Boolean);
          imports.push({ specifier: pendingFromSpec, symbols: syms, kind: 'static' });
          pendingFromSpec = null;
          pendingFromChunks = [];
        } else {
          pendingFromChunks.push(cleanPart);
        }
        continue;
      }

      // Multi-line: from x.y import (
      const multiFromMatch = /^from\s+([.\w]+)\s+import\s+\((.*)$/.exec(trimmed);
      if (multiFromMatch) {
        const rest = multiFromMatch[2].split('#')[0].trim();
        const closeIdx = rest.indexOf(')');
        if (closeIdx !== -1) {
          const syms = rest
            .slice(0, closeIdx)
            .split(',')
            .map((s) => s.trim().split(/\s+as\s+/)[0].trim())
            .filter(Boolean);
          imports.push({ specifier: multiFromMatch[1], symbols: syms, kind: 'static' });
        } else {
          pendingFromSpec = multiFromMatch[1];
          pendingFromChunks = rest ? [rest] : [];
        }
        continue;
      }

      // Single-line: from x.y import a, b
      const fromMatch = /^from\s+([.\w]+)\s+import\s+(.+)$/.exec(trimmed);
      if (fromMatch) {
        const syms = fromMatch[2]
          .split('#')[0]
          .split(',')
          .map((s) => s.trim().split(/\s+as\s+/)[0].trim())
          .filter(Boolean);
        imports.push({ specifier: fromMatch[1], symbols: syms, kind: 'static' });
        continue;
      }

      // import a, b
      const impMatch = /^import\s+([\w.,\s]+)$/.exec(trimmed);
      if (impMatch) {
        for (const part of impMatch[1].split(',')) {
          const mod = part.trim().split(/\s+as\s+/)[0].trim();
          if (mod) {
            imports.push({ specifier: mod, symbols: [], kind: 'static' });
          }
        }
        continue;
      }

      // FastAPI / Flask route decorators: @app.get("/api/items")
      const routeMatch = /^@(?:app|router|bp)\.(get|post|put|delete|patch|route)\(\s*['"]([^'"]+)['"]/.exec(trimmed);
      if (routeMatch) {
        const method = routeMatch[1] === 'route' ? 'ANY' : routeMatch[1].toUpperCase();
        endpoints.push({ method, routePath: normalizeRoutePath(routeMatch[2]) });
        pendingEndpointIdx = endpoints.length - 1;
        entryKinds.add('http-endpoint');
        continue;
      }

      // def / async def (top-level or inside a class)
      const defMatch = /^(\s*)(async\s+)?def\s+([A-Za-z_]\w*)\s*(\([^)]*\)(?:\s*->\s*[^:]+)?)/.exec(raw);
      const fallbackDefMatch = !defMatch ? /^(\s*)(async\s+)?def\s+([A-Za-z_]\w*)\s*\(/.exec(raw) : null;
      if (defMatch || fallbackDefMatch) {
        const isAsync = Boolean((defMatch ?? fallbackDefMatch)![2]);
        const name = (defMatch ?? fallbackDefMatch)![3];
        const sigText = defMatch ? compactSignature(defMatch[4].trim()) : undefined;
        const currentClass = classStack[classStack.length - 1];
        const isMethod = Boolean(currentClass && indent > currentClass.indent);

        // Skip deeply nested helper functions unless directly inside module or class
        if (indent === 0 || isMethod) {
          const exported = !name.startsWith('_');
          if (!isMethod && exported) exportsSet.add(name);
          const block = extractPythonBlock(lines, i);
          const bodySnippet = lines.slice(i, block.endLine).join('\n');
          const calls = extractCallsFromSnippet(bodySnippet, name);
          const capabilities = matchCapabilities(bodySnippet, [], compiled);
          const hasEndpoint = pendingEndpointIdx !== null;
          if (pendingEndpointIdx !== null && endpoints[pendingEndpointIdx]) {
            endpoints[pendingEndpointIdx].symbol = name;
          }
          pendingEndpointIdx = null;
          const doc = block.docstring ?? extractLeadingDocComment(lines, i, 'hash');
          const kind = isMethod ? 'method' : 'function';
          symbols.push({
            name,
            kind,
            parentName: isMethod && currentClass ? currentClass.name : undefined,
            exported,
            calls,
            capabilities,
            line: i + 1,
            endLine: block.endLine,
            signature: sigText,
            isAsync,
            doc,
            role: inferSymbolRole({ name, kind, capabilities, calls, hasEndpoint }),
          });
          if (name === 'main' && !isMethod) entryKinds.add('main');
        } else {
          pendingEndpointIdx = null;
        }
        continue;
      }

      const classMatch = /^(\s*)class\s+([A-Za-z_]\w*)/.exec(raw);
      if (classMatch && indent === 0) {
        pendingEndpointIdx = null;
        const name = classMatch[2];
        const exported = !name.startsWith('_');
        if (exported) exportsSet.add(name);
        const block = extractPythonBlock(lines, i);
        const doc = block.docstring ?? extractLeadingDocComment(lines, i, 'hash');
        classStack.push({ name, indent });
        symbols.push({
          name,
          kind: 'class',
          exported,
          calls: [],
          capabilities: [],
          line: i + 1,
          endLine: block.endLine,
          doc,
          role: 'model',
        });
        continue;
      }

      if (!trimmed.startsWith('@')) {
        pendingEndpointIdx = null;
      }

      if (/^if\s+__name__\s*==\s*['"]__main__['"]\s*:/.test(trimmed)) {
        entryKinds.add('cli');
      }

      // requests.get('/api/...') or httpx.post(...)
      const clientMatch = /(?:requests|httpx)\.(get|post|put|delete|patch)\(\s*['"]([^'"]+)['"]/.exec(trimmed);
      if (clientMatch && clientMatch[2].startsWith('/')) {
        apiCalls.push({
          method: clientMatch[1].toUpperCase(),
          routePath: normalizeRoutePath(clientMatch[2]),
        });
      }
    }

    const specifiers = imports.map((i) => i.specifier);
    return {
      language: 'Python',
      imports,
      exports: Array.from(exportsSet),
      symbols,
      capabilities: matchCapabilities(source, specifiers, compiled),
      endpoints,
      apiCalls,
      entryKinds: Array.from(entryKinds),
    };
  },

  resolveImport(
    fromFileRelPath: string,
    importRef: CodeImportRef,
    ctx: ResolveContext,
  ): string | string[] | undefined {
    const spec = importRef.specifier;
    let baseParts: string[];

    if (spec.startsWith('.')) {
      const leadingDots = /^\.+/.exec(spec)?.[0].length ?? 1;
      const rest = spec.slice(leadingDots);
      const fromDir = path.posix.dirname(fromFileRelPath);
      const dirParts = fromDir === '.' ? [] : fromDir.split('/');
      const popCount = Math.max(0, leadingDots - 1);
      if (popCount > dirParts.length) return undefined;
      baseParts = [...dirParts.slice(0, dirParts.length - popCount), ...(rest ? rest.split('.') : [])];
    } else {
      baseParts = spec.split('.');
    }

    const relStem = baseParts.join('/');
    // Common Python `src/` layout fallback (root src/ and nearest ancestor src/)
    const fromDirParts = path.posix.dirname(fromFileRelPath).split('/').filter((p) => p && p !== '.');
    const srcPrefixes = ['src'];
    const srcIdx = fromDirParts.lastIndexOf('src');
    if (srcIdx > 0) {
      srcPrefixes.unshift(fromDirParts.slice(0, srcIdx + 1).join('/'));
    }
    // Resolve the package initializer AND each requested submodule; one import can have multiple targets.
    for (const prefix of ['', ...srcPrefixes]) {
      const stem = path.posix.join(prefix, relStem);
      const moduleFile = `${stem}.py`;
      if (ctx.allFileRelPaths.has(moduleFile)) return moduleFile;
      const targets = new Set<string>();
      const init = path.posix.join(stem, '__init__.py');
      if (ctx.allFileRelPaths.has(init)) targets.add(init);
      for (const sym of importRef.symbols) {
        for (const candidate of [path.posix.join(stem, `${sym}.py`), path.posix.join(stem, sym, '__init__.py')]) {
          if (ctx.allFileRelPaths.has(candidate)) {
            targets.add(candidate);
            break;
          }
        }
      }
      if (targets.size) return [...targets];
    }

    return undefined;
  },
};
