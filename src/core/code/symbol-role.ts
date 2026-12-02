import type { CapabilityTag, SymbolKind, SymbolRole } from '../../shared/types.js';

const CALL_STOP_WORDS = new Set([
  'if',
  'for',
  'while',
  'switch',
  'catch',
  'return',
  'sizeof',
  'typeof',
  'nameof',
  'match',
  'fn',
  'func',
  'def',
  'class',
  'new',
  'await',
  'async',
  'super',
  'self',
  'this',
  'len',
  'range',
  'print',
  'println',
  'printf',
  'fmt',
  'Ok',
  'Err',
  'Some',
  'None',
]);

const IO_WRITE_VERBS = [
  'write',
  'save',
  'export',
  'persist',
  'store',
  'delete',
  'remove',
  'create',
  'append',
  'dump',
  'emit',
];
const IO_READ_VERBS = ['read', 'load', 'scan', 'open', 'parse', 'walk', 'import'];
const STATE_VERBS = ['use', 'set', 'update', 'toggle', 'reset', 'clear'];
const VALIDATE_VERBS = [
  'is',
  'has',
  'can',
  'should',
  'check',
  'validate',
  'verify',
  'match',
  'test',
  'filter',
  'assert',
  'detect',
  'guard',
  'sanitize',
  'ensure',
];
const QUERY_VERBS = [
  'get',
  'find',
  'collect',
  'select',
  'resolve',
  'search',
  'lookup',
  'list',
  'count',
  'extract',
  'inspect',
  'index',
  'query',
  'fetch',
];
const TRANSFORM_VERBS = [
  'build',
  'compute',
  'calculate',
  'format',
  'normalize',
  'flatten',
  'compile',
  'convert',
  'transform',
  'render',
  'map',
  'merge',
  'sort',
  'group',
  'infer',
  'classify',
  'analyze',
  'summarize',
  'describe',
  'make',
  'to',
];

function matchesVerbPrefix(name: string, verbs: string[]): boolean {
  const lower = name.toLowerCase();
  for (const v of verbs) {
    if (!lower.startsWith(v)) continue;
    const nextChar = name[v.length];
    if (nextChar === '_' || (nextChar !== undefined && nextChar >= 'A' && nextChar <= 'Z')) {
      return true;
    }
  }
  return false;
}

/** Infer a semantic role for a symbol based on kind, capabilities, endpoints, and naming. */
export function inferSymbolRole(input: {
  name: string;
  kind: SymbolKind;
  capabilities: CapabilityTag[];
  calls: string[];
  hasEndpoint?: boolean;
}): SymbolRole {
  const { name, kind, capabilities, hasEndpoint } = input;

  if (kind === 'type' || kind === 'class') {
    return 'model';
  }
  if (kind === 'component') {
    return 'ui-component';
  }
  if (kind === 'handler' || matchesVerbPrefix(name, ['handle', 'on'])) {
    return 'event-handler';
  }
  if (hasEndpoint || capabilities.includes('http-server')) {
    return 'server-route';
  }
  if (/^(?:main|run|start|bootstrap|cli)$/i.test(name)) {
    return 'entry';
  }
  if (capabilities.includes('process')) {
    return 'process-exec';
  }
  if (capabilities.includes('http-client')) {
    return 'data-fetch';
  }
  if (
    capabilities.includes('fs-write') ||
    capabilities.includes('db-storage') ||
    matchesVerbPrefix(name, IO_WRITE_VERBS)
  ) {
    return 'io-write';
  }
  if (capabilities.includes('fs-read') || matchesVerbPrefix(name, IO_READ_VERBS)) {
    return 'io-read';
  }
  if (capabilities.includes('ui-state') || matchesVerbPrefix(name, STATE_VERBS)) {
    return 'state';
  }
  if (matchesVerbPrefix(name, VALIDATE_VERBS)) {
    return 'validate';
  }
  if (matchesVerbPrefix(name, QUERY_VERBS)) {
    return 'query';
  }
  if (matchesVerbPrefix(name, TRANSFORM_VERBS)) {
    return 'transform';
  }
  return 'helper';
}

