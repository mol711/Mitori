import path from 'node:path';
import type { AnalysisRules, CodeImportRef, SymbolSummary } from '../../../shared/types.js';
import {
  compileCapabilityRules,
  matchCapabilities,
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

const EXT_LANGUAGE_MAP: Record<string, string> = {
  '.java': 'Java',
  '.kt': 'Kotlin',
  '.kts': 'Kotlin',
  '.rb': 'Ruby',
  '.php': 'PHP',
  '.c': 'C',
  '.cpp': 'C++',
  '.cc': 'C++',
  '.h': 'C/C++ Header',
  '.hpp': 'C++ Header',
  '.gd': 'GDScript',
  '.lua': 'Lua',
  '.swift': 'Swift',
};

export const genericAnalyzer: LanguageAnalyzer = {
  id: 'generic',
  displayName: 'Generic Code',

  analyze(fileRelPath: string, source: string, rules: AnalysisRules): RawFileAnalysis {
    const compiled = compileCapabilityRules(rules);
    const imports: CodeImportRef[] = [];
    const symbols: SymbolSummary[] = [];
    const entryKinds = new Set<'cli' | 'http-endpoint' | 'ui-entry' | 'main'>();

    const lines = source.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('#')) continue;

      const inc = /^#include\s+[<"]([^>"]+)[>"]/.exec(trimmed);
      if (inc) {
        imports.push({ specifier: inc[1], symbols: [], kind: 'static' });
        continue;
      }

      const imp = /^(?:import|require_relative|require)\s+['"]?([A-Za-z0-9_./:-]+)['"]?/.exec(trimmed);
      if (imp) {
        imports.push({ specifier: imp[1], symbols: [], kind: 'static' });
        continue;
      }

      const fnMatch = /^(?:public\s+|private\s+|protected\s+)?(?:static\s+)?(?:func|fn|def|function|void|int)\s+([A-Za-z_]\w*)\s*(\([^{]*)/.exec(trimmed);
      if (fnMatch) {
        const name = fnMatch[1];
        const sigText = compactSignature(fnMatch[2].replace(/\{$/, '').trim());
        const endLine = trimmed.includes('{') || lines[i + 1]?.trim().startsWith('{')
          ? extractBraceBlockEndLine(lines, i)
          : i + 1;
        const bodySnippet = lines.slice(i, endLine).join('\n');
        const calls = extractCallsFromSnippet(bodySnippet, name);
        const capabilities = matchCapabilities(bodySnippet, [], compiled);
        const doc = extractLeadingDocComment(lines, i, 'c') ?? extractLeadingDocComment(lines, i, 'hash');
        symbols.push({
          name,
          kind: 'function',
          exported: !trimmed.startsWith('private'),
          calls,
          capabilities,
          line: i + 1,
          endLine,
          signature: sigText,
          doc,
          role: inferSymbolRole({ name, kind: 'function', capabilities, calls }),
        });
        if (name === 'main') entryKinds.add('main');
      }

      const classMatch = /^(?:public\s+)?(?:class|interface|struct)\s+([A-Za-z_]\w*)/.exec(trimmed);
      if (classMatch) {
        const endLine = trimmed.includes('{') || lines[i + 1]?.trim().startsWith('{')
          ? extractBraceBlockEndLine(lines, i)
          : i + 1;
        const doc = extractLeadingDocComment(lines, i, 'c') ?? extractLeadingDocComment(lines, i, 'hash');
        symbols.push({
          name: classMatch[1],
          kind: 'class',
          exported: true,
          calls: [],
          capabilities: [],
          line: i + 1,
          endLine,
          doc,
          role: 'model',
        });
      }
    }

    const ext = path.posix.extname(fileRelPath).toLowerCase();
    const language = EXT_LANGUAGE_MAP[ext] ?? (ext ? ext.slice(1).toUpperCase() : 'Code');
    const specifiers = imports.map((i) => i.specifier);

    return {
      language,
      imports,
      exports: symbols.filter((s) => s.exported).map((s) => s.name),
      symbols,
      capabilities: matchCapabilities(source, specifiers, compiled),
      endpoints: [],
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
    if (!spec.includes('/') && !spec.includes('.')) return undefined;
    const fromDir = path.posix.dirname(fromFileRelPath);
    const normalized = path.posix.normalize(
      path.posix.join(fromDir === '.' ? '' : fromDir, spec),
    );
    if (ctx.allFileRelPaths.has(normalized)) {
      return normalized;
    }
    return undefined;
  },
};
