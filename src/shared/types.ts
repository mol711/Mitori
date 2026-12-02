export type FileCategory = 'code' | 'doc' | 'media' | 'config' | 'other';

export type FolderStatus =
  | 'active'
  | 'wip'
  | 'experimental'
  | 'archive'
  | 'generated';

export type FolderRole =
  | 'app'
  | 'source'
  | 'docs'
  | 'assets'
  | 'tests'
  | 'config'
  | 'scripts'
  | 'game'
  | 'archive'
  | 'experimental'
  | 'mixed'
  | 'general';

export type LensMode = 'type' | 'freshness' | 'status' | 'health' | 'behavior';

export type HealthSeverity = 'info' | 'warning' | 'high';

export type HealthWarningCode =
  | 'mixed-concerns'
  | 'deep-nesting'
  | 'stale'
  | 'undocumented-large'
  | 'crowded'
  | 'circular-dependency'
  | 'orphan-files'
  | 'high-coupling';

export interface HealthWarning {
  code: HealthWarningCode;
  severity: HealthSeverity;
  message: string;
  detail?: string;
}

export interface FileEntry {
  name: string;
  relPath: string;
  ext: string;
  bytes: number;
  category: FileCategory;
  lastModifiedAt: string;
}

export interface FolderAnnotation {
  summary?: string;
  status?: FolderStatus;
  tags: string[];
  pinned?: boolean;
}

export interface ExtensionStat {
  ext: string;
  count: number;
}

export interface FolderMetrics {
  fileCount: number;
  directFileCount: number;
  totalBytes: number;
  directBytes: number;
  categoryBreakdown: Record<FileCategory, number>;
  directCategoryBreakdown?: Record<FileCategory, number>;
  lastModifiedAt: string;
  gitLastCommitAt?: string;
  maxDepth: number;
  topExtensions: ExtensionStat[];
}

export interface FolderInferred {
  role: FolderRole;
  markers: string[];
  readmeSummary?: string;
  readmeHeadings?: string[];
}

export type CapabilityTag =
  | 'fs-read'
  | 'fs-write'
  | 'http-server'
  | 'http-client'
  | 'process'
  | 'db-storage'
  | 'ui-state'
  | 'pure';

export type SymbolKind =
  | 'function'
  | 'class'
  | 'component'
  | 'handler'
  | 'type'
  | 'const'
  | 'method';

export type SymbolRole =
  | 'entry'
  | 'ui-component'
  | 'event-handler'
  | 'data-fetch'
  | 'io-read'
  | 'io-write'
  | 'server-route'
  | 'process-exec'
  | 'transform'
  | 'validate'
  | 'query'
  | 'state'
  | 'model'
  | 'helper';

export interface SymbolSummary {
  name: string;
  kind: SymbolKind;
  exported: boolean;
  calls: string[];
  calledBy?: string[];
  capabilities: CapabilityTag[];
  line: number;
  endLine?: number;
  parentName?: string;
  signature?: string;
  isAsync?: boolean;
  doc?: string;
  role?: SymbolRole;
}

export interface CodeImportRef {
  specifier: string;
  targetFileRelPath?: string;
  targetFolderId?: string;
  symbols: string[];
  kind: 'static' | 'dynamic' | 'type' | 'namespace';
}

export interface EndpointInfo {
  method: string;
  routePath: string;
  symbol?: string;
}

export interface ApiCallInfo {
  routePath: string;
  method?: string;
  symbol?: string;
}

export interface FileCodeAnalysis {
  fileKey: string;
  rootId: string;
  folderId: string;
  fileRelPath: string;
  language: string;
  analyzerId: string;
  imports: CodeImportRef[];
  exports: string[];
  symbols: SymbolSummary[];
  capabilities: CapabilityTag[];
  endpoints: EndpointInfo[];
  apiCalls: ApiCallInfo[];
  isEntryPoint: boolean;
  entryKinds: Array<'cli' | 'http-endpoint' | 'ui-entry' | 'main'>;
  isOrphan: boolean;
  fanIn: number;
  fanOut: number;
}

