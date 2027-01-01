import { posix } from 'node:path';
import { matches } from './patterns.ts';
import type { PackageManifest, ResourceList } from '../manifest.ts';

export type Resources = Record<ResourceList | 'agents', Array<string>>;

export interface PiResources {
  resources: Resources;
  missing: Array<string>;
  missingNested: Array<string>;
}

export interface ImportTarget {
  path: string;
  files: Array<string>;
}

type ReadExtensionEntries = (folder: string) => Array<string>;

const LISTS: Array<ResourceList> = [
  'extensions',
  'skills',
  'prompts',
  'themes',
];
const IMPORT_ENDINGS = [
  '',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.jsx',
  '.json',
];
const FILE_TYPES: Record<ResourceList, RegExp> = {
  extensions: /\.[jt]s$/,
  skills: /\.md$/,
  prompts: /\.md$/,
  themes: /\.json$/,
};

export function declaredResources(
  manifest: PackageManifest | undefined,
): Partial<Record<ResourceList, Array<string>>> {
  return Object.fromEntries(
    LISTS.flatMap((list) => {
      const entries = manifest?.resources[list];
      return entries && !manifest.invalidLists.includes(list)
        ? [[list, entries]]
        : [];
    }),
  );
}

export function piResources(
  manifest: PackageManifest | undefined,
  files: Array<string>,
  entriesOfFolder: ReadExtensionEntries,
): PiResources {
  const tree = packageIndex(files, entriesOfFolder);
  const declared = declaredResources(manifest);
  const isExplicit = Object.keys(declared).length > 0;
  const missing: Array<string> = [];
  const load = (list: ResourceList): Array<string> => {
    if (!isExplicit) {
      return tree.isFolder(list) ? tree.collect(list, list) : [];
    }
    const entries = declared[list] ?? [];
    const found = entries
      .filter((entry) => !/^[!+-]/.test(entry))
      .flatMap((entry) => {
        const matches = tree.match(entry);
        if (matches.length === 0) {
          missing.push(entry);
        }
        return matches.flatMap((path) => tree.collect(path, list));
      });
    return applyOverrides(found, entries);
  };
  return {
    resources: {
      extensions: load('extensions'),
      skills: load('skills'),
      prompts: load('prompts'),
      themes: load('themes'),
      agents: (manifest?.agents ?? [])
        .flatMap((entry) => tree.matchOrNote(entry))
        .flatMap((path) => tree.collect(path, 'prompts')),
    },
    missing,
    missingNested: [...tree.missingNested],
  };
}

export function outsideReason(path: string): string | undefined {
  if (/^(file:|\/|\.\.(\/|$))/.test(path)) {
    return 'leads out of the package, for example to a dependency';
  }
  return path.split('/').includes('node_modules')
    ? 'comes from a dependency'
    : undefined;
}

export function importTarget(
  importer: string,
  specifier: string,
  files: Set<string>,
): ImportTarget | undefined {
  if (/^(file:|\/)/.test(specifier)) {
    return { path: specifier, files: [] };
  }
  if (!/^\.\.?(\/|$)/.test(specifier)) {
    return undefined;
  }
  const path = posix.join(posix.dirname(importer), specifier);
  const asTypeScript = path.replace(/\.([cm]?)js(x?)$/, '.$1ts$2');
  const candidates = [
    asTypeScript,
    ...IMPORT_ENDINGS.flatMap((ending) => [
      `${path}${ending}`,
      posix.join(path, `index${ending}`),
    ]),
  ];
  return {
    path,
    files: [...new Set(candidates)].filter((candidate) => files.has(candidate)),
  };
}

export function hasExtensionIndex(files: Array<string>): boolean {
  return files.includes('index.ts') || files.includes('index.js');
}

