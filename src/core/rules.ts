import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  AnalysisRules,
  CapabilityRule,
  CapabilityTag,
  FolderRole,
  HealthThresholds,
  LanguageRuleConfig,
  RoleRule,
  RuleSource,
} from '../shared/types.js';
import {
  assertNotSymlink,
  getStoreDir,
  isRegularNonSymlinkFile,
} from './store.js';

const VALID_ROLES = new Set<FolderRole>([
  'app',
  'source',
  'docs',
  'assets',
  'tests',
  'config',
  'scripts',
  'game',
  'archive',
  'experimental',
  'mixed',
  'general',
]);

const VALID_CAP_TAGS = new Set<Exclude<CapabilityTag, 'pure'>>([
  'fs-read',
  'fs-write',
  'http-server',
  'http-client',
  'process',
  'db-storage',
  'ui-state',
]);

const MAX_REGEX_LENGTH = 256;
const MAX_REGEX_LIST_ITEMS = 50;

const rulesLocks = new Map<string, Promise<unknown>>();

function withRulesLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = rulesLocks.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  rulesLocks.set(
    key,
    next.catch(() => {}),
  );
  return next;
}

export const DEFAULT_ANALYSIS_RULES: AnalysisRules = {
  version: 1,
  languages: [
    {
      id: 'typescript',
      enabled: true,
      extensions: ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'],
    },
    {
      id: 'python',
      enabled: true,
      extensions: ['.py', '.pyw'],
    },
    {
      id: 'csharp',
      enabled: true,
      extensions: ['.cs'],
    },
    {
      id: 'rust',
      enabled: true,
      extensions: ['.rs'],
    },
    {
      id: 'go',
      enabled: true,
      extensions: ['.go'],
    },
    {
      id: 'generic',
      enabled: true,
      extensions: [
        '.java',
        '.kt',
        '.kts',
        '.rb',
        '.php',
        '.c',
        '.cpp',
        '.cc',
        '.h',
        '.hpp',
        '.gd',
        '.lua',
        '.swift',
      ],
    },
  ],
  capabilities: [
    {
      tag: 'fs-read',
      label: 'FS Read',
      description: 'Reads files or directories from local filesystem',
      importPatterns: [
        '^node:fs',
        '^fs(/promises)?$',
        '^pathlib$',
        '^System\\.IO',
        '^std::fs',
        '^os$',
        '^io/ioutil$',
      ],
      callPatterns: [
        '\\b(readFile|readFileSync|readdir|readdirSync|createReadStream|lstat|lstatSync|accessSync)\\s*\\(',
        '\\b(fs|fsPromises)\\.(open|stat|access|readFile|readdir)\\s*\\(',
        '\\b(ReadAllText|ReadAllBytes|ReadAllLines|GetFiles|Directory\\.Enumerate|File\\.OpenRead)\\b',
        '\\b(fs::read|fs::read_to_string|read_dir|os\\.ReadFile|os\\.Open|os\\.ReadDir)\\b',
        '\\bPath\\([^)]*\\)\\.read_text\\s*\\(',
      ],
    },
    {
      tag: 'fs-write',
      label: 'FS Write',
      description: 'Writes, renames, or deletes files or directories',
      importPatterns: ['^node:fs', '^fs(/promises)?$', '^System\\.IO', '^std::fs'],
      callPatterns: [
        '\\b(writeFile|writeFileSync|appendFile|mkdir|mkdirSync|rename|rm|unlink|rmdir|createWriteStream)\\s*\\(',
        '\\b(WriteAllText|WriteAllBytes|WriteAllLines|CreateDirectory|File\\.Delete|File\\.Move)\\b',
        '\\b(fs::write|fs::create_dir|os\\.WriteFile|os\\.MkdirAll|os\\.Remove)\\b',
        '\\b(\\.write_text\\(|\\.write_bytes\\()',
      ],
    },
    {
      tag: 'http-server',
      label: 'HTTP Server',
      description: 'Exposes HTTP endpoints or handles web requests',
      importPatterns: [
        '^node:http',
        '^http$',
        '^express$',
        '^fastify$',
        '^hono',
        '^koa',
        '^fastapi$',
        '^flask$',
        '^django',
        '^Microsoft\\.AspNetCore',
        '^axum',
        '^actix_web',
        '^net/http$',
        '^github\\.com/gin-gonic/gin$',
        '^github\\.com/labstack/echo',
      ],
      callPatterns: [
        '\\b(createServer|app\\.(get|post|put|delete|patch)|router\\.(get|post|put|delete|patch)|http\\.HandleFunc|ListenAndServe)\\b',
        '\\[(HttpGet|HttpPost|HttpPut|HttpDelete|ApiController|Route)\\b',
        '\\b(MapGet|MapPost|MapPut|MapDelete|UseEndpoints)\\b',
        '@(app|router)\\.(get|post|put|delete|route)\\b',
      ],
    },
    {
      tag: 'http-client',
      label: 'HTTP Client',
      description: 'Performs outbound HTTP/API requests',
      importPatterns: [
        '^axios$',
        '^node-fetch$',
        '^undici$',
        '^requests$',
        '^httpx$',
        '^reqwest$',
        '^System\\.Net\\.Http',
      ],
      callPatterns: [
        '\\b(fetch|axios\\.(get|post|put|delete|request)|requests\\.(get|post|put|delete)|httpx\\.(get|post|Client|AsyncClient))\\s*\\(',
        '\\b(HttpClient|GetAsync|PostAsync|SendAsync|http\\.Get|http\\.Post|reqwest::get)\\b',
      ],
    },
    {
      tag: 'process',
      label: 'Process',
      description: 'Spawns external processes or runs shell commands',
      importPatterns: [
        '^node:child_process$',
        '^child_process$',
        '^subprocess$',
        '^System\\.Diagnostics',
        '^std::process',
        '^os/exec$',
      ],
      callPatterns: [
        '\\b(spawn|spawnSync|execSync|execFile|execFileSync|execFileAsync|child_process\\.exec)\\s*\\(',
        '\\b(subprocess\\.(run|Popen|call|check_output)|os\\.system|Process\\.Start|Command::new|exec\\.Command)\\b',
      ],
    },
    {
      tag: 'db-storage',
      label: 'DB / Storage',
      description: 'Reads or writes persistent databases or structured caches',
      importPatterns: [
        'sqlite',
        'postgres',
        'mysql',
        'prisma',
        'drizzle',
        'mongoose',
        'redis',
        'sqlalchemy',
        'sqlx',
        'EntityFramework',
        'database/sql',
      ],
      callPatterns: [
        '\\b(localStorage|sessionStorage|indexedDB|sqlite3\\.connect|createConnection|createPool|sql\\.Open)\\b',
      ],
    },
    {
      tag: 'ui-state',
      label: 'UI / State',
      description: 'Renders UI components or manages interactive view state',
      importPatterns: [
        '^react$',
        '^react-dom',
        '^vue$',
        '^svelte',
        '^solid-js',
        '^tkinter$',
        '^PySide',
        '^PyQt',
        '^System\\.Windows',
      ],
      callPatterns: [
        '\\b(createRoot|useState|useEffect|useMemo|useReducer|useContext|defineComponent|createApp)\\s*\\(',
      ],
    },
  ],
  roles: [
    { role: 'archive', folderNamePatterns: ['^(archive|archives|old|legacy|backup|deprecated|旧版|アーカイブ)$'] },
    { role: 'experimental', folderNamePatterns: ['^(exp|experiment|experiments|sandbox|playground|tmp|scratch|prototype|prototypes|実験|検証|試作)$'] },
    { role: 'tests', folderNamePatterns: ['^(test|tests|__tests__|spec|specs|e2e|テスト)$'] },
    { role: 'docs', folderNamePatterns: ['^(doc|docs|documentation|notes|wiki|design|資料|設計|ドキュメント)$'] },
    { role: 'assets', folderNamePatterns: ['^(asset|assets|media|images|img|icons|fonts|audio|video|models|textures|sprites|素材|画像)$'] },
    { role: 'scripts', folderNamePatterns: ['^(script|scripts|tools|bin|cli)$'] },
    { role: 'config', folderNamePatterns: ['^(config|configs|settings|\\.github|\\.vscode)$'] },
    { role: 'source', folderNamePatterns: ['^(src|source|lib|core|components|modules|services|features)$'] },
    { role: 'app', folderNamePatterns: ['^(app|apps|web|server|client|api|pkg|packages)$'], markers: ['Node', '.NET', 'Rust', 'Python', 'Go'] },
    { role: 'game', folderNamePatterns: [], markers: ['Unity', 'Godot'] },
  ],
  health: {
    mixedCategoryMinFiles: 3,
    crowdedWarningFiles: 30,
    crowdedHighFiles: 60,
    deepNestingInfo: 6,
    deepNestingHigh: 8,
    staleInfoDays: 180,
    staleWarningDays: 365,
    undocumentedMinFiles: 25,
    undocumentedMinBytes: 10 * 1024 * 1024,
    highCouplingFanIn: 8,
    highCouplingFanOut: 8,
  },
  entryFilePatterns: [
    '(^|/)index\\.(ts|tsx|js|jsx|mts|mjs)$',
    '(^|/)main\\.(ts|tsx|js|py|rs|go|cs)$',
    '(^|/)App\\.(tsx|jsx)$',
    '(^|/)app\\.(ts|tsx|js|jsx|py)$',
    '(^|/)server\\.(ts|js|py|go)$',
    '(^|/)cli\\.(ts|js|py)$',
    '(^|/)Program\\.cs$',
    '(^|/)Startup\\.cs$',
    '(^|/)lib\\.rs$',
    '(^|/)__main__\\.py$',
  ],
  ignoreOrphanPatterns: [
    '(^|/)__tests__/',
    '(^|/)tests?/',
    '\\.(test|spec)\\.[^.]+$',
    '\\.d\\.ts$',
    '\\.config\\.[^.]+$',
    '^vite\\.config\\.',
    '^vitest\\.config\\.',
    '/__init__\\.py$',
  ],
  maxFlowDepth: 6,
};

