import type {
  AnalysisRules,
  FolderAnnotation,
  RuleSource,
  ScanOptions,
  WorkspaceMap,
} from '../../shared/types.js';

export interface SessionInfo {
  token: string;
  allowRepoWrite: boolean;
  trustRepoRules: boolean;
}

let cachedSession: SessionInfo | null = null;

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const body = (await res.json()) as { error?: string; errors?: string[] };
      if (body.errors?.length) {
        msg = body.errors.join('\n');
      } else if (body.error) {
        msg = body.error;
      }
    } catch {
      // ignore parse failure
    }
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

export async function fetchSession(forceRefresh = false): Promise<SessionInfo> {
  if (cachedSession && !forceRefresh) {
    return cachedSession;
  }
  const res = await fetch('/api/session');
  cachedSession = await parseJsonOrThrow<SessionInfo>(res);
  return cachedSession;
}

async function postJson<T>(url: string, body?: unknown): Promise<T> {
  const send = async (token: string) =>
    fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Mitori-Token': token,
      },
      body: JSON.stringify(body ?? {}),
    });

  let session = await fetchSession();
  let res = await send(session.token);
  if (res.status === 403) {
    // Refresh session token once in case the local server restarted
    const cloned = res.clone();
    try {
      const errBody = (await cloned.json()) as { error?: string };
      if (errBody.error && /session token/i.test(errBody.error)) {
        session = await fetchSession(true);
        res = await send(session.token);
      }
    } catch {
      // keep original response
    }
  }
  return parseJsonOrThrow<T>(res);
}

export async function fetchMap(): Promise<WorkspaceMap> {
  const res = await fetch('/api/map');
  return parseJsonOrThrow<WorkspaceMap>(res);
}

export async function rescanMap(options?: Partial<ScanOptions>): Promise<WorkspaceMap> {
  return postJson<WorkspaceMap>('/api/rescan', options ?? {});
}

export async function saveFolderAnnotation(
  folderId: string,
  annotation: FolderAnnotation,
): Promise<WorkspaceMap> {
  return postJson<WorkspaceMap>('/api/annotations', { folderId, annotation });
}

export async function exportYamlToRoot(rootId: string): Promise<{ ok: boolean; filename: string }> {
  return postJson<{ ok: boolean; filename: string }>('/api/yaml/export', { rootId });
}

export interface RulesPayload {
  rules: AnalysisRules;
  defaults: AnalysisRules;
  source: RuleSource;
}

export interface RulesUpdateResponse {
  map: WorkspaceMap;
  rules: AnalysisRules;
  source: RuleSource;
}

export async function fetchRules(): Promise<RulesPayload> {
  const res = await fetch('/api/rules');
  return parseJsonOrThrow<RulesPayload>(res);
}

export async function saveRulesApi(rules: AnalysisRules): Promise<RulesUpdateResponse> {
  return postJson<RulesUpdateResponse>('/api/rules', { rules });
}

export async function resetRulesApi(): Promise<RulesUpdateResponse> {
  return postJson<RulesUpdateResponse>('/api/rules/reset', {});
}

export async function exportRulesToRootApi(
  rootId: string,
  rules?: AnalysisRules,
): Promise<{ ok: boolean; filename: string }> {
  return postJson<{ ok: boolean; filename: string }>('/api/rules/export', {
    rootId,
    ...(rules ? { rules } : {}),
  });
}

export async function openFolderTarget(
  folderId: string,
  target: 'explorer' | 'vscode',
): Promise<void> {
  await postJson<{ ok: boolean }>('/api/open', { folderId, target });
}

export function triggerDownload(kind: 'markdown' | 'html'): void {
  const url = kind === 'markdown' ? '/api/export/markdown' : '/api/export/html';
  const a = document.createElement('a');
  a.href = url;
  a.download = kind === 'markdown' ? 'STRUCTURE.md' : 'mitori-map.html';
  document.body.appendChild(a);
  a.click();
  a.remove();
}