function packageIndex(
  files: Array<string>,
  entriesOfFolder: ReadExtensionEntries,
) {
  const all = new Set(files);
  const folders = new Set(files.flatMap(parentFolders));
  const isFolder = (path: string): boolean => path === '' || folders.has(path);
  const children = new Map<string, Array<string>>();
  for (const path of [...folders, ...files]) {
    const parent = posix.dirname(path);
    const siblings = children.get(parent) ?? [];
    siblings.push(path);
    children.set(parent, siblings);
  }
  const missingNested = new Set<string>();
  const exists = (path: string): boolean => all.has(path) || isFolder(path);
  const childrenOf = (folder: string): Array<string> =>
    (children.get(folder || '.') ?? []).filter(
      (path) => !isHidden(posix.basename(path)),
    );
  const extensionIndex = (folder: string): Array<string> | undefined => {
    const named = entriesOfFolder(folder).map((entry) =>
      inside(posix.isAbsolute(entry) ? entry : posix.join(folder, entry)),
    );
    for (const path of named.filter((entry) => !exists(entry))) {
      missingNested.add(path);
    }
    const listed = named.filter(exists);
    if (listed.length > 0) {
      return listed;
    }
    const index = ['index.ts', 'index.js']
      .map((name) => posix.join(folder, name))
      .find((path) => all.has(path));
    return index ? [index] : undefined;
  };
  const extensions = (folder: string): Array<string> =>
    extensionIndex(folder) ??
    childrenOf(folder).flatMap((path) => {
      if (isFolder(path)) {
        return extensionIndex(path) ?? [];
      }
      return FILE_TYPES.extensions.test(path) ? [path] : [];
    });
  const skills = (folder: string, isTop: boolean): Array<string> => {
    const skill = posix.join(folder, 'SKILL.md');
    if (all.has(skill)) {
      return [skill];
    }
    return childrenOf(folder).flatMap((path) => {
      if (isFolder(path)) {
        return skills(path, false);
      }
      return isTop && path.endsWith('.md') ? [path] : [];
    });
  };
  const every = (folder: string, type: RegExp): Array<string> =>
    childrenOf(folder).flatMap((path) => {
      if (isFolder(path)) {
        return every(path, type);
      }
      return type.test(path) ? [path] : [];
    });
  const match = (entry: string): Array<string> => {
    const path = inside(entry);
    if (!/[*?]/.test(entry)) {
      return exists(path) ? [path] : [];
    }
    return [...folders, ...files].filter(
      (candidate) =>
        matches(candidate, path) &&
        !candidate.split('/').some((part) => part.startsWith('.')),
    );
  };
  return {
    isFolder,
    missingNested,
    match,
    matchOrNote: (entry: string): Array<string> => {
      const found = match(entry);
      if (found.length === 0) {
        missingNested.add(inside(entry));
      }
      return found;
    },
    collect: (path: string, list: ResourceList): Array<string> => {
      if (all.has(path)) {
        return [path];
      }
      if (list === 'extensions') {
        return extensions(path);
      }
      return list === 'skills'
        ? skills(path, true)
        : every(path, FILE_TYPES[list]);
    },
  };
}

const patternNames = (path: string): Array<string> =>
  path.endsWith('/SKILL.md') ? [path, posix.dirname(path)] : [path];

const isListed = (path: string, list: Array<string>): boolean =>
  patternNames(path).some((name) => list.includes(name));

function applyOverrides(
  found: Array<string>,
  entries: Array<string>,
): Array<string> {
  const marked = (mark: string): Array<string> =>
    entries.flatMap((entry) =>
      entry.startsWith(mark) ? [inside(entry.slice(1))] : [],
    );
  const excluded = marked('!');
  const added = marked('+');
  const removed = marked('-');
  const isExcluded = (path: string): boolean =>
    patternNames(path).some((name) =>
      excluded.some(
        (pattern) =>
          matches(name, pattern) || matches(posix.basename(name), pattern),
      ),
    );
  return [...new Set(found)].filter(
    (path) =>
      (!isExcluded(path) || isListed(path, added)) && !isListed(path, removed),
  );
}

const inside = (path: string): string => {
  const normal = posix.normalize(path).replace(/\/$/, '');
  return normal === '.' ? '' : normal;
};

const isHidden = (name: string): boolean =>
  name.startsWith('.') || name === 'node_modules';

function parentFolders(file: string): Array<string> {
  const parent = posix.dirname(file);
  return parent === '.' ? [] : [...parentFolders(parent), parent];
}
