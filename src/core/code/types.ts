import type {
  AnalysisRules,
  ApiCallInfo,
  CapabilityTag,
  CodeImportRef,
  EndpointInfo,
  SymbolSummary,
} from '../../shared/types.js';

export interface RawFileAnalysis {
  language: string;
  imports: CodeImportRef[];
  exports: string[];
  symbols: SymbolSummary[];
  capabilities: CapabilityTag[];
  endpoints: EndpointInfo[];
  apiCalls: ApiCallInfo[];
  entryKinds: Array<'cli' | 'http-endpoint' | 'ui-entry' | 'main'>;
  namespaces?: string[];
  packageName?: string;
}

export interface GoModuleInfo {
  dirRel: string;
  modulePath: string;
}

export interface ResolveContext {
  rootId: string;
  allFileRelPaths: Set<string>;
  csharpNamespaces: Map<string, string[]>;
  csharpTypes?: Map<string, string[]>;
  goPackages: Map<string, string[]>;
  goModules: GoModuleInfo[];
}

export interface LanguageAnalyzer {
  id: string;
  displayName: string;
  analyze(fileRelPath: string, source: string, rules: AnalysisRules): RawFileAnalysis;
  resolveImport(
    fromFileRelPath: string,
    importRef: CodeImportRef,
    ctx: ResolveContext,
  ): string | string[] | undefined;
}

export interface CompiledCapabilityRule {
  tag: Exclude<CapabilityTag, 'pure'>;
  importRegexes: RegExp[];
  callRegexes: RegExp[];
}

export function compileCapabilityRules(rules: AnalysisRules): CompiledCapabilityRule[] {
  return rules.capabilities.map((rule) => ({
    tag: rule.tag,
    importRegexes: rule.importPatterns.map((p) => new RegExp(p, 'i')),
    callRegexes: rule.callPatterns.map((p) => new RegExp(p, 'i')),
  }));
}

export function matchCapabilities(
  sourceSnippet: string,
  importSpecifiers: string[],
  compiled: CompiledCapabilityRule[],
): CapabilityTag[] {
  const tags = new Set<CapabilityTag>();
  for (const rule of compiled) {
    let matched = false;
    for (const spec of importSpecifiers) {
      if (rule.importRegexes.some((re) => re.test(spec))) {
        matched = true;
        break;
      }
    }
    if (!matched && rule.callRegexes.some((re) => re.test(sourceSnippet))) {
      matched = true;
    }
    if (matched) {
      tags.add(rule.tag);
    }
  }
  return Array.from(tags);
}

export function normalizeRoutePath(raw: string): string {
  const clean = raw.trim().split('?')[0];
  if (!clean.startsWith('/')) {
    return `/${clean}`;
  }
  return clean;
}
