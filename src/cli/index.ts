import { spawn } from 'node:child_process';
import { lstat, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { analyzeWorkspace } from '../core/analyzer.js';
import { resolveSystemBinary } from '../core/exec-safe.js';
import { exportStandaloneHtml, exportStructureMarkdown } from '../core/exporter.js';
import { loadRules } from '../core/rules.js';
import { scanWorkspace } from '../core/scanner.js';
import { assertNotSymlink, loadAnnotations } from '../core/store.js';
import { startMitoriServer } from './server.js';

interface CliArgs {
  paths: string[];
  port: number;
  openBrowser: boolean;
  useGitignore: boolean;
  usePresets: boolean;
  maxDepth: number;
  rulesPath?: string;
  trustRepoRules: boolean;
  allowRepoWrite: boolean;
  force: boolean;
  printRules: boolean;
  json: boolean;
  exportMd?: string | true;
  exportHtml?: string;
  help: boolean;
  version: boolean;
}

const VERSION = '0.1.0';

function printHelp(): void {
  console.log(`Mitori v${VERSION} — Visual floor-plan & behavior mapper for project folders

Usage:
  mitori [paths...] [options]

Options:
  --port <number>       Port for the local web UI (default: 4173)
  --no-open             Do not open the browser automatically
  --include-generated   Include node_modules, dist, build, and preset cache folders
  --no-gitignore        Do not apply .gitignore exclusion rules
  --max-depth <number>  Maximum folder depth to scan (default: 16)
  --rules <path>        Load custom analysis rules JSON file
  --trust-repo-rules    Allow loading .mitori.rules.json from scanned repositories
  --allow-repo-write    Allow exporting .mitori.yaml / .mitori.rules.json into scanned repositories
  --force               Allow overwriting existing files with --export-md / --export-html
  --print-rules         Print active analysis rules JSON and exit
  --export-md [path]    Export STRUCTURE.md (stdout if path omitted) and exit
  --export-html <path>  Export standalone HTML map to file and exit
  --json                Print workspace map JSON to stdout and exit
  -h, --help            Show help
  -v, --version         Show version
`);
}

async function isExistingDirectory(candidate: string): Promise<boolean> {
  try {
    const st = await stat(path.resolve(candidate));
    return st.isDirectory();
  } catch {
    return false;
  }
}

async function parseArgs(argv: string[]): Promise<CliArgs> {
  const args: CliArgs = {
    paths: [],
    port: 4173,
    openBrowser: true,
    useGitignore: true,
    usePresets: true,
    maxDepth: 16,
    trustRepoRules: false,
    allowRepoWrite: false,
    force: false,
    printRules: false,
    json: false,
    help: false,
    version: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '-h' || token === '--help') {
      args.help = true;
    } else if (token === '-v' || token === '--version') {
      args.version = true;
    } else if (token === '--no-open') {
      args.openBrowser = false;
    } else if (token === '--include-generated') {
      args.usePresets = false;
    } else if (token === '--no-gitignore') {
      args.useGitignore = false;
    } else if (token === '--trust-repo-rules') {
      args.trustRepoRules = true;
    } else if (token === '--allow-repo-write') {
      args.allowRepoWrite = true;
    } else if (token === '--force') {
      args.force = true;
    } else if (token === '--print-rules') {
      args.printRules = true;
    } else if (token === '--json') {
      args.json = true;
    } else if (token === '--rules') {
      const next = argv[++i];
      if (!next || next.startsWith('-')) {
        throw new Error('Missing file path for --rules');
      }
      args.rulesPath = next;
    } else if (token === '--port') {
      const next = argv[++i];
      const num = Number(next);
      if (!next || !Number.isInteger(num) || num < 1 || num > 65535) {
        throw new Error(`Invalid --port value: ${next ?? '(missing)'}`);
      }
      args.port = num;
    } else if (token === '--max-depth') {
      const next = argv[++i];
      const num = Number(next);
      if (!next || !Number.isInteger(num) || num < 1 || num > 64) {
        throw new Error(`Invalid --max-depth value: ${next ?? '(missing)'}`);
      }
      args.maxDepth = num;
    } else if (token === '--export-md') {
      const next = argv[i + 1];
      if (next && !next.startsWith('-') && !(await isExistingDirectory(next))) {
        args.exportMd = next;
        i += 1;
      } else {
        args.exportMd = true;
      }
    } else if (token === '--export-html') {
      const next = argv[++i];
      if (!next || next.startsWith('-')) {
        throw new Error('Missing output file path for --export-html');
      }
      args.exportHtml = next;
    } else if (token.startsWith('-')) {
      throw new Error(`Unknown option: ${token}`);
    } else {
      args.paths.push(token);
    }
  }

  if (args.paths.length === 0) {
    args.paths.push('.');
  }

  return args;
}