export interface FolderCodeSummary {
  languages: string[];
  capabilities: CapabilityTag[];
  fanIn: number;
  fanOut: number;
  symbolCount: number;
  exportedSymbols: string[];
  orphanFiles: string[];
  circularWith: string[];
}

export interface ExecutionFlowStep {
  folderId: string;
  fileRelPath: string;
  symbol: string;
  capabilities: CapabilityTag[];
  depth: number;
  parentIndex?: number;
  via: 'entry' | 'import' | 'call' | 'api-bridge';
}

export interface ExecutionFlow {
  id: string;
  rootId: string;
  label: string;
  kind: 'cli' | 'http-endpoint' | 'ui-entry';
  entryFileRelPath: string;
  entryFolderId: string;
  steps: ExecutionFlowStep[];
}

export interface ApiBridge {
  method: string;
  routePath: string;
  clientRootId: string;
  clientFolderId: string;
  clientFileRelPath: string;
  serverRootId: string;
  serverFolderId: string;
  serverFileRelPath: string;
  serverSymbol?: string;
}

export interface DependencyCycle {
  rootId: string;
  scope: 'folder' | 'file';
  nodes: string[];
}

export type RuleSource = 'default' | 'repo-file' | 'local-store' | 'cli-file';

export interface LanguageRuleConfig {
  id: string;
  enabled: boolean;
  extensions: string[];
}

export interface CapabilityRule {
  tag: Exclude<CapabilityTag, 'pure'>;
  label: string;
  description: string;
  importPatterns: string[];
  callPatterns: string[];
}

export interface RoleRule {
  role: FolderRole;
  folderNamePatterns: string[];
  markers?: string[];
}

export interface HealthThresholds {
  mixedCategoryMinFiles: number;
  crowdedWarningFiles: number;
  crowdedHighFiles: number;
  deepNestingInfo: number;
  deepNestingHigh: number;
  staleInfoDays: number;
  staleWarningDays: number;
  undocumentedMinFiles: number;
  undocumentedMinBytes: number;
  highCouplingFanIn: number;
  highCouplingFanOut: number;
}

export interface AnalysisRules {
  version: number;
  languages: LanguageRuleConfig[];
  capabilities: CapabilityRule[];
  roles: RoleRule[];
  health: HealthThresholds;
  entryFilePatterns: string[];
  ignoreOrphanPatterns: string[];
  maxFlowDepth: number;
}

export interface WorkspaceCodeAnalysis {
  coverage?: {
    eligibleFiles: number;
    analyzedFiles: number;
    omittedFiles: number;
    truncatedFiles: number;
    unreadableFiles: number;
    omittedFlows: number;
    limitedFlows: number;
  };
  files: Record<string, FileCodeAnalysis>;
  flows: ExecutionFlow[];
  apiBridges: ApiBridge[];
  cycles: DependencyCycle[];
  ruleSource: RuleSource;
}

export interface FolderNode {
  id: string;
  rootId: string;
  name: string;
  relPath: string;
  depth: number;
  children: FolderNode[];
  files: FileEntry[];
  metrics: FolderMetrics;
  inferred: FolderInferred;
  annotation?: FolderAnnotation;
  healthWarnings: HealthWarning[];
  ignoredChildCount: number;
  codeSummary?: FolderCodeSummary;
}

export interface RootProject {
  id: string;
  name: string;
  displayPath: string;
  isGitRepo: boolean;
  totalFiles: number;
  totalBytes: number;
  rootNode: FolderNode;
}

export interface RelationEdge {
  fromId: string;
  toId: string;
  kind: 'markdown-link' | 'code-import' | 'api-bridge';
  count: number;
  symbols?: string[];
  isCircular?: boolean;
}

export interface ScanOptions {
  useGitignore: boolean;
  usePresets: boolean;
  maxDepth: number;
}

export interface WorkspaceMap {
  id: string;
  name: string;
  roots: RootProject[];
  edges: RelationEdge[];
  scannedAt: string;
  options: ScanOptions;
  codeAnalysis?: WorkspaceCodeAnalysis;
}
