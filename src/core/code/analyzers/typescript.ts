import path from 'node:path';
import ts from 'typescript';
import type {
  AnalysisRules,
  ApiCallInfo,
  CodeImportRef,
  EndpointInfo,
  SymbolKind,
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
  cleanDocSummary,
  compactSignature,
  inferSymbolRole,
} from '../symbol-role.js';

const TS_CANDIDATE_EXTS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];

function getScriptKind(fileRelPath: string): ts.ScriptKind {
  const ext = path.posix.extname(fileRelPath).toLowerCase();
  if (ext === '.tsx') return ts.ScriptKind.TSX;
  if (ext === '.jsx') return ts.ScriptKind.JSX;
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function hasExportModifier(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  const mods = ts.getModifiers(node);
  return Boolean(mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
}

function isAsyncFunctionNode(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  const mods = ts.getModifiers(node);
  return Boolean(mods?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword));
}

function hasPrivateModifier(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  const mods = ts.getModifiers(node);
  return Boolean(mods?.some((m) => m.kind === ts.SyntaxKind.PrivateKeyword));
}

function unwrapExpr(expr: ts.Expression | undefined): ts.Expression | undefined {
  let cur = expr;
  while (
    cur &&
    (ts.isAsExpression(cur) ||
      ts.isSatisfiesExpression(cur) ||
      ts.isTypeAssertionExpression(cur) ||
      ts.isParenthesizedExpression(cur))
  ) {
    cur = cur.expression;
  }
  return cur;
}

function formatTsSignature(fn: ts.SignatureDeclarationBase, sf: ts.SourceFile): string {
  const params = fn.parameters.map((p) => {
    const rest = p.dotDotDotToken ? '...' : '';
    const opt = p.questionToken ? '?' : '';
    const rawName = p.name.getText(sf).replace(/\s+/g, ' ');
    return `${rest}${rawName}${opt}`;
  });
  const ret = fn.type ? `: ${fn.type.getText(sf).replace(/\s+/g, ' ')}` : '';
  return compactSignature(`(${params.join(', ')})${ret}`);
}

function extractTsDoc(node: ts.Node, source: string, sf: ts.SourceFile): string | undefined {
  const ranges = ts.getLeadingCommentRanges(source, node.getFullStart());
  if (!ranges || ranges.length === 0) return undefined;
  const lastRange = ranges[ranges.length - 1];
  // Group contiguous trailing // lines ending at the same region
  const startPos = sf.getLineAndCharacterOfPosition(lastRange.end).line;
  const nodeLine = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line;
  if (nodeLine - startPos > 2) {
    return undefined;
  }
  const combined: string[] = [];
  for (let idx = ranges.length - 1; idx >= 0; idx--) {
    const r = ranges[idx];
    if (idx < ranges.length - 1) {
      const nextLine = sf.getLineAndCharacterOfPosition(ranges[idx + 1].pos).line;
      const curEndLine = sf.getLineAndCharacterOfPosition(r.end).line;
      if (nextLine - curEndLine > 1 || r.kind === ts.SyntaxKind.MultiLineCommentTrivia) {
        break;
      }
    }
    combined.unshift(source.slice(r.pos, r.end));
    if (r.kind === ts.SyntaxKind.MultiLineCommentTrivia) {
      break;
    }
  }
  return cleanDocSummary(combined.join('\n'));
}

function collectCallsInNode(root: ts.Node, selfName?: string): string[] {
  const calls = new Set<string>();
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      if (ts.isIdentifier(node.expression)) {
        if (node.expression.text !== selfName) {
          calls.add(node.expression.text);
        }
      } else if (ts.isPropertyAccessExpression(node.expression)) {
        if (node.expression.name.text !== selfName) {
          calls.add(node.expression.name.text);
        }
      }
    } else if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName;
      if (ts.isIdentifier(tag) && /^[A-Z]/.test(tag.text) && tag.text !== selfName) {
        calls.add(tag.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(root, visit);
  return Array.from(calls).slice(0, 30);
}

function inferTsSymbolKind(name: string, node: ts.Node): SymbolKind {
  if (ts.isClassDeclaration(node)) return 'class';
  if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return 'type';
  if (/^[A-Z]/.test(name) && (ts.isFunctionDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node))) {
    return 'component';
  }
  if (/^(handle|on)[A-Z]/.test(name)) return 'handler';
  if (ts.isFunctionDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    return 'function';
  }
  return 'const';
}

function extractStringLiteral(node: ts.Expression | undefined): string | undefined {
  if (!node) return undefined;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  return undefined;
}

function collectCommentRanges(sf: ts.SourceFile): Array<[number, number]> {
  const fullText = sf.getFullText();
  const seen = new Set<number>();
  const ranges: Array<[number, number]> = [];

  const addRanges = (list: ts.CommentRange[] | undefined) => {
    if (!list) return;
    for (const r of list) {
      if (!seen.has(r.pos)) {
        seen.add(r.pos);
        ranges.push([r.pos, r.end]);
      }
    }
  };

  const visit = (node: ts.Node) => {
    addRanges(ts.getLeadingCommentRanges(fullText, node.getFullStart()));
    addRanges(ts.getTrailingCommentRanges(fullText, node.getEnd()));
    ts.forEachChild(node, visit);
  };
  visit(sf);
  ranges.sort((a, b) => a[0] - b[0]);
  return ranges;
}

function stripTsCommentsInSpan(
  fullText: string,
  commentRanges: Array<[number, number]>,
  spanStart = 0,
  spanEnd = fullText.length,
): string {
  if (commentRanges.length === 0) {
    return fullText.slice(spanStart, spanEnd);
  }
  const chunks: string[] = [];
  let cursor = spanStart;
  for (const [cStart, cEnd] of commentRanges) {
    if (cEnd <= spanStart) continue;
    if (cStart >= spanEnd) break;
    const s = Math.max(cStart, spanStart);
    const e = Math.min(cEnd, spanEnd);
    if (s > cursor) {
      chunks.push(fullText.slice(cursor, s));
    }
    chunks.push(' ');
    cursor = e;
  }
  if (cursor < spanEnd) {
    chunks.push(fullText.slice(cursor, spanEnd));
  }
  return chunks.join('');
}

function detectHttpMethodInCall(node: ts.CallExpression): string | undefined {
  const expr = node.expression;
  if (ts.isIdentifier(expr) && expr.text === 'fetch') {
    const init = node.arguments[1];
    if (init && ts.isObjectLiteralExpression(init)) {
      for (const prop of init.properties) {
        if (
          ts.isPropertyAssignment(prop) &&
          ts.isIdentifier(prop.name) &&
          prop.name.text === 'method'
        ) {
          const m = extractStringLiteral(prop.initializer);
          if (m) return m.toUpperCase();
        }
      }
    }
    return 'GET';
  }
  if (ts.isPropertyAccessExpression(expr)) {
    const objName = ts.isIdentifier(expr.expression) ? expr.expression.text.toLowerCase() : '';
    const methodName = expr.name.text.toLowerCase();
    if (
      (objName === 'axios' || objName === 'http' || objName === 'api') &&
      ['get', 'post', 'put', 'delete', 'patch'].includes(methodName)
    ) {
      return methodName.toUpperCase();
    }
  }
  return undefined;
}

function collectHttpWrapperFunctions(sf: ts.SourceFile): Map<string, string> {
  const wrappers = new Map<string, string>();
  const inspectBody = (name: string, bodyNode: ts.Node) => {
    let foundMethod: string | undefined;
    const walk = (n: ts.Node) => {
      if (foundMethod) return;
      if (ts.isCallExpression(n)) {
        const m = detectHttpMethodInCall(n);
        if (m) {
          foundMethod = m;
          return;
        }
      }
      ts.forEachChild(n, walk);
    };
    walk(bodyNode);
    if (foundMethod) {
      wrappers.set(name, foundMethod);
    }
  };

  for (const stmt of sf.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name && stmt.body) {
      inspectBody(stmt.name.text, stmt.body);
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (
          ts.isIdentifier(decl.name) &&
          decl.initializer &&
          (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))
        ) {
          inspectBody(decl.name.text, decl.initializer.body);
        }
      }
    }
  }
  return wrappers;
}