async function writeSafeExportFile(
  outPath: string,
  content: string,
  force: boolean,
): Promise<void> {
  const abs = path.resolve(outPath);
  await assertNotSymlink(abs);
  try {
    const st = await lstat(abs);
    if (st.isDirectory()) {
      throw new Error(`Output path is a directory: ${outPath}`);
    }
    if (!force) {
      throw new Error(`Output file already exists (pass --force to overwrite): ${outPath}`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err;
    }
  }
  const tmpPath = `${abs}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    await writeFile(tmpPath, content, { encoding: 'utf8', flag: 'wx' });
    await assertNotSymlink(abs);
    await rename(tmpPath, abs);
  } finally {
    await rm(tmpPath, { force: true }).catch(() => {});
  }
}

function openUrlInBrowser(url: string): void {
  if (process.platform === 'win32') {
    const cmdBin = resolveSystemBinary('cmd');
    if (!cmdBin) return;
    const child = spawn(cmdBin, ['/c', 'start', '', url], {
      detached: true,
      stdio: 'ignore',
      shell: false,
    });
    child.unref();
  } else if (process.platform === 'darwin') {
    const openBin = resolveSystemBinary('open');
    if (!openBin) return;
    const child = spawn(openBin, [url], { detached: true, stdio: 'ignore', shell: false });
    child.unref();
  } else {
    const xdgBin = resolveSystemBinary('xdg-open');
    if (!xdgBin) return;
    const child = spawn(xdgBin, [url], { detached: true, stdio: 'ignore', shell: false });
    child.unref();
  }
}

async function validateDirectories(paths: string[]): Promise<string[]> {
  const resolved: string[] = [];
  for (const p of paths) {
    const abs = path.resolve(p);
    let st;
    try {
      st = await stat(abs);
    } catch {
      throw new Error(`Path does not exist: ${p}`);
    }
    if (!st.isDirectory()) {
      throw new Error(`Not a directory: ${p}`);
    }
    resolved.push(abs);
  }
  return resolved;
}

async function main(): Promise<void> {
  const parsed = await parseArgs(process.argv.slice(2));

  if (parsed.help) {
    printHelp();
    return;
  }
  if (parsed.version) {
    console.log(VERSION);
    return;
  }

  const targetDirs = await validateDirectories(parsed.paths);
  const scanned = await scanWorkspace(targetDirs, {
    useGitignore: parsed.useGitignore,
    usePresets: parsed.usePresets,
    maxDepth: parsed.maxDepth,
  });

  const { rules, source: ruleSource } = await loadRules(scanned.map.id, scanned.rootAbsPaths, {
    cliRulesPath: parsed.rulesPath,
    trustRepoRules: parsed.trustRepoRules,
  });

  if (parsed.printRules) {
    console.log(JSON.stringify(rules, null, 2));
    return;
  }

  const annotations = await loadAnnotations(scanned.map.id, scanned.rootAbsPaths);
  const analyzed = await analyzeWorkspace(scanned.map, scanned.rootAbsPaths, annotations, {
    rules,
    ruleSource,
  });

  if (parsed.json) {
    console.log(JSON.stringify(analyzed, null, 2));
    return;
  }

  if (parsed.exportMd !== undefined) {
    const md = exportStructureMarkdown(analyzed);
    if (parsed.exportMd === true) {
      process.stdout.write(md);
    } else {
      await writeSafeExportFile(parsed.exportMd, md, parsed.force);
      console.log(`Exported Markdown to ${parsed.exportMd}`);
    }
    return;
  }

  if (parsed.exportHtml) {
    const html = exportStandaloneHtml(analyzed);
    await writeSafeExportFile(parsed.exportHtml, html, parsed.force);
    console.log(`Exported HTML to ${parsed.exportHtml}`);
    return;
  }

  const { server, url } = await startMitoriServer(
    {
      rootInputs: targetDirs,
      map: analyzed,
      rootAbsPaths: scanned.rootAbsPaths,
      rules,
      ruleSource,
      cliRulesPath: parsed.rulesPath,
      allowRepoWrite: parsed.allowRepoWrite,
      trustRepoRules: parsed.trustRepoRules,
    },
    parsed.port,
  );

  console.log(`Mitori running at ${url}`);
  console.log('Press Ctrl+C to stop.');

  if (parsed.openBrowser) {
    openUrlInBrowser(url);
  }

  const shutdown = () => {
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
