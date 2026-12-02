import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  cloneDefaultRules,
  exportRulesToRoot,
  loadRules,
  resetLocalRules,
  saveLocalRules,
  validateAndNormalizeRules,
} from '../src/core/rules.js';

const tempDirs: string[] = [];
const prevStoreDir = process.env.MITORI_STORE_DIR;

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  process.env.MITORI_STORE_DIR = prevStoreDir;
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe('analysis rules engine', () => {
  it('validates regex patterns and rejects malformed rules', () => {
    const defaults = cloneDefaultRules();
    const bad = {
      ...defaults,
      capabilities: [
        {
          ...defaults.capabilities[0],
          callPatterns: ['[unclosed-regex'],
        },
      ],
    };
    const res = validateAndNormalizeRules(bad);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors[0]).toContain('Invalid regex');
    }
  });

  it('resolves precedence: default < repo-file (when trusted) < local-store < cli-file and supports reset/export', async () => {
    const root = await makeTempDir('mitori-rules-root-');
    const storeDir = await makeTempDir('mitori-rules-store-');
    process.env.MITORI_STORE_DIR = storeDir;
    const workspaceId = 'ws-test-123';
    const roots = { r1: root };

    // 1. Default
    const rDefault = await loadRules(workspaceId, roots);
    expect(rDefault.source).toBe('default');

    // 2. Repo file is ignored by default (trustRepoRules: false) and loaded when trusted
    const repoRules = cloneDefaultRules();
    repoRules.health.crowdedWarningFiles = 42;
    await exportRulesToRoot(root, repoRules);

    const rUntrusted = await loadRules(workspaceId, roots);
    expect(rUntrusted.source).toBe('default');

    const rRepo = await loadRules(workspaceId, roots, { trustRepoRules: true });
    expect(rRepo.source).toBe('repo-file');
    expect(rRepo.rules.health.crowdedWarningFiles).toBe(42);

    // 3. Local store overrides repo file
    const localRules = cloneDefaultRules();
    localRules.health.crowdedWarningFiles = 15;
    await saveLocalRules(workspaceId, localRules);
    const rLocal = await loadRules(workspaceId, roots, { trustRepoRules: true });
    expect(rLocal.source).toBe('local-store');
    expect(rLocal.rules.health.crowdedWarningFiles).toBe(15);

    // 4. CLI rules file overrides all
    const cliFile = path.join(storeDir, 'custom.json');
    const cliRules = cloneDefaultRules();
    cliRules.health.crowdedWarningFiles = 25;
    await writeFile(cliFile, JSON.stringify(cliRules), 'utf8');
    const rCli = await loadRules(workspaceId, roots, {
      cliRulesPath: cliFile,
      trustRepoRules: true,
    });
    expect(rCli.source).toBe('cli-file');
    expect(rCli.rules.health.crowdedWarningFiles).toBe(25);

    // 5. Reset local store falls back to repo file when trusted
    await resetLocalRules(workspaceId);
    const rAfterReset = await loadRules(workspaceId, roots, { trustRepoRules: true });
    expect(rAfterReset.source).toBe('repo-file');
    expect(rAfterReset.rules.health.crowdedWarningFiles).toBe(42);
  });
});
