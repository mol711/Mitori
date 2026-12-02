import path from 'node:path';
import type { AnalysisRules } from '../../shared/types.js';
import { csharpAnalyzer } from './analyzers/csharp.js';
import { genericAnalyzer } from './analyzers/generic.js';
import { goAnalyzer } from './analyzers/go.js';
import { pythonAnalyzer } from './analyzers/python.js';
import { rustAnalyzer } from './analyzers/rust.js';
import { typescriptAnalyzer } from './analyzers/typescript.js';
import type { LanguageAnalyzer } from './types.js';

const BUILTIN_ANALYZERS: Record<string, LanguageAnalyzer> = {
  typescript: typescriptAnalyzer,
  python: pythonAnalyzer,
  csharp: csharpAnalyzer,
  rust: rustAnalyzer,
  go: goAnalyzer,
  generic: genericAnalyzer,
};

export function selectAnalyzerForFile(
  fileRelPath: string,
  rules: AnalysisRules,
): LanguageAnalyzer | undefined {
  const ext = path.posix.extname(fileRelPath).toLowerCase();
  if (!ext) return undefined;

  for (const langRule of rules.languages) {
    if (!langRule.enabled) continue;
    if (langRule.extensions.includes(ext)) {
      return BUILTIN_ANALYZERS[langRule.id] ?? genericAnalyzer;
    }
  }
  return undefined;
}
