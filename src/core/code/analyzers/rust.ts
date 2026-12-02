import path from 'node:path';
import type {
  AnalysisRules,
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
  extractBraceBlockEndLine,
  extractCallsFromSnippet,
  extractLeadingDocComment,
  inferSymbolRole,
} from '../symbol-role.js';

export const rustAnalyzer: LanguageAnalyzer = {
  id: 'rust',
  displayName: 'Rust',

  analyze(_fileRelPath: string, source: string, rules: AnalysisRules): RawFileAnalysis {
    const compiled = compileCapabilityRules(rules);
    const imports: CodeImportRef[] = [];
    const exportsSet = new Set<string>();
    const symbols: SymbolSummary[] = [];
    const endpoints: EndpointInfo[] = [];
    const entryKinds = new Set<'cli' | 'http-endpoint' | 'ui-entry' | 'main'>();

    const lines = source.split(/\r?\n/);
    let currentImplType: string | undefined;
    let currentImplEndLine = 0;
    let pendingEndpointIdx: number | null = null;

    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed || trimmed.startsWith('//')) continue;

      if (currentImplType && i + 1 > currentImplEndLine) {
        currentImplType = undefined;
      }

      const modMatch = /^(?:pub\s+)?mod\s+([A-Za-z_]\w*)\s*;/.exec(trimmed);
      if (modMatch) {
        imports.push({ specifier: `mod::${modMatch[1]}`, symbols: [modMatch[1]], kind: 'static' });
        pendingEndpointIdx = null;
        continue;
      }

      const useMatch = /^(?:pub\s+)?use\s+([^;]+);/.exec(trimmed);
      if (useMatch) {
        imports.push({ specifier: useMatch[1].trim(), symbols: [], kind: 'static' });
        pendingEndpointIdx = null;
        continue;
      }

      const implMatch = /^impl(?:<[^>]*>)?\s+(?:[A-Za-z_][\w:<>]*\s+for\s+)?([A-Za-z_]\w*)/.exec(trimmed);
      if (implMatch && trimmed.includes('{')) {
        currentImplType = implMatch[1];
        currentImplEndLine = extractBraceBlockEndLine(lines, i);
        pendingEndpointIdx = null;
        continue;
      }

      const fnMatch = /^(pub(?:\([^)]*\))?\s+)?(async\s+)?fn\s+([A-Za-z_]\w*)(?:<[^>]*>)?\s*(\([^{]*)/.exec(trimmed);
      if (fnMatch) {
        const exported = Boolean(fnMatch[1]);
        const isAsync = Boolean(fnMatch[2]);
        const name = fnMatch[3];
        const sigText = compactSignature(fnMatch[4].replace(/\{$/, '').trim());
        if (exported && !currentImplType) exportsSet.add(name);

        const endLine = extractBraceBlockEndLine(lines, i);
        const bodySnippet = lines.slice(i, endLine).join('\n');
        const calls = extractCallsFromSnippet(bodySnippet, name);
        const capabilities = matchCapabilities(bodySnippet, [], compiled);
        const doc = extractLeadingDocComment(lines, i, 'c');
        const hasEndpoint = pendingEndpointIdx !== null;
        if (pendingEndpointIdx !== null && endpoints[pendingEndpointIdx]) {
          endpoints[pendingEndpointIdx].symbol = name;
        }
        pendingEndpointIdx = null;

        const kind = currentImplType ? 'method' : 'function';
        symbols.push({
          name,
          kind,
          parentName: currentImplType,
          exported,
          calls,
          capabilities,
          line: i + 1,
          endLine,
          signature: sigText,
          isAsync,
          doc,
          role: inferSymbolRole({ name, kind, capabilities, calls, hasEndpoint }),
        });
        if (name === 'main' && !currentImplType) {
          entryKinds.add('main');
          entryKinds.add('cli');
        }
        continue;
      }

      const typeMatch = /^(pub(?:\([^)]*\))?\s+)?(struct|enum|trait)\s+([A-Za-z_]\w*)/.exec(trimmed);
      if (typeMatch) {
        pendingEndpointIdx = null;
        const exported = Boolean(typeMatch[1]);
        const name = typeMatch[3];
        if (exported) exportsSet.add(name);
        const endLine = trimmed.includes('{') ? extractBraceBlockEndLine(lines, i) : i + 1;
        const doc = extractLeadingDocComment(lines, i, 'c');
        symbols.push({
          name,
          kind: typeMatch[2] === 'struct' ? 'class' : 'type',
          exported,
          calls: [],
          capabilities: [],
          line: i + 1,
          endLine,
          doc,
          role: 'model',
        });
        continue;
      }

      const routeMatch = /\.route\(\s*"([^"]+)"/.exec(trimmed);
      if (routeMatch) {
        endpoints.push({ method: 'ANY', routePath: normalizeRoutePath(routeMatch[1]) });
        entryKinds.add('http-endpoint');
      }
      const actixAttr = /^#\[(get|post|put|delete|patch)\(\s*"([^"]+)"\s*\)\]/.exec(trimmed);
      if (actixAttr) {
        endpoints.push({
          method: actixAttr[1].toUpperCase(),
          routePath: normalizeRoutePath(actixAttr[2]),
        });
        pendingEndpointIdx = endpoints.length - 1;
        entryKinds.add('http-endpoint');
        continue;
      }
      if (!trimmed.startsWith('#[')) {
        pendingEndpointIdx = null;
      }
    }

    const specifiers = imports.map((i) => i.specifier);
    return {
      language: 'Rust',
      imports,
      exports: Array.from(exportsSet),
      symbols,
      capabilities: matchCapabilities(source, specifiers, compiled),
      endpoints,
      apiCalls: [],
      entryKinds: Array.from(entryKinds),
    };
  },

  resolveImport(
    fromFileRelPath: string,
    importRef: CodeImportRef,
    ctx: ResolveContext,
  ): string | undefined {
    const spec = importRef.specifier;
    const fromDir = path.posix.dirname(fromFileRelPath);

    if (spec.startsWith('mod::')) {
      const modName = spec.slice('mod::'.length);
      const base = fromDir === '.' ? modName : `${fromDir}/${modName}`;
      if (ctx.allFileRelPaths.has(`${base}.rs`)) return `${base}.rs`;
      if (ctx.allFileRelPaths.has(`${base}/mod.rs`)) return `${base}/mod.rs`;
      return undefined;
    }

    const clean = spec.split('{')[0].replace(/::\*$/, '').trim();
    if (clean.startsWith('crate::')) {
      const parts = clean.slice('crate::'.length).split('::').filter(Boolean);
      const fromParts = fromDir === '.' ? [] : fromDir.split('/');
      const srcIdx = fromParts.lastIndexOf('src');
      const crateSrcRoot = srcIdx !== -1 ? fromParts.slice(0, srcIdx + 1).join('/') : 'src';
      for (let len = parts.length; len >= 1; len--) {
        const stem = `${crateSrcRoot}/${parts.slice(0, len).join('/')}`;
        if (ctx.allFileRelPaths.has(`${stem}.rs`)) return `${stem}.rs`;
        if (ctx.allFileRelPaths.has(`${stem}/mod.rs`)) return `${stem}/mod.rs`;
      }
    } else if (clean.startsWith('super::')) {
      const parentDir = path.posix.dirname(fromDir);
      const rest = clean.slice('super::'.length).split('::').filter(Boolean);
      if (rest.length > 0) {
        const base = parentDir === '.' ? rest[0] : `${parentDir}/${rest[0]}`;
        if (ctx.allFileRelPaths.has(`${base}.rs`)) return `${base}.rs`;
        if (ctx.allFileRelPaths.has(`${base}/mod.rs`)) return `${base}/mod.rs`;
      }
    }

    return undefined;
  },
};