/** Collapse whitespace and truncate a function signature to at most 96 characters. */
export function compactSignature(raw: string): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= 96) {
    return collapsed;
  }
  return `${collapsed.slice(0, 93).trimEnd()}...`;
}

/** Clean a raw doc comment or docstring into a concise single-line summary. */
export function cleanDocSummary(raw: string): string | undefined {
  if (!raw) return undefined;
  const cleanedLines: string[] = [];

  for (const line of raw.split(/\r?\n/)) {
    let s = line.trim();
    s = s
      .replace(/^\/\*\*?/, '')
      .replace(/\*\/$/, '')
      .replace(/^\*\s?/, '')
      .replace(/^\/\/\/\s?/, '')
      .replace(/^\/\/\s?/, '')
      .replace(/^#\s?/, '')
      .replace(/^"""/, '')
      .replace(/"""$/, '')
      .replace(/^'''/, '')
      .replace(/'''$/, '')
      .replace(/<\/?(?:summary|remarks|para)>/gi, '')
      .trim();

    if (!s) continue;
    if (/^(?:@param|@returns?|@throws|@example|Args:|Returns:|Raises:|Examples?:)/i.test(s)) {
      break;
    }
    cleanedLines.push(s);
  }

  const joined = cleanedLines.join(' ').replace(/\s+/g, ' ').trim();
  if (!joined) return undefined;

  const firstSentenceMatch = /^(.+?[.。])(?:\s|$)/.exec(joined);
  const candidate = firstSentenceMatch ? firstSentenceMatch[1].trim() : joined;
  if (candidate.length <= 140) {
    return candidate;
  }
  return `${candidate.slice(0, 137).trimEnd()}...`;
}

/** Extract a leading doc comment block immediately above a declaration line. */
export function extractLeadingDocComment(
  lines: string[],
  declLineIdx: number,
  style: 'c' | 'hash',
): string | undefined {
  let cursor = declLineIdx - 1;
  // Skip immediate decorators or attributes above the declaration
  let skippedAttrs = 0;
  while (cursor >= 0 && skippedAttrs < 3) {
    const t = lines[cursor].trim();
    if (/^(?:@|#\[|\[[A-Za-z_])/.test(t)) {
      cursor -= 1;
      skippedAttrs += 1;
    } else {
      break;
    }
  }

  const collected: string[] = [];
  const limit = Math.max(0, cursor - 11);

  if (style === 'hash') {
    for (let i = cursor; i >= limit; i--) {
      const t = lines[i].trim();
      if (!t.startsWith('#')) break;
      collected.unshift(t);
    }
    return collected.length ? cleanDocSummary(collected.join('\n')) : undefined;
  }

  if (cursor < 0) return undefined;
  const firstAbove = lines[cursor].trim();

  // Single or multi-line C-style doc block ending above declaration
  if (firstAbove.endsWith('*/')) {
    for (let i = cursor; i >= limit; i--) {
      const t = lines[i].trim();
      collected.unshift(t);
      if (t.startsWith('/*')) {
        return cleanDocSummary(collected.join('\n'));
      }
    }
    return undefined;
  }

  // Consecutive // or /// doc lines
  for (let i = cursor; i >= limit; i--) {
    const t = lines[i].trim();
    if (!t.startsWith('//')) break;
    collected.unshift(t);
  }
  return collected.length ? cleanDocSummary(collected.join('\n')) : undefined;
}

/** Find the 1-based closing line of a brace-delimited block starting on or after startIdx. */
export function extractBraceBlockEndLine(
  lines: string[],
  startIdx: number,
  maxScan = 600,
): number {
  const endLimit = Math.min(lines.length, startIdx + maxScan);
  let braceDepth = 0;
  let seenOpen = false;
  let inBlockComment = false;
  let activeQuote: '"' | '`' | null = null;

  for (let lineIdx = startIdx; lineIdx < endLimit; lineIdx++) {
    const line = lines[lineIdx];
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      const next = i + 1 < line.length ? line[i + 1] : '';

      if (inBlockComment) {
        if (ch === '*' && next === '/') {
          inBlockComment = false;
          i += 1;
        }
        continue;
      }

      if (activeQuote) {
        if (ch === '\\' && activeQuote === '"') {
          i += 1;
          continue;
        }
        if (ch === activeQuote) {
          activeQuote = null;
        }
        continue;
      }

      if (ch === '/' && next === '*') {
        inBlockComment = true;
        i += 1;
        continue;
      }
      if (ch === '/' && next === '/') {
        break;
      }
      if (ch === '"' || ch === '`') {
        activeQuote = ch;
        continue;
      }
      if (ch === "'") {
        // Consume single-line char/string literal without breaking on Rust lifetimes ('a)
        const closeOffset = line.slice(i + 1).match(/^(?:\\.|[^'\\\r\n])*'/);
        if (closeOffset) {
          i += closeOffset[0].length;
        }
        continue;
      }

      if (ch === '{') {
        braceDepth += 1;
        seenOpen = true;
      } else if (ch === '}') {
        if (seenOpen) {
          braceDepth -= 1;
          if (braceDepth <= 0) {
            return lineIdx + 1;
          }
        }
      }
    }
    if (activeQuote === '"') {
      activeQuote = null;
    }
  }

  return Math.min(lines.length, startIdx + 1);
}

/** Find the 1-based end line and optional docstring for an indented Python block. */
export function extractPythonBlock(
  lines: string[],
  startIdx: number,
  maxScan = 600,
): { endLine: number; docstring?: string } {
  const endLimit = Math.min(lines.length, startIdx + maxScan);
  const baseIndent = lines[startIdx].match(/^\s*/)?.[0].length ?? 0;

  // Walk past multi-line def/class signature headers until ')' balances and ':' appears
  let headerEndIdx = startIdx;
  let parenDepth = 0;
  for (let i = startIdx; i < endLimit; i++) {
    const noComment = lines[i].replace(/#.*$/, '');
    for (const ch of noComment) {
      if (ch === '(') parenDepth += 1;
      else if (ch === ')' && parenDepth > 0) parenDepth -= 1;
    }
    headerEndIdx = i;
    if (parenDepth === 0 && noComment.trimEnd().endsWith(':')) {
      break;
    }
  }

  let bodyEndIdx = headerEndIdx;
  let docstring: string | undefined;
  let checkedDocstring = false;

  for (let i = headerEndIdx + 1; i < endLimit; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed) continue;

    const indent = raw.match(/^\s*/)?.[0].length ?? 0;
    if (indent <= baseIndent && !trimmed.startsWith('#')) {
      break;
    }

    bodyEndIdx = i;

    if (!checkedDocstring && !trimmed.startsWith('#')) {
      checkedDocstring = true;
      const quote = trimmed.startsWith('"""')
        ? '"""'
        : trimmed.startsWith("'''")
          ? "'''"
          : null;
      if (quote) {
        const afterOpen = trimmed.slice(3);
        const sameLineClose = afterOpen.indexOf(quote);
        if (sameLineClose !== -1) {
          docstring = cleanDocSummary(afterOpen.slice(0, sameLineClose));
        } else {
          const docParts = [afterOpen];
          for (let j = i + 1; j < endLimit; j++) {
            const docLine = lines[j];
            bodyEndIdx = j;
            const closeIdx = docLine.indexOf(quote);
            if (closeIdx !== -1) {
              docParts.push(docLine.slice(0, closeIdx));
              i = j;
              break;
            }
            docParts.push(docLine);
          }
          docstring = cleanDocSummary(docParts.join('\n'));
        }
      }
    }
  }

  return {
    endLine: bodyEndIdx + 1,
    docstring,
  };
}

/** Extract unique function/method calls from a source snippet, excluding control keywords and self. */
export function extractCallsFromSnippet(snippet: string, selfName?: string): string[] {
  const sanitized = snippet
    .replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|#[^\r\n]*/g, ' ')
    .replace(/@"(?:""|[^"])*"|"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|`(?:\\.|[^`\\])*`/g, ' ');

  const calls = new Set<string>();
  const re = /\b([A-Za-z_]\w*)\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sanitized)) !== null) {
    const name = m[1];
    if (name === selfName || CALL_STOP_WORDS.has(name)) {
      continue;
    }
    calls.add(name);
    if (calls.size >= 25) break;
  }
  return Array.from(calls);
}
