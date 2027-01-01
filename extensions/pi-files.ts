import {
  existsSync,
  globSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import type { Stats } from 'node:fs';
import { homedir } from 'node:os';
import {
  basename,
  dirname,
  extname,
  join,
  relative,
  resolve,
  sep,
} from 'node:path';
import { isPiPackage, readManifest } from './manifest.ts';
import type { PackageManifest } from './manifest.ts';
import { agentDir, ancestors, isWithin } from './paths.ts';

export type ConfigKind = 'settings' | 'mcp' | 'models' | 'keybindings';
export type ResourceKind = 'extension' | 'skill' | 'prompt' | 'theme' | 'agent';
export type PiFileKind = ConfigKind | ResourceKind | 'package' | 'instructions';

export interface PiRoot {
  scope: 'user' | 'project' | 'package' | 'shared';
  dir: string;
}

export interface PiFile {
  kind: PiFileKind;
  path: string;
  root: PiRoot;
}

const CONFIG_FILES = new Map<string, ConfigKind>([
  ['settings.json', 'settings'],
  ['mcp.json', 'mcp'],
  ['models.json', 'models'],
  ['keybindings.json', 'keybindings'],
]);

const CONTEXT_FILES = [
  'AGENTS.override.md',
  'AGENTS.md',
  'AGENTS.MD',
  'CLAUDE.md',
  'CLAUDE.MD',
];

export const SYSTEM_PROMPT_FILES = ['SYSTEM.md', 'APPEND_SYSTEM.md'];

const USER_ONLY_KINDS = new Set<ConfigKind>(['models', 'keybindings']);

const isMarkdown = (name: string): boolean => name.endsWith('.md');

interface Resource {
  kind: ResourceKind;
  dir: string;
  matches: (name: string) => boolean;
}

type Layout = Array<Resource & { bases: Array<string> }>;

const RESOURCES: Array<Resource> = [
  {
    kind: 'extension',
    dir: 'extensions',
    matches: (name) => /\.[jt]s$/.test(name) && !name.endsWith('.d.ts'),
  },
  { kind: 'skill', dir: 'skills', matches: isMarkdown },
  { kind: 'prompt', dir: 'prompts', matches: isMarkdown },
  {
    kind: 'theme',
    dir: 'themes',
    matches: (name) => name.endsWith('.json'),
  },
  { kind: 'agent', dir: 'agents', matches: isMarkdown },
];

export function findPiRoots(path: string): Array<PiRoot> {
  const user = agentDir();
  const realUser = existsSync(user) ? realpathSync(user) : user;
  return ancestors(path).flatMap((dir): Array<PiRoot> => {
    if (dir === user || dir === realUser) {
      return [{ scope: 'user', dir }];
    }
    if (basename(dir) === '.pi' && dir !== dirname(user)) {
      return [{ scope: 'project', dir }];
    }
    if (basename(dir) === '.agents') {
      return [{ scope: 'shared', dir }];
    }
    return isPiPackage(dir) ? [{ scope: 'package', dir }] : [];
  });
}

export function findActiveRoots(cwd: string): Array<PiRoot> {
  const user = agentDir();
  const project = join(cwd, '.pi');
  const shared = new Set(
    [...withinRepository(cwd), homedir()].map((dir) => join(dir, '.agents')),
  );
  const roots: Array<PiRoot> = [
    ...findPiRoots(cwd).filter(({ scope }) => scope === 'package'),
    ...(project === dirname(user)
      ? []
      : [{ scope: 'project' as const, dir: project }]),
    { scope: 'user', dir: user },
    ...[...shared].map((dir) => ({ scope: 'shared' as const, dir })),
  ];
  return roots.filter(({ scope, dir }) =>
    existsSync(scope === 'shared' ? join(dir, 'skills') : dir),
  );
}

function withinRepository(cwd: string): Array<string> {
  const dirs = ancestors(cwd);
  const repository = dirs.findIndex((dir) => existsSync(join(dir, '.git')));
  return repository === -1 ? dirs : dirs.slice(0, repository + 1);
}

export function classifyPiFile(file: string): PiFile | undefined {
  for (const path of new Set([resolve(file), realpathSync(file)])) {
    for (const root of findPiRoots(dirname(path))) {
      const kind = kindWithin(root, path);
      if (kind) {
        return { kind, path, root };
      }
    }
  }
  const path = resolve(file);
  return isInstructionFile(path) ? instructionFile(path) : undefined;
}

export function contextFilesIn(dir: string): Array<string> {
  const files = new Map<string, string>();
  for (const path of CONTEXT_FILES.map((name) => join(dir, name))) {
    const stats = statOf(path);
    const key = stats && `${String(stats.dev)}:${String(stats.ino)}`;
    if (key && stats.isFile() && !files.has(key)) {
      files.set(key, path);
    }
  }
  return [...files.values()];
}

export function findInstructionFiles(
  cwd: string,
  isProjectTrusted: boolean,
): Array<PiFile> {
  const user = agentDir();
  const systemFolders = [...(isProjectTrusted ? [join(cwd, '.pi')] : []), user];
  const system = SYSTEM_PROMPT_FILES.flatMap((name) => {
    const dir = systemFolders.find((folder) => existsSync(join(folder, name)));
    return dir === undefined ? [] : [join(dir, name)];
  });
  return [
    ...new Set([
      ...[user, ...ancestors(cwd)].flatMap(contextFilesIn),
      ...system,
    ]),
  ].map(instructionFile);
}

export function instructionFilesBeside(path: string): Array<string> {
  return CONTEXT_FILES.includes(basename(path))
    ? contextFilesIn(dirname(path))
    : [path];
}

function isInstructionFile(path: string): boolean {
  const name = basename(path);
  if (CONTEXT_FILES.includes(name)) {
    return true;
  }
  const dir = dirname(path);
  return (
    SYSTEM_PROMPT_FILES.includes(name) &&
    (dir === agentDir() ||
      (basename(dir) === '.pi' && dir !== dirname(agentDir())))
  );
}

export function instructionFile(path: string): PiFile {
  const dir = dirname(path);
  const scope = dir === agentDir() ? 'user' : 'project';
  return { kind: 'instructions', path, root: { scope, dir } };
}

export function listPiFiles(root: PiRoot): Array<PiFile> {
  const configFiles = [...CONFIG_FILES.keys(), 'package.json'].flatMap(
    (name) => {
      const path = join(root.dir, name);
      return existsSync(path) ? [path] : [];
    },
  );
  const layout = layoutOf(root);
  const resourceFiles = layout.flatMap(({ bases }) => bases.flatMap(listFiles));
  return [...new Set([...configFiles, ...resourceFiles])].flatMap((path) => {
    const kind = kindWithin(root, path, layout);
    return kind ? [{ kind, path, root }] : [];
  });
}

export function listResourceFiles(
  base: string,
  kind: ResourceKind,
): Array<string> {
  const resource = RESOURCES.find((candidate) => candidate.kind === kind);
  return listFiles(base).filter(
    (path) => resource?.matches(basename(path)) === true,
  );
}

export function rootExtensionEntries(root: PiRoot): Array<string> {
  return resourceBases(
    root,
    'extension',
    'extensions',
    packageManifest(root),
  ).flatMap((base) => {
    const stats = statOf(base);
    if (!stats) {
      return [];
    }
    const entries = stats.isDirectory() ? discoverEntries(base) : [base];
    return entries.filter((entry) => !entry.endsWith('.d.ts'));
  });
}

export function readIfReadable(path: string): Buffer | undefined {
  try {
    return statSync(path).isFile() ? readFileSync(path) : undefined;
  } catch {
    return undefined;
  }
}

export function extensionEntries({ kind, root, path }: PiFile): Array<string> {
  if (kind === 'instructions') {
    return [];
  }
  if (packageManifest(root)?.resources.extensions) {
    return rootExtensionEntries(root);
  }
  const extensionsDir = join(root.dir, 'extensions');
  const rootEntries = directoryEntries(extensionsDir);
  if (rootEntries) {
    return rootEntries;
  }
  const [first = '', ...rest] = relative(extensionsDir, path).split(sep);
  return rest.length === 0
    ? [path]
    : (directoryEntries(join(extensionsDir, first)) ?? []);
}

export function resourceFolder(
  root: PiRoot,
  kind: ResourceKind,
): string | undefined {
  const convention = RESOURCES.find((resource) => resource.kind === kind);
  return resourceBases(
    root,
    kind,
    convention?.dir ?? '',
    packageManifest(root),
  ).find((base) =>
    existsSync(base) ? statSync(base).isDirectory() : !extname(base),
  );
}

function packageManifest({ scope, dir }: PiRoot): PackageManifest | undefined {
  return scope === 'package' ? readManifest(dir) : undefined;
}

function layoutOf(root: PiRoot): Layout {
  const manifest = packageManifest(root);
  return RESOURCES.map((resource) => ({
    ...resource,
    bases: resourceBases(root, resource.kind, resource.dir, manifest),
  }));
}

function kindWithin(
  root: PiRoot,
  path: string,
  layout = layoutOf(root),
): PiFileKind | undefined {
  const name = basename(path);
  if (root.scope === 'package') {
    if (path === join(root.dir, 'package.json')) {
      return 'package';
    }
  } else if (dirname(path) === root.dir) {
    const kind = CONFIG_FILES.get(name);
    return kind && (root.scope === 'user' || !USER_ONLY_KINDS.has(kind))
      ? kind
      : undefined;
  }
  if (relative(root.dir, path).split(sep).includes('node_modules')) {
    return undefined;
  }
  return layout.find(
    ({ matches, bases }) =>
      matches(name) && bases.some((base) => isWithin(base, path)),
  )?.kind;
}

function resourceBases(
  root: PiRoot,
  kind: ResourceKind,
  conventionDir: string,
  manifest: PackageManifest | undefined,
): Array<string> {
  if (root.scope === 'shared' && kind !== 'skill') {
    return [];
  }
  if (root.scope !== 'package') {
    return [join(root.dir, conventionDir)];
  }
  if (kind === 'agent') {
    return expand(root.dir, manifest?.agents ?? []);
  }
  const resources = manifest?.resources ?? {};
  return Object.keys(resources).length === 0
    ? [join(root.dir, conventionDir)]
    : expand(root.dir, resources[`${kind}s`] ?? []);
}

function expand(dir: string, entries: Array<string>): Array<string> {
  return entries
    .filter((entry) => !/^[!+-]/.test(entry))
    .flatMap((entry) =>
      /[*?{[]/.test(entry)
        ? globSync(entry, {
            cwd: dir,
            exclude: (name) => basename(name) === 'node_modules',
          })
        : [entry],
    )
    .map((entry) => resolve(dir, entry));
}

export function discoverEntries(extensionsDir: string): Array<string> {
  return (
    directoryEntries(extensionsDir) ??
    visibleChildren(extensionsDir).flatMap((path) => {
      if (statSync(path).isDirectory()) {
        return directoryEntries(path) ?? [];
      }
      return /\.[jt]s$/.test(path) ? [path] : [];
    })
  );
}

export function isExtensionFolder(dir: string): boolean {
  return directoryEntries(dir) !== undefined;
}

function directoryEntries(dir: string): Array<string> | undefined {
  const declared = (readManifest(dir)?.resources.extensions ?? [])
    .map((entry) => resolve(dir, entry))
    .filter((path) => existsSync(path));
  if (declared.length > 0) {
    return declared;
  }
  const index = [join(dir, 'index.ts'), join(dir, 'index.js')].find((path) =>
    existsSync(path),
  );
  return index ? [index] : undefined;
}

export function listFiles(base: string): Array<string> {
  const visited = new Set<string>();
  const walk = (path: string): Array<string> => {
    const stats = statOf(path);
    if (!stats?.isDirectory()) {
      return stats ? [path] : [];
    }
    const real = realpathSync(path);
    if (visited.has(real)) {
      return [];
    }
    visited.add(real);
    return visibleChildren(path).flatMap(walk);
  };
  return walk(base);
}

function visibleChildren(dir: string): Array<string> {
  return namesIn(dir)
    .filter((name) => name !== 'node_modules' && !name.startsWith('.'))
    .map((name) => join(dir, name))
    .filter((path) => existsSync(path));
}

function namesIn(dir: string): Array<string> {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function statOf(path: string): Stats | undefined {
  try {
    return statSync(path);
  } catch {
    return undefined;
  }
}