export function cloneDefaultRules(): AnalysisRules {
  return JSON.parse(JSON.stringify(DEFAULT_ANALYSIS_RULES)) as AnalysisRules;
}

/**
 * Heuristic check to reject catastrophic backtracking patterns (ReDoS).
 */
export function isLikelyUnsafeRegex(pattern: string): boolean {
  if (pattern.length > MAX_REGEX_LENGTH) return true;
  // Reject backreferences like \1 or \k<name>
  if (/\\[1-9]|\\k</.test(pattern)) return true;

  let depth = 0;
  const groupHasInnerQuantifier: boolean[] = [];
  const groupHasAlternation: boolean[] = [];
  let escaped = false;
  let inCharClass = false;

  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '[' && !inCharClass) {
      inCharClass = true;
      continue;
    }
    if (ch === ']' && inCharClass) {
      inCharClass = false;
      continue;
    }
    if (inCharClass) continue;

    if (ch === '(') {
      depth += 1;
      groupHasInnerQuantifier[depth] = false;
      groupHasAlternation[depth] = false;
      continue;
    }
    if (ch === '|' && depth > 0) {
      groupHasAlternation[depth] = true;
      continue;
    }
    if (ch === ')') {
      const hasInner = groupHasInnerQuantifier[depth] ?? false;
      const hasAlt = groupHasAlternation[depth] ?? false;
      depth = Math.max(0, depth - 1);
      const next = pattern[i + 1];
      const hasOuterQuantifier = next === '+' || next === '*' || next === '{';
      if ((hasInner || hasAlt) && hasOuterQuantifier) {
        return true;
      }
      if (depth > 0 && (hasInner || hasOuterQuantifier)) {
        groupHasInnerQuantifier[depth] = true;
      }
      continue;
    }
    if ((ch === '+' || ch === '*' || ch === '{') && depth > 0) {
      groupHasInnerQuantifier[depth] = true;
    }
  }

  // Repeated adjacent greedy wildcards like .*.* or .+.+
  if (/\.[*+][^)]*\.[*+]/.test(pattern)) {
    return true;
  }
  return false;
}

