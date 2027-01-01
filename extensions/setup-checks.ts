import { existsSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { checkFile, checkRoots } from './checks/index.ts';
import type { CheckContext } from './checks/index.ts';
import { error, warning } from './findings.ts';
import type { Finding } from './findings.ts';
import { isLocalSource } from './inventory.ts';
import { enclosingProject, listedScope } from './listed-paths.ts';
import type {
  InventoryItem,
  LoadedSetup,
  MissingSource,
  UnloadableFile,
} from './inventory.ts';
import { agentDir } from './paths.ts';
import {
  instructionFile,
  instructionFilesBeside,
  listPiFiles,
} from './pi-files.ts';
import type { PiFile, PiRoot, ResourceKind } from './pi-files.ts';

export interface ExtensionCandidate {
  file: string;
  projectDir?: string | undefined;
}

export function ownSetup(
  roots: Array<PiRoot>,
  { items, packages, unloadable }: LoadedSetup,
): { roots: Array<PiRoot>; listed: Array<PiFile> } {
  const own = packages.filter(({ source }) => isLocalSource(source));
  const ownRoots = onePerFolder([
    ...roots,
    ...own.flatMap(({ root }): Array<PiRoot> =>
      statSync(root).isDirectory() ? [{ scope: 'package', dir: root }] : [],
    ),
  ]);
  const listed = [
    ...items.filter(({ status }) => status !== 'disabled'),
    ...unloadable,
  ].flatMap(ownFile);
  return {
    roots: ownRoots,
    listed: [...listed, ...items.flatMap(instructionsOf)],
  };
}

export async function checkSetup(
  roots: Array<PiRoot>,
  inventory: LoadedSetup,
  context: CheckContext,
): Promise<Array<Finding>> {
  const { missing, packages } = inventory;
  const own = ownSetup(roots, inventory);
  const ownFindings = await checkRoots(own.roots, context, own.listed);
  const installed = new Set(
    packages.flatMap(({ source, root }) =>
      isLocalSource(source) ? [] : [root],
    ),
  );
  return [
    ...missing.map(missingFinding),
    ...ownFindings,
    ...[...installed].flatMap((root) => installedFindings(root, context)),
  ];
}

export function listedExtensions({
  items,
  packages,
}: LoadedSetup): Array<ExtensionCandidate> {
  const projectSources = new Set(
    packages.flatMap(({ source, scope }) =>
      scope === 'project' ? [source] : [],
    ),
  );
  return items.flatMap(({ kind, path, scope, source, status }) => {
    const file = extensionFile(path);
    if (
      kind !== 'extension' ||
      !isLocalSource(source) ||
      (status !== 'active' && status !== 'untrusted') ||
      file === undefined
    ) {
      return [];
    }
    const isOfProject =
      status === 'untrusted' ||
      scope === 'project' ||
      projectSources.has(source);
    return [{ file, projectDir: isOfProject ? dirname(file) : undefined }];
  });
}

export function skippedExtensions(cwd: string, count: number): Array<Finding> {
  return count === 0
    ? []
    : [
        warning(
          'untrusted-extensions-skipped',
          cwd,
          `${String(count)} extension(s) were not started, because this project brings them in and is not trusted. Trust it with /trust in pi, or pass --approve to pi-dev, then test again`,
        ),
      ];
}

export const withoutCredentials = (text: string): string =>
  text
    .replaceAll(/\/\/[^/?#\s]*@/g, '//')
    .replaceAll(/\b(git:|github:)[^/@:\s]*:[^/@\s]*@/g, '$1');

export function missingFinding({
  settingsFile,
  setting,
  value,
  installedVersion,
}: MissingSource): Finding {
  const shown = withoutCredentials(value);
  if (installedVersion !== undefined) {
    const local = dirname(settingsFile) === agentDir() ? '' : ' -l';
    return warning(
      'package-version-mismatch',
      settingsFile,
      `package ${shown} does not match the installed version ${installedVersion}, so pi loads nothing from it unless it can install the right one when it starts; run "pi install ${shown}${local}"`,
    );
  }
  return setting === 'packages' && !isLocalSource(value)
    ? warning(
        'package-not-installed',
        settingsFile,
        `package ${shown} is not installed, so pi has none of its resources until an install succeeds; run "pi update --extensions"`,
      )
    : error(
        'settings-missing-path',
        settingsFile,
        `${setting} lists missing path ${shown}; pi skips it without a message. Fix the path or remove the entry`,
      );
}

function instructionsOf({ kind, path, status }: InventoryItem): Array<PiFile> {
  return kind === 'instructions' && status !== 'shadowed'
    ? instructionFilesBeside(path).map(instructionFile)
    : [];
}

function installedFindings(
  root: string,
  context: CheckContext,
): Array<Finding> {
  const errors = listPiFiles({ scope: 'package', dir: root })
    .flatMap((file) => checkFile(file, context))
    .filter(
      ({ severity, code }) =>
        severity === 'error' && code !== 'extension-no-entry',
    );
  const [first] = errors;
  return first
    ? [
        warning(
          'package-problems',
          root,
          `${String(errors.length)} error${errors.length === 1 ? '' : 's'} inside this installed package, such as ${relative(root, first.file)}: ${first.message}. Pi may not load all of it; update it or tell its author`,
        ),
      ]
    : [];
}

function ownFile({
  kind,
  path,
  scope,
  source,
  packageRoot,
}: UnloadableFile): Array<PiFile> {
  if (!isResourceKind(kind) || !isLocalSource(source)) {
    return [];
  }
  const file = kind === 'extension' ? extensionFile(path) : path;
  return file === undefined
    ? []
    : [
        {
          kind,
          path: file,
          root: {
            scope:
              packageRoot === undefined ? listedScope(kind, scope) : 'package',
            dir: packageRoot ?? enclosingProject(file),
          },
        },
      ];
}

function isResourceKind(
  kind: UnloadableFile['kind'],
): kind is Exclude<ResourceKind, 'agent'> {
  return ['extension', 'skill', 'prompt', 'theme'].includes(kind);
}

function extensionFile(path: string): string | undefined {
  if (!existsSync(path) || !statSync(path).isDirectory()) {
    return path;
  }
  return [join(path, 'index.ts'), join(path, 'index.js')].find((index) =>
    existsSync(index),
  );
}

function onePerFolder(roots: Array<PiRoot>): Array<PiRoot> {
  const byRealPath = new Map<string, PiRoot>();
  for (const root of roots) {
    const realPath = realpathSync(root.dir);
    if (!byRealPath.has(realPath)) {
      byRealPath.set(realPath, root);
    }
  }
  return [...byRealPath.values()];
}
