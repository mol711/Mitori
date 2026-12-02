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

export const goAnalyzer: LanguageAnalyzer = {
  id: 'go',
  displayName: 'Go',

  analyze(_fileRelPath: string, source: string, rules: AnalysisRules): RawFileAnalysis {
    const compiled = compileCapabilityRules(rules);
    const imports: CodeImportRef[] = [];
    const exportsSet = new Set<string>();
    const symbols: SymbolSummary[] = [];
    const endpoints: EndpointInfo[] = [];
    const entryKinds = new Set<'cli' | 'http-endpoint' | 'ui-entry' | 'main'>();
    let packageName: string | undefined;

    const lines = source.split(/\r?\n/);
    let inImportBlock = false;

    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed || trimmed.startsWith('//')) continue;

      if (!packageName) {
        const pkgMatch = /^package\s+([A-Za-z_]\w*)/.exec(trimmed);
        if (pkgMatch) {
          packageName = pkgMatch[1];
          continue;
        }
      }

      if (trimmed === 'import (') {
        inImportBlock = true;
        continue;
      }
      if (inImportBlock) {
        if (trimmed === ')') {
          inImportBlock = false;
          continue;
        }
        const m = /^(?:[A-Za-z_]\w*\s+)?["`]([^"`]+)["`]/.exec(trimmed);
        if (m) {
          imports.push({ specifier: m[1], symbols: [], kind: 'namespace' });
        }
        continue;
      }

      const singleImp = /^import\s+(?:[A-Za-z_]\w*\s+)?["`]([^"`]+)["`]/.exec(trimmed);
      if (singleImp) {
        imports.push({ specifier: singleImp[1], symbols: [], kind: 'namespace' });
        continue;
      }

      const fnMatch = /^func\s+(?:\([^)]*?([A-Za-z_]\w*)\)\s+)?([A-Za-z_]\w*)\s*(\([^{]*)/.exec(trimmed);
      if (fnMatch) {
        const receiverType = fnMatch[1];
        const name = fnMatch[2];
        const sigText = compactSignature(fnMatch[3].replace(/\{$/, '').trim());
        const exported = /^[A-Z]/.test(name);
        if (exported) exportsSet.add(name);

        const endLine = extractBraceBlockEndLine(lines, i);
        const bodySnippet = lines.slice(i, endLine).join('\n');
        const calls = extractCallsFromSnippet(bodySnippet, name);
        const capabilities = matchCapabilities(bodySnippet, [], compiled);
        const doc = extractLeadingDocComment(lines, i, 'c');
        const kind = receiverType ? 'method' : 'function';
        symbols.push({
          name,
          kind,
          parentName: receiverType || undefined,
          exported,
          calls,
          capabilities,
          line: i + 1,
          endLine,
          signature: sigText,
          doc,
          role: inferSymbolRole({ name, kind, capabilities, calls }),
        });
        if (name === 'main' && packageName === 'main') {
          entryKinds.add('main');
          entryKinds.add('cli');
        }
        continue;
      }

      const typeMatch = /^type\s+([A-Za-z_]\w*)\s+(struct|interface)\b/.exec(trimmed);
      if (typeMatch) {
        const name = typeMatch[1];
        const exported = /^[A-Z]/.test(name);
        if (exported) exportsSet.add(name);
        const endLine = extractBraceBlockEndLine(lines, i);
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
      }

      const routeMatch = /HandleFunc\(\s*"([^"]+)"/.exec(trimmed);
      if (routeMatch) {
        endpoints.push({ method: 'ANY', routePath: normalizeRoutePath(routeMatch[1]) });
        entryKinds.add('http-endpoint');
      }
      const ginRoute = /\.(GET|POST|PUT|DELETE|PATCH)\(\s*"([^"]+)"/.exec(trimmed);
      if (ginRoute) {
        endpoints.push({ method: ginRoute[1], routePath: normalizeRoutePath(ginRoute[2]) });
        entryKinds.add('http-endpoint');
      }
    }

    const specifiers = imports.map((i) => i.specifier);
    return {
      language: 'Go',
      imports,
      exports: Array.from(exportsSet),
      symbols,
      capabilities: matchCapabilities(source, specifiers, compiled),
      endpoints,
      apiCalls: [],
      entryKinds: Array.from(entryKinds),
      packageName,
    };
  },

  resolveImport(
    fromFileRelPath: string,
    importRef: CodeImportRef,
    ctx: ResolveContext,
  ): string | undefined {
    const spec = importRef.specifier;

    // 1. Match against parsed go.mod module declarations
    for (const mod of ctx.goModules) {
      if (spec === mod.modulePath || spec.startsWith(`${mod.modulePath}/`)) {
        const sub = spec.slice(mod.modulePath.length).replace(/^\/+/, '');
        const targetDir = mod.dirRel ? (sub ? `${mod.dirRel}/${sub}` : mod.dirRel) : sub;
        const files = ctx.goPackages.get(targetDir);
        const target = files?.find((f) => f !== fromFileRelPath);
        if (target) return target;
      }
    }

    // 2. Only match non-stdlib module paths (must contain a domain dot like example.com/app/pkg)
    if (!spec.includes('.')) {
      return undefined;
    }
    for (const [dirRel, files] of ctx.goPackages.entries()) {
      if (!dirRel) continue;
      if (spec === dirRel || spec.endsWith(`/${dirRel}`)) {
        const target = files.find((f) => f !== fromFileRelPath);
        if (target) return target;
      }
    }
    return undefined;
  },
};