function validateRegexList(list: unknown, label: string, errors: string[]): string[] {
  if (!Array.isArray(list)) {
    errors.push(`${label} must be an array of regex strings`);
    return [];
  }
  if (list.length > MAX_REGEX_LIST_ITEMS) {
    errors.push(`${label} exceeds maximum of ${MAX_REGEX_LIST_ITEMS} patterns`);
    return [];
  }
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== 'string' || !item.trim()) {
      errors.push(`${label} contains an empty or non-string pattern`);
      continue;
    }
    if (isLikelyUnsafeRegex(item)) {
      errors.push(`Potentially unsafe or overly long regex in ${label} ("${item.slice(0, 40)}")`);
      continue;
    }
    try {
      new RegExp(item, 'i');
      out.push(item);
    } catch (err) {
      errors.push(
        `Invalid regex in ${label} ("${item}"): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return out;
}

function normalizePositiveInt(
  val: unknown,
  fallback: number,
  label: string,
  errors: string[],
  min = 1,
  max = 1_000_000_000,
): number {
  if (val === undefined) return fallback;
  if (typeof val !== 'number' || !Number.isFinite(val) || val < min || val > max) {
    errors.push(`${label} must be a number between ${min} and ${max}`);
    return fallback;
  }
  return Math.floor(val);
}

export function validateAndNormalizeRules(
  input: unknown,
): { ok: true; rules: AnalysisRules } | { ok: false; errors: string[] } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, errors: ['Rules payload must be a JSON object'] };
  }

  const defaults = cloneDefaultRules();
  const obj = input as Record<string, unknown>;
  const errors: string[] = [];

  let languages: LanguageRuleConfig[] = defaults.languages;
  if (obj.languages !== undefined) {
    if (!Array.isArray(obj.languages) || obj.languages.length > 20) {
      errors.push('languages must be an array of at most 20 items');
    } else {
      const nextLangs: LanguageRuleConfig[] = [];
      for (const item of obj.languages) {
        if (!item || typeof item !== 'object') {
          errors.push('languages entry must be an object');
          continue;
        }
        const rec = item as Record<string, unknown>;
        const id = typeof rec.id === 'string' ? rec.id.trim() : '';
        if (!id) {
          errors.push('languages entry is missing id');
          continue;
        }
        const enabled = typeof rec.enabled === 'boolean' ? rec.enabled : true;
        const extensions = Array.isArray(rec.extensions)
          ? rec.extensions
              .filter((e): e is string => typeof e === 'string')
              .slice(0, 40)
              .map((e) => (e.startsWith('.') ? e.toLowerCase() : `.${e.toLowerCase()}`))
          : [];
        nextLangs.push({ id, enabled, extensions });
      }
      languages = nextLangs;
    }
  }

  let capabilities: CapabilityRule[] = defaults.capabilities;
  if (obj.capabilities !== undefined) {
    if (!Array.isArray(obj.capabilities) || obj.capabilities.length > 20) {
      errors.push('capabilities must be an array of at most 20 items');
    } else {
      const nextCaps: CapabilityRule[] = [];
      for (const item of obj.capabilities) {
        if (!item || typeof item !== 'object') {
          errors.push('capabilities entry must be an object');
          continue;
        }
        const rec = item as Record<string, unknown>;
        const tag = rec.tag as Exclude<CapabilityTag, 'pure'>;
        if (!VALID_CAP_TAGS.has(tag)) {
          errors.push(`Unknown capability tag: ${String(rec.tag)}`);
          continue;
        }
        const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim().slice(0, 60) : tag;
        const description = typeof rec.description === 'string' ? rec.description.trim().slice(0, 200) : '';
        const importPatterns = validateRegexList(
          rec.importPatterns ?? [],
          `capabilities.${tag}.importPatterns`,
          errors,
        );
        const callPatterns = validateRegexList(
          rec.callPatterns ?? [],
          `capabilities.${tag}.callPatterns`,
          errors,
        );
        nextCaps.push({ tag, label, description, importPatterns, callPatterns });
      }
      capabilities = nextCaps;
    }
  }

  let roles: RoleRule[] = defaults.roles;
  if (obj.roles !== undefined) {
    if (!Array.isArray(obj.roles) || obj.roles.length > 30) {
      errors.push('roles must be an array of at most 30 items');
    } else {
      const nextRoles: RoleRule[] = [];
      for (const item of obj.roles) {
        if (!item || typeof item !== 'object') {
          errors.push('roles entry must be an object');
          continue;
        }
        const rec = item as Record<string, unknown>;
        const role = rec.role as FolderRole;
        if (!VALID_ROLES.has(role)) {
          errors.push(`Unknown role: ${String(rec.role)}`);
          continue;
        }
        const folderNamePatterns = validateRegexList(
          rec.folderNamePatterns ?? [],
          `roles.${role}.folderNamePatterns`,
          errors,
        );
        const markers = Array.isArray(rec.markers)
          ? rec.markers.filter((m): m is string => typeof m === 'string' && Boolean(m.trim())).slice(0, 20)
          : undefined;
        nextRoles.push({ role, folderNamePatterns, ...(markers?.length ? { markers } : {}) });
      }
      roles = nextRoles;
    }
  }

  const hIn =
    obj.health && typeof obj.health === 'object'
      ? (obj.health as Record<string, unknown>)
      : {};
  const dh = defaults.health;
  const health: HealthThresholds = {
    mixedCategoryMinFiles: normalizePositiveInt(hIn.mixedCategoryMinFiles, dh.mixedCategoryMinFiles, 'health.mixedCategoryMinFiles', errors, 2, 100),
    crowdedWarningFiles: normalizePositiveInt(hIn.crowdedWarningFiles, dh.crowdedWarningFiles, 'health.crowdedWarningFiles', errors, 5, 10000),
    crowdedHighFiles: normalizePositiveInt(hIn.crowdedHighFiles, dh.crowdedHighFiles, 'health.crowdedHighFiles', errors, 5, 10000),
    deepNestingInfo: normalizePositiveInt(hIn.deepNestingInfo, dh.deepNestingInfo, 'health.deepNestingInfo', errors, 2, 64),
    deepNestingHigh: normalizePositiveInt(hIn.deepNestingHigh, dh.deepNestingHigh, 'health.deepNestingHigh', errors, 2, 64),
    staleInfoDays: normalizePositiveInt(hIn.staleInfoDays, dh.staleInfoDays, 'health.staleInfoDays', errors, 7, 10000),
    staleWarningDays: normalizePositiveInt(hIn.staleWarningDays, dh.staleWarningDays, 'health.staleWarningDays', errors, 7, 10000),
    undocumentedMinFiles: normalizePositiveInt(hIn.undocumentedMinFiles, dh.undocumentedMinFiles, 'health.undocumentedMinFiles', errors, 1, 10000),
    undocumentedMinBytes: normalizePositiveInt(hIn.undocumentedMinBytes, dh.undocumentedMinBytes, 'health.undocumentedMinBytes', errors, 1024, 10_000_000_000),
    highCouplingFanIn: normalizePositiveInt(hIn.highCouplingFanIn, dh.highCouplingFanIn, 'health.highCouplingFanIn', errors, 2, 500),
    highCouplingFanOut: normalizePositiveInt(hIn.highCouplingFanOut, dh.highCouplingFanOut, 'health.highCouplingFanOut', errors, 2, 500),
  };

  if (health.crowdedWarningFiles > health.crowdedHighFiles) {
    errors.push('health.crowdedWarningFiles must be <= health.crowdedHighFiles');
  }
  if (health.deepNestingInfo > health.deepNestingHigh) {
    errors.push('health.deepNestingInfo must be <= health.deepNestingHigh');
  }
  if (health.staleInfoDays > health.staleWarningDays) {
    errors.push('health.staleInfoDays must be <= health.staleWarningDays');
  }

  const entryFilePatterns =
    obj.entryFilePatterns !== undefined
      ? validateRegexList(obj.entryFilePatterns, 'entryFilePatterns', errors)
      : defaults.entryFilePatterns;

  const ignoreOrphanPatterns =
    obj.ignoreOrphanPatterns !== undefined
      ? validateRegexList(obj.ignoreOrphanPatterns, 'ignoreOrphanPatterns', errors)
      : defaults.ignoreOrphanPatterns;

  const maxFlowDepth = normalizePositiveInt(
    obj.maxFlowDepth,
    defaults.maxFlowDepth,
    'maxFlowDepth',
    errors,
    1,
    16,
  );

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    rules: {
      version: 1,
      languages,
      capabilities,
      roles,
      health,
      entryFilePatterns,
      ignoreOrphanPatterns,
      maxFlowDepth,
    },
  };
}

async function readRulesFile(filePath: string): Promise<AnalysisRules | null> {
  if (!(await isRegularNonSymlinkFile(filePath))) {
    return null;
  }
  const raw = await readFile(filePath, 'utf8');
  const parsed = JSON.parse(raw) as unknown;
  const validated = validateAndNormalizeRules(parsed);
  if (!validated.ok) {
    throw new Error(`Invalid rules in ${path.basename(filePath)}: ${validated.errors.join('; ')}`);
  }
  return validated.rules;
}

export interface LoadRulesOptions {
  cliRulesPath?: string;
  trustRepoRules?: boolean;
}

export async function loadRules(
  workspaceId: string,
  rootAbsPaths: Record<string, string>,
  options: LoadRulesOptions = {},
): Promise<{ rules: AnalysisRules; source: RuleSource }> {
  if (options.cliRulesPath) {
    const abs = path.resolve(options.cliRulesPath);
    await assertNotSymlink(abs);
    const raw = await readFile(abs, 'utf8');
    const validated = validateAndNormalizeRules(JSON.parse(raw));
    if (!validated.ok) {
      throw new Error(`Invalid rules file: ${validated.errors.join('; ')}`);
    }
    return { rules: validated.rules, source: 'cli-file' };
  }

  const localStorePath = path.join(getStoreDir(), 'rules', `${workspaceId}.json`);
  const fromLocal = await readRulesFile(localStorePath);
  if (fromLocal) {
    return { rules: fromLocal, source: 'local-store' };
  }

  if (options.trustRepoRules) {
    for (const rootAbsPath of Object.values(rootAbsPaths)) {
      const repoFile = path.join(rootAbsPath, '.mitori.rules.json');
      const fromRepo = await readRulesFile(repoFile);
      if (fromRepo) {
        return { rules: fromRepo, source: 'repo-file' };
      }
    }
  }

  return { rules: cloneDefaultRules(), source: 'default' };
}

export async function saveLocalRules(
  workspaceId: string,
  rules: AnalysisRules,
): Promise<AnalysisRules> {
  const validated = validateAndNormalizeRules(rules);
  if (!validated.ok) {
    throw new Error(validated.errors.join('; '));
  }
  return withRulesLock(`rules:${workspaceId}`, async () => {
    const dirPath = path.join(getStoreDir(), 'rules');
    await mkdir(dirPath, { recursive: true });
    const filePath = path.join(dirPath, `${workspaceId}.json`);
    await assertNotSymlink(filePath);
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    try {
      await writeFile(tmpPath, JSON.stringify(validated.rules, null, 2), {
        encoding: 'utf8',
        flag: 'wx',
      });
      await rename(tmpPath, filePath);
    } finally {
      await rm(tmpPath, { force: true }).catch(() => {});
    }
    return validated.rules;
  });
}

export async function resetLocalRules(workspaceId: string): Promise<void> {
  await withRulesLock(`rules:${workspaceId}`, async () => {
    const filePath = path.join(getStoreDir(), 'rules', `${workspaceId}.json`);
    await assertNotSymlink(filePath);
    await rm(filePath, { force: true });
  });
}

export async function exportRulesToRoot(
  rootAbsPath: string,
  rules: AnalysisRules,
): Promise<string> {
  const validated = validateAndNormalizeRules(rules);
  if (!validated.ok) {
    throw new Error(validated.errors.join('; '));
  }
  const filePath = path.join(rootAbsPath, '.mitori.rules.json');
  await assertNotSymlink(filePath);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    await writeFile(tmpPath, JSON.stringify(validated.rules, null, 2), {
      encoding: 'utf8',
      flag: 'wx',
    });
    await rename(tmpPath, filePath);
  } finally {
    await rm(tmpPath, { force: true }).catch(() => {});
  }
  return '.mitori.rules.json';
}
