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

export const csharpAnalyzer: LanguageAnalyzer = {
  id: 'csharp',
  displayName: 'C#',

  analyze(_fileRelPath: string, source: string, rules: AnalysisRules): RawFileAnalysis {
    const compiled = compileCapabilityRules(rules);
    const imports: CodeImportRef[] = [];
    const exportsSet = new Set<string>();
    const symbols: SymbolSummary[] = [];
    const endpoints: EndpointInfo[] = [];
    const namespaces: string[] = [];
    const entryKinds = new Set<'cli' | 'http-endpoint' | 'ui-entry' | 'main'>();

    const lines = source.split(/\r?\n/);
    let currentClassName: string | undefined;
    let currentClassEndLine = 0;
    let pendingEndpointIdx: number | null = null;

    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed || trimmed.startsWith('//')) continue;

      if (currentClassName && i + 1 > currentClassEndLine) {
        currentClassName = undefined;
      }

      const usingMatch = /^using\s+(?:static\s+)?([A-Za-z_][\w.]*)\s*;/.exec(trimmed);
      if (usingMatch) {
        imports.push({ specifier: usingMatch[1], symbols: [], kind: 'namespace' });
        pendingEndpointIdx = null;
        continue;
      }

      const nsMatch = /^namespace\s+([A-Za-z_][\w.]*)/.exec(trimmed);
      if (nsMatch) {
        namespaces.push(nsMatch[1]);
        pendingEndpointIdx = null;
        continue;
      }

      const typeMatch = /^(?:public|internal|private|protected)?\s*(?:static|sealed|abstract|partial)?\s*(class|record|struct|interface)\s+([A-Za-z_]\w*)/.exec(trimmed);
      if (typeMatch) {
        pendingEndpointIdx = null;
        const name = typeMatch[2];
        const exported = trimmed.startsWith('public');
        if (exported) exportsSet.add(name);
        const endLine = extractBraceBlockEndLine(lines, i);
        const doc = extractLeadingDocComment(lines, i, 'c');
        if (typeMatch[1] !== 'interface') {
          currentClassName = name;
          currentClassEndLine = endLine;
        }
        symbols.push({
          name,
          kind: typeMatch[1] === 'interface' ? 'type' : 'class',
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

      const httpAttr = /^\[(HttpGet|HttpPost|HttpPut|HttpDelete|HttpPatch)(?:\(\s*"([^"]+)"\s*\))?\]/.exec(trimmed);
      if (httpAttr) {
        const method = httpAttr[1].replace('Http', '').toUpperCase();
        const routePath = normalizeRoutePath(httpAttr[2] ?? '/');
        endpoints.push({ method, routePath });
        pendingEndpointIdx = endpoints.length - 1;
        entryKinds.add('http-endpoint');
        continue;
      }

      const mapEndpoint = /\.(MapGet|MapPost|MapPut|MapDelete|MapPatch)\(\s*"([^"]+)"/.exec(trimmed);
      if (mapEndpoint) {
        const method = mapEndpoint[1].replace('Map', '').toUpperCase();
        endpoints.push({ method, routePath: normalizeRoutePath(mapEndpoint[2]) });
        entryKinds.add('http-endpoint');
      }

      const methodMatch = /^(?:public|private|internal|protected)\s+((?:static\s+|async\s+|virtual\s+|override\s+)*)[\w<>[\]?,\s]+\s+([A-Za-z_]\w*)\s*(\([^{]*)/.exec(trimmed);
      if (methodMatch) {
        const modifiers = methodMatch[1];
        const isAsync = /\basync\b/.test(modifiers);
        const name = methodMatch[2];
        const sigText = compactSignature(methodMatch[3].replace(/\{$/, '').trim());
        const exported = trimmed.startsWith('public');
        if (exported && !currentClassName) exportsSet.add(name);

        const endLine = trimmed.includes('{') || lines[i + 1]?.trim().startsWith('{')
          ? extractBraceBlockEndLine(lines, i)
          : i + 1;
        const bodySnippet = lines.slice(i, endLine).join('\n');
        const calls = extractCallsFromSnippet(bodySnippet, name);
        const capabilities = matchCapabilities(bodySnippet, [], compiled);
        const doc = extractLeadingDocComment(lines, i, 'c');
        const hasEndpoint = pendingEndpointIdx !== null;
        if (pendingEndpointIdx !== null && endpoints[pendingEndpointIdx]) {
          endpoints[pendingEndpointIdx].symbol = name;
        }
        pendingEndpointIdx = null;

        symbols.push({
          name,
          kind: 'method',
          parentName: currentClassName,
          exported,
          calls,
          capabilities,
          line: i + 1,
          endLine,
          signature: sigText,
          isAsync,
          doc,
          role: inferSymbolRole({ name, kind: 'method', capabilities, calls, hasEndpoint }),
        });
        if (name === 'Main') {
          entryKinds.add('main');
          entryKinds.add('cli');
        }
        continue;
      }

      if (!trimmed.startsWith('[')) {
        pendingEndpointIdx = null;
      }
    }

    // Type references may be in the current namespace, with no `using` statement.
    // Strip comments/literals before matching identifiers to avoid references from prose.
    const referenceSource = source
      .replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|@"(?:""|[^"])*"|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, ' ')
      .replace(/\b(?:using|namespace)\s+[^;{]+[;{]/g, ' ')
      .replace(/\b(?:class|record|struct|interface)\s+\w+/g, ' ');
    const references = [...new Set(referenceSource.match(/\b[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*/g) ?? [])];
    for (const imp of imports) imp.symbols = references;
    for (const ns of [...namespaces, '', '#qualified']) {
      imports.push({ specifier: ns, symbols: references, kind: 'namespace' });
    }
    const specifiers = imports.map((i) => i.specifier);
    return {
      language: 'C#',
      imports,
      exports: Array.from(exportsSet),
      symbols,
      capabilities: matchCapabilities(source, specifiers, compiled),
      endpoints,
      apiCalls: [],
      entryKinds: Array.from(entryKinds),
      namespaces,
    };
  },

  resolveImport(
    fromFileRelPath: string,
    importRef: CodeImportRef,
    ctx: ResolveContext,
  ): string[] | undefined {
    const targets = new Set<string>();
    for (const reference of importRef.symbols) {
      const parts = reference.split('.');
      for (let length = parts.length; length > 0; length--) {
        const typeName = parts.slice(0, length).join('.');
        const key = importRef.specifier === '#qualified' || !importRef.specifier
          ? typeName : `${importRef.specifier}.${typeName}`;
        for (const candidate of ctx.csharpTypes?.get(key) ?? []) {
          if (candidate !== fromFileRelPath) targets.add(candidate);
        }
      }
    }
    return targets.size ? [...targets] : undefined;
  },
};
