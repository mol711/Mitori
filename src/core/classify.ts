import path from 'node:path';
import type { FileCategory } from '../shared/types.js';

const CODE_EXTENSIONS = new Set<string>([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts',
  '.py', '.pyw', '.cs', '.fs', '.vb', '.rs', '.go', '.java', '.kt', '.kts',
  '.scala', '.rb', '.php', '.c', '.cc', '.cpp', '.cxx', '.h', '.hpp', '.hxx',
  '.swift', '.m', '.mm', '.dart', '.lua', '.gd', '.hlsl', '.glsl', '.wgsl',
  '.shader', '.compute', '.sh', '.bash', '.zsh', '.ps1', '.psm1', '.bat', '.cmd',
  '.sql', '.vue', '.svelte', '.astro', '.html', '.htm', '.css', '.scss', '.sass',
  '.less', '.r', '.jl', '.ex', '.exs', '.erl', '.clj', '.hs',
]);

const DOC_EXTENSIONS = new Set<string>([
  '.md', '.mdx', '.markdown', '.txt', '.rst', '.adoc', '.org',
  '.pdf', '.doc', '.docx', '.odt', '.rtf', '.ppt', '.pptx', '.tex',
  '.csv', '.tsv', '.xls', '.xlsx',
]);

const MEDIA_EXTENSIONS = new Set<string>([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.ico', '.icns', '.svg',
  '.tiff', '.tif', '.psd', '.ai', '.fig', '.xcf', '.tga', '.exr', '.hdr',
  '.mp4', '.mov', '.webm', '.avi', '.mkv', '.mp3', '.wav', '.ogg', '.flac',
  '.aac', '.m4a', '.fbx', '.glb', '.gltf', '.obj', '.blend', '.dae', '.stl',
  '.vrm', '.prefab', '.mat', '.anim', '.controller', '.asset', '.unity',
  '.tscn', '.tres', '.woff', '.woff2', '.ttf', '.otf',
]);

const CONFIG_EXTENSIONS = new Set<string>([
  '.json', '.jsonc', '.json5', '.yaml', '.yml', '.toml', '.ini', '.cfg',
  '.conf', '.env', '.xml', '.plist', '.csproj', '.fsproj', '.vbproj', '.sln',
  '.props', '.targets', '.lock', '.editorconfig', '.npmrc', '.nvmrc',
  '.gitignore', '.gitattributes', '.dockerignore', '.eslintrc', '.prettierrc',
]);

const DOC_FILENAMES = new Set<string>([
  'readme', 'license', 'licence', 'changelog', 'contributing', 'authors',
  'notice', 'code_of_conduct', 'security',
]);

const CONFIG_FILENAMES = new Set<string>([
  'dockerfile', 'makefile', 'rakefile', 'gemfile', 'procfile', 'vagrantfile',
  'cmakelists.txt', 'justfile', 'taskfile.yml', 'taskfile.yaml',
]);

export function classifyFile(fileName: string): FileCategory {
  const lower = fileName.toLowerCase();
  const baseNoExt = path.posix.basename(lower, path.posix.extname(lower));

  if (CONFIG_FILENAMES.has(lower)) {
    return 'config';
  }
  if (DOC_FILENAMES.has(baseNoExt) && (!path.posix.extname(lower) || path.posix.extname(lower) === '.md' || path.posix.extname(lower) === '.txt')) {
    return 'doc';
  }

  const ext = path.posix.extname(lower);
  if (CODE_EXTENSIONS.has(ext)) {
    return 'code';
  }
  if (DOC_EXTENSIONS.has(ext)) {
    return 'doc';
  }
  if (MEDIA_EXTENSIONS.has(ext)) {
    return 'media';
  }
  if (CONFIG_EXTENSIONS.has(ext)) {
    return 'config';
  }
  if (lower.startsWith('.env') || lower.endsWith('.config.js') || lower.endsWith('.config.ts')) {
    return 'config';
  }
  return 'other';
}

export function detectMarkers(dirEntryNames: string[]): string[] {
  const markers = new Set<string>();
  const lowerSet = new Set(dirEntryNames.map((n) => n.toLowerCase()));

  if (lowerSet.has('package.json')) {
    markers.add('Node');
  }
  if (lowerSet.has('tsconfig.json')) {
    markers.add('TypeScript');
  }
  if (dirEntryNames.some((n) => /\.(csproj|sln)$/i.test(n))) {
    markers.add('.NET');
  }
  if (lowerSet.has('projectsettings')) {
    markers.add('Unity');
  }
  if (lowerSet.has('project.godot')) {
    markers.add('Godot');
  }
  if (lowerSet.has('cargo.toml')) {
    markers.add('Rust');
  }
  if (lowerSet.has('pyproject.toml') || lowerSet.has('requirements.txt')) {
    markers.add('Python');
  }
  if (lowerSet.has('go.mod')) {
    markers.add('Go');
  }
  if (
    lowerSet.has('dockerfile') ||
    lowerSet.has('docker-compose.yml') ||
    lowerSet.has('docker-compose.yaml') ||
    lowerSet.has('compose.yml') ||
    lowerSet.has('compose.yaml')
  ) {
    markers.add('Docker');
  }
  if (lowerSet.has('readme.md') || lowerSet.has('readme')) {
    markers.add('README');
  }

  return Array.from(markers);
}
