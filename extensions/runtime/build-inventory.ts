import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import {
  DefaultPackageManager,
  loadSkills,
  parseFrontmatter,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
import type {
  InstalledPackage,
  InventoryItem,
  InventoryRequest,
  InventoryScope,
  InventoryStatus,
  LoadedSetup,
  MissingSource,
  UnloadableFile,
} from '../inventory.ts';
import { asObject, isObject, parseJson, toJson } from '../json.ts';
import { isBrokenFileUrl, resolveUserPath } from '../paths.ts';
import { listContextItems } from './inventory-files.ts';
import { readVersion } from './read-version.ts';

type Settings = ReturnType<SettingsManager['getGlobalSettings']>;
type Resolved = Awaited<ReturnType<DefaultPackageManager['resolve']>>;
type Resource = Resolved['skills'][number];
type ResourceList = 'extensions' | 'skills' | 'prompts' | 'themes';
type NamedKind = 'extension' | 'skill' | 'prompt' | 'theme';

interface Listing {
  scope: 'user' | 'project';
  base: string;
  settings: Settings;
  sources: Array<string>;
  skipped: Set<string>;
}

interface Declaration {
  source: string;
  isDelta: boolean;
}

const RESOURCE_KINDS: Array<[ResourceList, NamedKind]> = [
  ['extensions', 'extension'],
  ['skills', 'skill'],
  ['prompts', 'prompt'],
  ['themes', 'theme'],
];

export async function buildInventory(
  request: InventoryRequest,
): Promise<LoadedSetup> {
  const { cwd, agentDir, projectTrusted } = request;
  const settings = SettingsManager.create(cwd, agentDir, { projectTrusted });
  const global = settings.getGlobalSettings();
  const declared = SettingsManager.create(cwd, agentDir).getProjectSettings();
  const withoutProjectCommands = asIfTrusted(global, declared);
  const loaded = await resolveResources(request, settings);
  const hidden = projectTrusted
    ? undefined
    : await resolveResources(request, withoutProjectCommands);
  const skipped = {
    user: await skippedPackages(request, asIfTrusted(global, {})),
    project: await skippedPackages(
      request,
      asIfTrusted({ ...global, packages: [] }, declared),
    ),
  };
  const { packages, missing } = findDeclared(
    packageManager(request, withoutProjectCommands),
    listSettings(request, global, declared, skipped),
  );
  const resources = RESOURCE_KINDS.map(([list, kind]) =>
    resourceItems(request, kind, loaded[list], hidden?.[list] ?? []),
  );
  return {
    items: [
      ...resources.flatMap(({ items }) => items),
      ...listContextItems(request, packages),
    ],
    missing,
    packages,
    unloadable: resources.flatMap(({ unloadable }) => unloadable),
  };
}

function asIfTrusted(global: Settings, project: Settings): SettingsManager {
  const { packages, extensions, skills, prompts, themes } = project;
  const content = {
    global,
    project: { packages, extensions, skills, prompts, themes },
  };
  return SettingsManager.fromStorage({
    withLock: (scope, read) => {
      read(JSON.stringify(content[scope]));
    },
  });
}

function packageManager(
  { cwd, agentDir }: InventoryRequest,
  settingsManager: SettingsManager,
): DefaultPackageManager {
  return new DefaultPackageManager({
    cwd,
    agentDir,
    settingsManager,
    commandOutput: 'capture',
  });
}

function resolveResources(
  request: InventoryRequest,
  settings: SettingsManager,
  onSkipped: (source: string) => void = () => {},
): Promise<Resolved> {
  return packageManager(request, settings).resolve((source) => {
    onSkipped(source);
    return Promise.resolve('skip');
  });
}

async function skippedPackages(
  request: InventoryRequest,
  settings: SettingsManager,
): Promise<Set<string>> {
  const skipped = new Set<string>();
  await resolveResources(request, settings, (source) => skipped.add(source));
  return skipped;
}

function resourceItems(
  request: InventoryRequest,
  kind: NamedKind,
  loaded: Array<Resource>,
  hidden: Array<Resource>,
): { items: Array<InventoryItem>; unloadable: Array<UnloadableFile> } {
  const paths = new Set(loaded.map(({ path }) => path));
  const untrusted = new Set(
    hidden.filter(
      ({ path, metadata }) => metadata.scope === 'project' && !paths.has(path),
    ),
  );
  const winners = new Map<string, string>();
  const unloadable: Array<UnloadableFile> = [];
  const items = [...loaded, ...untrusted].flatMap((resource) => {
    const { path, enabled, metadata } = resource;
    const { source, packageRoot } = metadata;
    const name = resourceName(request, kind, path);
    if (name === undefined) {
      if (enabled) {
        unloadable.push({
          kind,
          path,
          scope: scopeOf(metadata),
          source,
          packageRoot,
        });
      }
      return [];
    }
    let status: InventoryStatus = 'active';
    let shadowedBy: string | undefined;
    if (!enabled) {
      status = 'disabled';
    } else if (untrusted.has(resource)) {
      status = 'untrusted';
    } else if (kind !== 'extension') {
      shadowedBy = winners.get(name);
      if (shadowedBy === undefined) {
        winners.set(name, path);
      } else {
        status = 'shadowed';
      }
    }
    return [
      {
        kind,
        name,
        path,
        scope: scopeOf(metadata),
        source,
        status,
        shadowedBy,
        packageRoot,
      },
    ];
  });
  return { items, unloadable };
}

function scopeOf({
  origin,
  baseDir,
  scope,
}: Resource['metadata']): InventoryScope {
  if (origin === 'package') {
    return 'package';
  }
  return basename(baseDir ?? '') === '.agents' ? 'shared' : scope;
}

function resourceName(
  { cwd, agentDir }: InventoryRequest,
  kind: NamedKind,
  path: string,
): string | undefined {
  switch (kind) {
    case 'extension': {
      const file = basename(path).replace(/\.[jt]s$/, '');
      return file === 'index' ? basename(dirname(path)) : file;
    }
    case 'skill':
      return loadSkills({
        cwd,
        agentDir,
        skillPaths: [path],
        includeDefaults: false,
      }).skills[0]?.name;
    case 'prompt':
      return hasReadableFrontmatter(path) ? basename(path, '.md') : undefined;
    case 'theme':
      return themeName(path);
  }
}

function hasReadableFrontmatter(path: string): boolean {
  try {
    parseFrontmatter(readFileSync(path, 'utf8'));
    return true;
  } catch {
    return false;
  }
}

function themeName(path: string): string | undefined {
  try {
    const { name } = asObject(parseJson(readFileSync(path, 'utf8')));
    return typeof name === 'string' ? name : undefined;
  } catch {
    return undefined;
  }
}

function listSettings(
  { cwd, agentDir, projectTrusted }: InventoryRequest,
  global: Settings,
  project: Settings,
  skipped: Record<Listing['scope'], Set<string>>,
): Array<Listing> {
  const userDeclarations = declarations(global);
  const projectDeclarations = declarations(project);
  const replaced = identities(
    projectTrusted ? projectDeclarations.filter(({ isDelta }) => !isDelta) : [],
  );
  const filterable = identities(userDeclarations);
  return [
    {
      scope: 'user',
      base: agentDir,
      settings: global,
      skipped: skipped.user,
      sources: userDeclarations.flatMap(({ source }) =>
        replaced.has(identity(source)) ? [] : [source],
      ),
    },
    {
      scope: 'project',
      base: join(cwd, '.pi'),
      settings: project,
      skipped: skipped.project,
      sources: projectDeclarations.flatMap(({ source, isDelta }) =>
        isDelta && filterable.has(identity(source)) ? [] : [source],
      ),
    },
  ];
}

const identity = (source: string): string =>
  source.replace(/^(npm:(?:@[^/]+\/)?[^@]+)@.*$/, '$1');

const identities = (declared: Array<Declaration>): Set<string> =>
  new Set(declared.map(({ source }) => identity(source)));

function findDeclared(
  manager: DefaultPackageManager,
  listings: Array<Listing>,
): { packages: Array<InstalledPackage>; missing: Array<MissingSource> } {
  const packages: Array<InstalledPackage> = [];
  const missing: Array<MissingSource> = [];
  for (const { scope, base, settings, sources, skipped } of listings) {
    const settingsFile = join(base, 'settings.json');
    for (const source of sources) {
      const root = manager.getInstalledPath(source, scope);
      if (root === undefined) {
        missing.push({ settingsFile, setting: 'packages', value: source });
      } else {
        packages.push({ source, root, scope });
        if (skipped.has(source)) {
          missing.push({
            settingsFile,
            setting: 'packages',
            value: source,
            installedVersion: readVersion(root) ?? 'unknown',
          });
        }
      }
    }
    for (const [setting] of RESOURCE_KINDS) {
      for (const value of pathEntries(settings, setting)) {
        const path = value.trim();
        if (
          !isBrokenFileUrl(path) &&
          !existsSync(resolveUserPath(base, path))
        ) {
          missing.push({ settingsFile, setting, value });
        }
      }
    }
  }
  return { packages, missing };
}

function declarations(settings: Settings): Array<Declaration> {
  const { packages } = asObject(toJson(settings));
  return Array.isArray(packages)
    ? packages.flatMap((entry) => {
        const { source, autoload } = isObject(entry)
          ? entry
          : { source: entry, autoload: undefined };
        return typeof source === 'string'
          ? [{ source, isDelta: autoload === false }]
          : [];
      })
    : [];
}

function pathEntries(settings: Settings, list: ResourceList): Array<string> {
  const entries = asObject(toJson(settings))[list];
  return Array.isArray(entries)
    ? entries.filter(
        (entry): entry is string =>
          typeof entry === 'string' && !/^[!+-]|^builtin:|[*?]/.test(entry),
      )
    : [];
}
