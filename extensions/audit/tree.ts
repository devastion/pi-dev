import { readdirSync, realpathSync, statSync } from 'node:fs';
import type { Dirent } from 'node:fs';
import { join, posix } from 'node:path';
import { isWithin } from '../paths.ts';

const MOST_FILES = 50_000;
const MOST_VISITS = 200_000;

export interface PackageTree {
  root: string;
  files: Array<string>;
  leavingLinks: Array<string>;
  isCut: boolean;
}

export function readTree(
  directory: string,
  isSkipped: (path: string) => boolean,
  extraFolders: Array<string> = [],
): PackageTree {
  const root = realpathSync(directory);
  const files = new Set<string>();
  const leavingLinks = new Set<string>();
  let isCut = false;
  let visits = 0;

  const add = (path: string): void => {
    if (files.size < MOST_FILES) {
      files.add(path);
    } else {
      isCut = true;
    }
  };
  const visit = (
    path: string,
    entry: Dirent | undefined,
    above: Set<string>,
  ): void => {
    visits += 1;
    if (visits > MOST_VISITS) {
      isCut = true;
      return;
    }
    const absolute = join(root, path);
    const isLink = entry?.isSymbolicLink() ?? false;
    const target = isLink ? realTarget(absolute) : absolute;
    if (target === undefined) {
      return;
    }
    if (!isWithin(root, target)) {
      leavingLinks.add(path);
      return;
    }
    const stats = statSync(target, { throwIfNoEntry: false });
    if (stats?.isFile()) {
      add(path);
    } else if (stats?.isDirectory() && !above.has(target) && !isCut) {
      walk(path, new Set([...above, target]));
    }
  };
  const walk = (folder: string, above: Set<string>): void => {
    for (const entry of readdirSync(join(root, folder), {
      withFileTypes: true,
    })) {
      const path = posix.join(folder, entry.name);
      if (!isSkipped(path)) {
        visit(path, entry, above);
      }
    }
  };

  walk('', new Set([root]));
  for (const folder of extraFolders) {
    const target = realTarget(join(root, folder));
    if (target !== undefined && isWithin(root, target)) {
      visit(folder, undefined, new Set([root]));
    }
  }
  return {
    root,
    files: [...files].toSorted(),
    leavingLinks: [...leavingLinks].toSorted(),
    isCut,
  };
}

function realTarget(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}