export const typescriptAnalyzer: LanguageAnalyzer = {
  id: 'typescript',
  displayName: 'TypeScript / JavaScript',

  analyze(fileRelPath: string, source: string, rules: AnalysisRules): RawFileAnalysis {
    const sf = ts.createSourceFile(
      fileRelPath,
      source,
      ts.ScriptTarget.Latest,
      true,
      getScriptKind(fileRelPath),
    );
    const compiled = compileCapabilityRules(rules);
    const commentRanges = collectCommentRanges(sf);
    const httpWrappers = collectHttpWrapperFunctions(sf);

    const imports: CodeImportRef[] = [];
    const exportsSet = new Set<string>();
    const symbols: SymbolSummary[] = [];
    const endpointEntries: Array<{ line: number; info: EndpointInfo }> = [];
    const apiCalls: ApiCallInfo[] = [];
    const entryKinds = new Set<'cli' | 'http-endpoint' | 'ui-entry' | 'main'>();

    const getLine = (node: ts.Node) =>
      sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    const getEndLine = (node: ts.Node) =>
      sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1;

    // 1. Top-level statements for imports, exports, and declarations
    for (const stmt of sf.statements) {
      if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
        const spec = stmt.moduleSpecifier.text;
        const importedSymbols: string[] = [];
        const typeSymbols: string[] = [];
        const clause = stmt.importClause;
        if (clause?.name) {
          importedSymbols.push(clause.name.text);
        }
        if (clause?.namedBindings) {
          if (ts.isNamedImports(clause.namedBindings)) {
            for (const el of clause.namedBindings.elements) {
              (el.isTypeOnly ? typeSymbols : importedSymbols).push(el.name.text);
            }
          } else if (ts.isNamespaceImport(clause.namedBindings)) {
            importedSymbols.push(`* as ${clause.namedBindings.name.text}`);
          }
        }
        if (clause?.isTypeOnly) {
          imports.push({ specifier: spec, symbols: [...importedSymbols, ...typeSymbols], kind: 'type' });
        } else {
          if (importedSymbols.length || !typeSymbols.length) imports.push({ specifier: spec, symbols: importedSymbols, kind: 'static' });
          if (typeSymbols.length) imports.push({ specifier: spec, symbols: typeSymbols, kind: 'type' });
        }
      } else if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
        const spec = stmt.moduleSpecifier.text;
        const reExports: string[] = [];
        const typeReExports: string[] = [];
        if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
          for (const el of stmt.exportClause.elements) {
            (el.isTypeOnly ? typeReExports : reExports).push(el.name.text);
            exportsSet.add(el.name.text);
          }
        }
        if (stmt.isTypeOnly) {
          imports.push({ specifier: spec, symbols: [...reExports, ...typeReExports], kind: 'type' });
        } else {
          if (reExports.length || !typeReExports.length) imports.push({ specifier: spec, symbols: reExports, kind: 'static' });
          if (typeReExports.length) imports.push({ specifier: spec, symbols: typeReExports, kind: 'type' });
        }
      } else if (ts.isFunctionDeclaration(stmt) && stmt.name) {
        const name = stmt.name.text;
        const exported = hasExportModifier(stmt);
        if (exported) exportsSet.add(name);
        const snippet = stripTsCommentsInSpan(source, commentRanges, stmt.getStart(sf), stmt.getEnd());
        const kind = inferTsSymbolKind(name, stmt);
        const calls = collectCallsInNode(stmt, name);
        const capabilities = matchCapabilities(snippet, [], compiled);
        symbols.push({
          name,
          kind,
          exported,
          calls,
          capabilities,
          line: getLine(stmt),
          endLine: getEndLine(stmt),
          signature: formatTsSignature(stmt, sf),
          isAsync: isAsyncFunctionNode(stmt),
          doc: extractTsDoc(stmt, source, sf),
          role: inferSymbolRole({ name, kind, capabilities, calls }),
        });
        if (name === 'main') {
          entryKinds.add('main');
        }
      } else if (ts.isClassDeclaration(stmt) && stmt.name) {
        const className = stmt.name.text;
        const exported = hasExportModifier(stmt);
        if (exported) exportsSet.add(className);
        const snippet = stripTsCommentsInSpan(source, commentRanges, stmt.getStart(sf), stmt.getEnd());
        const classCalls = collectCallsInNode(stmt, className);
        const classCaps = matchCapabilities(snippet, [], compiled);
        symbols.push({
          name: className,
          kind: 'class',
          exported,
          calls: classCalls,
          capabilities: classCaps,
          line: getLine(stmt),
          endLine: getEndLine(stmt),
          doc: extractTsDoc(stmt, source, sf),
          role: 'model',
        });

        for (const member of stmt.members) {
          if (
            ts.isMethodDeclaration(member) ||
            ts.isGetAccessorDeclaration(member) ||
            ts.isSetAccessorDeclaration(member) ||
            ts.isConstructorDeclaration(member)
          ) {
            const memberName = ts.isConstructorDeclaration(member)
              ? 'constructor'
              : ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)
                ? member.name.text
                : member.name.getText(sf);
            const mSnippet = stripTsCommentsInSpan(source, commentRanges, member.getStart(sf), member.getEnd());
            const mCalls = collectCallsInNode(member, memberName);
            const mCaps = matchCapabilities(mSnippet, [], compiled);
            symbols.push({
              name: memberName,
              kind: 'method',
              parentName: className,
              exported: exported && !hasPrivateModifier(member),
              calls: mCalls,
              capabilities: mCaps,
              line: getLine(member),
              endLine: getEndLine(member),
              signature: formatTsSignature(member, sf),
              isAsync: isAsyncFunctionNode(member),
              doc: extractTsDoc(member, source, sf),
              role: inferSymbolRole({ name: memberName, kind: 'method', capabilities: mCaps, calls: mCalls }),
            });
          }
        }
      } else if (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt)) {
        const exported = hasExportModifier(stmt);
        if (exported) exportsSet.add(stmt.name.text);
        symbols.push({
          name: stmt.name.text,
          kind: 'type',
          exported,
          calls: [],
          capabilities: [],
          line: getLine(stmt),
          endLine: getEndLine(stmt),
          doc: extractTsDoc(stmt, source, sf),
          role: 'model',
        });
      } else if (ts.isVariableStatement(stmt)) {
        const exported = hasExportModifier(stmt);
        const stmtDoc = extractTsDoc(stmt, source, sf);
        for (const decl of stmt.declarationList.declarations) {
          if (!ts.isIdentifier(decl.name)) continue;
          const name = decl.name.text;
          if (exported) exportsSet.add(name);
          const init = unwrapExpr(decl.initializer);
          const isFn = Boolean(init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init)));
          const snippet = stripTsCommentsInSpan(source, commentRanges, decl.getStart(sf), decl.getEnd());
          const kind = isFn && init ? inferTsSymbolKind(name, init) : 'const';
          const calls = init ? collectCallsInNode(init, name) : [];
          const capabilities = matchCapabilities(snippet, [], compiled);
          const declDoc = extractTsDoc(decl, source, sf) ?? stmtDoc;
          symbols.push({
            name,
            kind,
            exported,
            calls,
            capabilities,
            line: getLine(decl),
            endLine: getEndLine(decl),
            signature:
              isFn && init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))
                ? formatTsSignature(init, sf)
                : undefined,
            isAsync: isFn && init ? isAsyncFunctionNode(init) : undefined,
            doc: declDoc,
            role: inferSymbolRole({ name, kind, capabilities, calls }),
          });

          if (init && ts.isObjectLiteralExpression(init)) {
            for (const prop of init.properties) {
              if (ts.isMethodDeclaration(prop) && prop.name) {
                const mName =
                  ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)
                    ? prop.name.text
                    : prop.name.getText(sf);
                const mSnippet = stripTsCommentsInSpan(source, commentRanges, prop.getStart(sf), prop.getEnd());
                const mCalls = collectCallsInNode(prop, mName);
                const mCaps = matchCapabilities(mSnippet, [], compiled);
                symbols.push({
                  name: mName,
                  kind: 'method',
                  parentName: name,
                  exported,
                  calls: mCalls,
                  capabilities: mCaps,
                  line: getLine(prop),
                  endLine: getEndLine(prop),
                  signature: formatTsSignature(prop, sf),
                  isAsync: isAsyncFunctionNode(prop),
                  doc: extractTsDoc(prop, source, sf),
                  role: inferSymbolRole({ name: mName, kind: 'method', capabilities: mCaps, calls: mCalls }),
                });
              } else if (ts.isPropertyAssignment(prop) && prop.name) {
                const propFn = unwrapExpr(prop.initializer);
                if (propFn && (ts.isArrowFunction(propFn) || ts.isFunctionExpression(propFn))) {
                  const mName =
                    ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)
                      ? prop.name.text
                      : prop.name.getText(sf);
                  const mSnippet = stripTsCommentsInSpan(source, commentRanges, prop.getStart(sf), prop.getEnd());
                  const mCalls = collectCallsInNode(propFn, mName);
                  const mCaps = matchCapabilities(mSnippet, [], compiled);
                  symbols.push({
                    name: mName,
                    kind: 'method',
                    parentName: name,
                    exported,
                    calls: mCalls,
                    capabilities: mCaps,
                    line: getLine(prop),
                    endLine: getEndLine(prop),
                    signature: formatTsSignature(propFn, sf),
                    isAsync: isAsyncFunctionNode(propFn),
                    doc: extractTsDoc(prop, source, sf),
                    role: inferSymbolRole({ name: mName, kind: 'method', capabilities: mCaps, calls: mCalls }),
                  });
                }
              }
            }
          }
        }
      }
    }

    // 2. Walk entire AST for dynamic imports/require, HTTP routes, fetch/axios calls, and entry markers
    const visitAll = (node: ts.Node) => {
      if (ts.isCallExpression(node)) {
        const expr = node.expression;

        // require('...') or import('...')
        if (
          (ts.isIdentifier(expr) && expr.text === 'require') ||
          expr.kind === ts.SyntaxKind.ImportKeyword
        ) {
          const arg = extractStringLiteral(node.arguments[0]);
          if (arg) {
            imports.push({ specifier: arg, symbols: [], kind: 'dynamic' });
          }
        }

        // createRoot(...) -> UI entry
        if (
          (ts.isIdentifier(expr) && expr.text === 'createRoot') ||
          (ts.isPropertyAccessExpression(expr) && expr.name.text === 'createRoot')
        ) {
          entryKinds.add('ui-entry');
        }

        // fetch('/api/...')
        if (ts.isIdentifier(expr) && expr.text === 'fetch') {
          const urlArg = extractStringLiteral(node.arguments[0]);
          if (urlArg && urlArg.startsWith('/api/')) {
            let method = 'GET';
            const init = node.arguments[1];
            if (init && ts.isObjectLiteralExpression(init)) {
              for (const prop of init.properties) {
                if (
                  ts.isPropertyAssignment(prop) &&
                  ts.isIdentifier(prop.name) &&
                  prop.name.text === 'method'
                ) {
                  const m = extractStringLiteral(prop.initializer);
                  if (m) method = m.toUpperCase();
                }
              }
            }
            apiCalls.push({ routePath: normalizeRoutePath(urlArg), method });
          }
        }

        // Local HTTP wrapper call: e.g. postJson('/api/annotations', ...)
        if (ts.isIdentifier(expr) && httpWrappers.has(expr.text)) {
          const urlArg = extractStringLiteral(node.arguments[0]);
          if (urlArg && urlArg.startsWith('/api/')) {
            apiCalls.push({
              routePath: normalizeRoutePath(urlArg),
              method: httpWrappers.get(expr.text),
            });
          }
        }

        // Express / Fastify / Hono style: app.get('/api/...', ...) / axios.post('/api/...', ...)
        if (ts.isPropertyAccessExpression(expr)) {
          const methodName = expr.name.text.toLowerCase();
          const objName = ts.isIdentifier(expr.expression) ? expr.expression.text.toLowerCase() : '';
          if (['get', 'post', 'put', 'delete', 'patch'].includes(methodName)) {
            const routeArg = extractStringLiteral(node.arguments[0]);
            if (routeArg && routeArg.startsWith('/')) {
              if (objName === 'axios' || objName === 'http' || objName === 'api') {
                apiCalls.push({
                  routePath: normalizeRoutePath(routeArg),
                  method: methodName.toUpperCase(),
                });
              } else if (node.arguments.length >= 2) {
                endpointEntries.push({
                  line: getLine(node),
                  info: {
                    method: methodName.toUpperCase(),
                    routePath: normalizeRoutePath(routeArg),
                  },
                });
                entryKinds.add('http-endpoint');
              }
            }
          }
        }
      }

      // Node http.createServer route check: urlPath === '/api/...'
      if (ts.isBinaryExpression(node) && (
        node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
        node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsToken
      )) {
        const leftId = ts.isIdentifier(node.left) ? node.left.text.toLowerCase() : '';
        const rightStr = extractStringLiteral(node.right);
        if (rightStr && rightStr.startsWith('/api/') && /url|path|route/.test(leftId)) {
          let method = 'ANY';
          // Check sibling condition `method === 'POST'` inside parent BinaryExpression
          if (node.parent && ts.isBinaryExpression(node.parent)) {
            const siblingText = node.parent.getText(sf);
            const mMatch = /method\s*={2,3}\s*['"](GET|POST|PUT|DELETE|PATCH)['"]/i.exec(siblingText);
            if (mMatch) method = mMatch[1].toUpperCase();
          }
          endpointEntries.push({
            line: getLine(node),
            info: { method, routePath: normalizeRoutePath(rightStr) },
          });
          entryKinds.add('http-endpoint');
        }
      }

      // CLI entry heuristic
      if (
        ts.isPropertyAccessExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'process' &&
        node.name.text === 'argv'
      ) {
        entryKinds.add('cli');
      }

      ts.forEachChild(node, visitAll);
    };
    ts.forEachChild(sf, visitAll);

    // Attach endpoint.symbol & refine symbol roles for route-handling functions
    for (const epEntry of endpointEntries) {
      let bestSym: SymbolSummary | undefined;
      for (const sym of symbols) {
        if (sym.kind === 'type' || sym.kind === 'class') continue;
        if (epEntry.line >= sym.line && epEntry.line <= (sym.endLine ?? sym.line)) {
          if (!bestSym || (sym.endLine ?? sym.line) - sym.line <= (bestSym.endLine ?? bestSym.line) - bestSym.line) {
            bestSym = sym;
          }
        }
      }
      if (bestSym) {
        epEntry.info.symbol = bestSym.parentName
          ? `${bestSym.parentName}.${bestSym.name}`
          : bestSym.name;
        if (bestSym.kind !== 'component' && bestSym.kind !== 'handler') {
          bestSym.role = 'server-route';
        }
      }
    }

    // Deduplicate endpoints and apiCalls
    const uniqEndpoints = Array.from(
      new Map(endpointEntries.map((e) => [`${e.info.method}:${e.info.routePath}`, e.info])).values(),
    );
    const uniqApiCalls = Array.from(
      new Map(apiCalls.map((c) => [`${c.method ?? 'ANY'}:${c.routePath}`, c])).values(),
    );

    const specifiers = imports.map((i) => i.specifier);
    const strippedSource = stripTsCommentsInSpan(source, commentRanges);
    const fileCaps = matchCapabilities(strippedSource, specifiers, compiled);
    const ext = path.posix.extname(fileRelPath).toLowerCase();
    const language = ['.js', '.jsx', '.mjs', '.cjs'].includes(ext) ? 'JavaScript' : 'TypeScript';

    return {
      language,
      imports,
      exports: Array.from(exportsSet),
      symbols,
      capabilities: fileCaps,
      endpoints: uniqEndpoints,
      apiCalls: uniqApiCalls,
      entryKinds: Array.from(entryKinds),
    };
  },

  resolveImport(
    fromFileRelPath: string,
    importRef: CodeImportRef,
    ctx: ResolveContext,
  ): string | undefined {
    const spec = importRef.specifier;
    if (!spec.startsWith('./') && !spec.startsWith('../') && !spec.startsWith('/')) {
      return undefined;
    }

    const fromDir = path.posix.dirname(fromFileRelPath);
    const rawTarget = spec.startsWith('/')
      ? spec.replace(/^\/+/, '')
      : path.posix.normalize(path.posix.join(fromDir === '.' ? '' : fromDir, spec));

    if (rawTarget.startsWith('..')) {
      return undefined;
    }

    if (ctx.allFileRelPaths.has(rawTarget)) {
      return rawTarget;
    }

    // ESM TypeScript imports often use `.js` / `.mjs` / `.cjs` pointing to `.ts` / `.tsx`
    const ext = path.posix.extname(rawTarget).toLowerCase();
    if (ext === '.js' || ext === '.jsx' || ext === '.mjs' || ext === '.cjs') {
      const stem = rawTarget.slice(0, -ext.length);
      const mapExts =
        ext === '.mjs'
          ? ['.mts', '.ts', '.mjs']
          : ext === '.cjs'
            ? ['.cts', '.ts', '.cjs']
            : ['.ts', '.tsx', '.js', '.jsx'];
      for (const candExt of mapExts) {
        const candidate = `${stem}${candExt}`;
        if (ctx.allFileRelPaths.has(candidate)) {
          return candidate;
        }
      }
    }

    // Extensionless import -> try candidate extensions and /index.*
    for (const candExt of TS_CANDIDATE_EXTS) {
      const direct = `${rawTarget}${candExt}`;
      if (ctx.allFileRelPaths.has(direct)) {
        return direct;
      }
    }
    for (const candExt of TS_CANDIDATE_EXTS) {
      const idx = `${rawTarget}/index${candExt}`;
      if (ctx.allFileRelPaths.has(idx)) {
        return idx;
      }
    }

    return undefined;
  },
};
