import { existsSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { tokenize } from './javascript-tokens.ts';
import type { ListedPaths } from './listed-paths.ts';
import { readIfReadable, rootExtensionEntries } from './pi-files.ts';
import type { PiFile, PiRoot } from './pi-files.ts';

export interface ExtensionImports {
  extension: PiFile;
  path: string;
  files: Set<string>;
}

const SCRIPT = /\.[cm]?[jt]s$/;

export function extensionImports(
  roots: Array<PiRoot>,
  listed?: ListedPaths,
): Array<ExtensionImports> {
  const extensions: Array<PiFile> = [
    ...roots.flatMap((root) =>
      rootExtensionEntries(root).map((path) => ({
        kind: 'extension' as const,
        path,
        root,
      })),
    ),
    ...[...(listed?.entries ?? [])].flatMap(
      (path) => listed?.files.get(path) ?? [],
    ),
  ];
  const imports = new Map<string, ExtensionImports>();
  for (const extension of extensions) {
    if (!isFile(extension.path)) {
      continue;
    }
    const path = realpathSync(extension.path);
    if (!imports.has(path)) {
      imports.set(path, { extension, path, files: importClosure(path) });
    }
  }
  return [...imports.values()];
}

export function importersOfHelper(
  path: string,
  roots: Array<PiRoot>,
  listed: ListedPaths,
): Array<PiFile> {
  const helper = realpathSync(path);
  const imports = extensionImports(roots, listed);
  return imports.some((candidate) => candidate.path === helper)
    ? []
    : imports
        .filter(({ files }) => files.has(helper))
        .map(({ extension }) => extension);
}

function importClosure(entry: string): Set<string> {
  const files = new Set([entry]);
  for (const file of files) {
    if (!SCRIPT.test(file)) {
      continue;
    }
    const source = readIfReadable(file)?.toString() ?? '';
    for (const specifier of importSpecifiers(source)) {
      const target = resolveImport(file, specifier);
      if (target) {
        files.add(realpathSync(target));
      }
    }
  }
  return files;
}

function resolveImport(
  importer: string,
  specifier: string,
): string | undefined {
  if (!/^\.\.?(?:\/|$)/.test(specifier)) {
    return undefined;
  }
  const from = dirname(importer);
  const target = resolve(from, specifier);
  if (relative(from, target).split(sep).includes('node_modules')) {
    return undefined;
  }
  return [
    target,
    ...(target.endsWith('.js') ? [`${target.slice(0, -3)}.ts`] : []),
    `${target}.ts`,
    `${target}.js`,
    join(target, 'index.ts'),
    join(target, 'index.js'),
  ].find(isFile);
}

const isFile = (path: string): boolean =>
  existsSync(path) && statSync(path).isFile();

function importSpecifiers(source: string): Array<string> {
  const tokens = tokenize(source);
  const text = (index: number): string | undefined => {
    const token = tokens[index];
    return token?.kind === 'string' ? undefined : token?.text;
  };
  const isKeyword = (index: number, keyword: string): boolean =>
    text(index) === keyword && text(index - 1) !== '.';
  return tokens.flatMap(({ kind, text: specifier }, index) => {
    const isImport =
      kind === 'string' &&
      (isKeyword(index - 1, 'from') ||
        isKeyword(index - 1, 'import') ||
        (text(index - 1) === '(' &&
          isKeyword(index - 2, 'import') &&
          [')', ','].includes(text(index + 1) ?? '')));
    return isImport ? [specifier] : [];
  });
}
