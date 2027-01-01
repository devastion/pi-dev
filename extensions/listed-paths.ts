import { existsSync, realpathSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isLocalSource } from './inventory.ts';
import type { InventoryScope } from './inventory.ts';
import { isObject } from './json.ts';
import type { JsonValue } from './json.ts';
import {
  agentDir,
  ancestors,
  isBrokenFileUrl,
  resolveUserPath,
} from './paths.ts';
import {
  classifyPiFile,
  discoverEntries,
  extensionEntries,
  listPiFiles,
  listResourceFiles,
  rootExtensionEntries,
} from './pi-files.ts';
import type { PiFile, PiRoot, ResourceKind } from './pi-files.ts';
import { readSettings } from './settings.ts';

export interface ListedPaths {
  files: Map<string, PiFile>;
  entries: Set<string>;
}

interface Listing {
  files: Array<PiFile>;
  entries: Array<PiFile>;
}

const RESOURCE_SETTINGS = [
  ['extensions', 'extension'],
  ['skills', 'skill'],
  ['prompts', 'prompt'],
  ['themes', 'theme'],
] as const;

export function readListedPaths(
  cwd: string,
  isProjectTrusted = true,
): ListedPaths {
  const project = join(cwd, '.pi');
  const hasProject = isProjectTrusted && project !== dirname(agentDir());
  const listings = [agentDir(), ...(hasProject ? [project] : [])].flatMap(
    listingsIn,
  );
  const files = new Map<string, PiFile>();
  for (const file of listings.flatMap((listing) => listing.files)) {
    const path = realpathSync(file.path);
    if (!files.has(path)) {
      files.set(path, file);
    }
  }
  return {
    files,
    entries: new Set(
      listings.flatMap(({ entries }) =>
        entries.map(({ path }) => realpathSync(path)),
      ),
    ),
  };
}

export function loadedEntries(
  file: PiFile,
  listed?: ListedPaths,
): Array<string> {
  return listed?.entries.has(realpathSync(file.path))
    ? [file.path]
    : extensionEntries(file);
}

export function listedScope(
  kind: ResourceKind,
  listedBy: InventoryScope,
): PiRoot['scope'] {
  return kind === 'skill' && listedBy === 'user' ? 'user' : 'package';
}

export function enclosingProject(file: string): string {
  return (
    ancestors(dirname(file)).find((dir) =>
      ['package.json', '.git'].some((marker) => existsSync(join(dir, marker))),
    ) ?? dirname(file)
  );
}

function listingsIn(base: string): Array<Listing> {
  const settings = readSettings(base);
  const listedBy = base === agentDir() ? 'user' : 'project';
  const packages = Array.isArray(settings.packages) ? settings.packages : [];
  const localSources = packages
    .map((entry) => (isObject(entry) ? entry.source : entry))
    .filter(
      (source): source is string =>
        typeof source === 'string' && isLocalSource(source),
    );
  return [
    ...RESOURCE_SETTINGS.flatMap(([setting, kind]) =>
      existingPaths(base, settings[setting]).map((path) =>
        resourceListing(kind, path, listedBy),
      ),
    ),
    ...existingPaths(base, localSources).map((path) =>
      packageListing(path, listedBy),
    ),
  ];
}

function existingPaths(
  base: string,
  values: JsonValue | undefined,
): Array<string> {
  return (Array.isArray(values) ? values : []).flatMap((value) => {
    if (
      typeof value !== 'string' ||
      /^[!+-]|^builtin:|[*?]/.test(value) ||
      isBrokenFileUrl(value.trim())
    ) {
      return [];
    }
    const path = resolveUserPath(base, value.trim());
    return existsSync(path) ? [path] : [];
  });
}

function resourceListing(
  kind: Exclude<ResourceKind, 'agent'>,
  path: string,
  listedBy: InventoryScope,
): Listing {
  const found = statSync(path).isDirectory() ? filesIn(path, kind) : [path];
  const files = found.map((file) => listedFile(kind, file, listedBy));
  return { files, entries: kind === 'extension' ? files : [] };
}

function filesIn(
  dir: string,
  kind: Exclude<ResourceKind, 'agent'>,
): Array<string> {
  return kind === 'extension'
    ? discoverEntries(dir).filter((entry) => existsSync(entry))
    : listResourceFiles(dir, kind);
}

function packageListing(path: string, listedBy: InventoryScope): Listing {
  if (!statSync(path).isDirectory()) {
    return resourceListing('extension', path, listedBy);
  }
  const root: PiRoot = { scope: 'package', dir: path };
  const files = listPiFiles(root);
  const entries = rootExtensionEntries(root)
    .filter((entry) => existsSync(entry))
    .map((entry): PiFile => ({ kind: 'extension', path: entry, root }));
  return entries.length === 0 && files.every(({ kind }) => kind === 'package')
    ? resourceListing('extension', path, listedBy)
    : { files: [...files, ...entries], entries };
}

function listedFile(
  kind: ResourceKind,
  path: string,
  listedBy: InventoryScope,
): PiFile {
  const found = classifyPiFile(path);
  return found?.kind === kind
    ? found
    : {
        kind,
        path,
        root: {
          scope: listedScope(kind, listedBy),
          dir: enclosingProject(path),
        },
      };
}
