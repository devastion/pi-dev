import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { extensionImports } from '../import-graph.ts';
import type { ExtensionImports } from '../import-graph.ts';
import { readListedPaths } from '../listed-paths.ts';
import type { ListedPaths } from '../listed-paths.ts';
import {
  findActiveRoots,
  findInstructionFiles,
  findPiRoots,
  listFiles,
  listPiFiles,
  readIfReadable,
} from '../pi-files.ts';
import type { PiFile, PiRoot } from '../pi-files.ts';

export interface SnapshotScope {
  cwd: string;
  isProjectTrusted: boolean;
}

export interface Snapshot {
  roots: Array<PiRoot>;
  piFiles: Map<string, PiFile>;
  extensions: Array<ExtensionImports>;
  hashes: Map<string, string>;
  skillFolders: Map<string, Array<string>>;
}

export interface Changes {
  paths: Array<string>;
  files: Array<PiFile>;
  extensions: Array<PiFile>;
}

export interface RunActivity {
  written: Set<string>;
  ranShell: boolean;
}

export function takeSnapshot({
  cwd,
  isProjectTrusted,
}: SnapshotScope): Snapshot {
  return snapshotOf(
    watchedRoots(findActiveRoots(cwd)),
    readListedPaths(cwd, isProjectTrusted),
    findInstructionFiles(cwd, isProjectTrusted),
  );
}

export function changesSince(
  before: Snapshot,
  { cwd, isProjectTrusted }: SnapshotScope,
  { written, ranShell }: RunActivity,
): { current: Snapshot; changes: Changes } {
  const current = snapshotOf(
    watchedRoots([...before.roots, ...findActiveRoots(cwd)]),
    readListedPaths(cwd, isProjectTrusted),
    findInstructionFiles(cwd, isProjectTrusted),
  );
  const targets = new Set(
    [...written].flatMap((path) =>
      existsSync(path) ? [realpathSync(path)] : [],
    ),
  );
  const writtenRoots = watchedRoots(
    [...written, ...targets].flatMap((path) => findPiRoots(dirname(path))),
  ).filter(({ dir }) => !current.roots.some((root) => root.dir === dir));
  const changed = [
    ...[...before.hashes.keys(), ...current.hashes.keys()].filter(
      (path) => before.hashes.get(path) !== current.hashes.get(path),
    ),
    ...skillsThatLostFiles(before),
  ];
  const isSavedByPi = (path: string): boolean =>
    !ranShell &&
    (current.piFiles.get(path) ?? before.piFiles.get(path))?.kind ===
      'settings';
  return {
    current,
    changes: affectedBy(
      [
        ...new Set([
          ...changed.filter((path) => !isSavedByPi(path)),
          ...targets,
        ]),
      ],
      before,
      [current, snapshotOf(writtenRoots)],
    ),
  };
}

export function contentHash(path: string): string | undefined {
  const content = readIfReadable(path);
  return content && createHash('sha1').update(content).digest('hex');
}

function skillsThatLostFiles({ skillFolders }: Snapshot): Array<string> {
  return [...skillFolders].flatMap(([skill, files]) =>
    files.every((path) => existsSync(path)) ? [] : [skill],
  );
}

function watchedRoots(roots: Array<PiRoot>): Array<PiRoot> {
  return [
    ...new Map(
      roots.flatMap((root) =>
        root.scope === 'shared' ? [] : [[root.dir, root]],
      ),
    ).values(),
  ];
}

function snapshotOf(
  roots: Array<PiRoot>,
  listed?: ListedPaths,
  instructions: Array<PiFile> = [],
): Snapshot {
  const piFiles = new Map(
    [
      ...(listed?.files.values() ?? []),
      ...instructions,
      ...roots.flatMap(listPiFiles),
    ].map((file) => [realpathSync(file.path), file]),
  );
  const extensions = extensionImports(roots, listed);
  const paths = new Set([
    ...piFiles.keys(),
    ...extensions.flatMap(({ files }) => [...files]),
  ]);
  const hashes = new Map(
    [...paths].flatMap((path) => {
      const hash = contentHash(path);
      return hash ? [[path, hash]] : [];
    }),
  );
  const skillFolders = new Map(
    [...piFiles].flatMap(([path, file]) =>
      file.kind === 'skill' && basename(file.path) === 'SKILL.md'
        ? [[path, listFiles(dirname(file.path))]]
        : [],
    ),
  );
  return { roots, piFiles, extensions, hashes, skillFolders };
}

function affectedBy(
  paths: Array<string>,
  before: Snapshot,
  now: Array<Snapshot>,
): Changes {
  const current = now.flatMap((snapshot) => snapshot.extensions);
  const imports = [...before.extensions, ...current];
  const entries = new Map(
    current.map(({ path, extension }) => [path, extension]),
  );
  const piFiles = new Map(now.flatMap((snapshot) => [...snapshot.piFiles]));
  const files = new Map<string, PiFile>();
  const extensions = new Map<string, PiFile>();
  for (const path of paths) {
    const importers = imports.filter(
      (candidate) => candidate.path !== path && candidate.files.has(path),
    );
    for (const { path: importer } of [...importers, { path }]) {
      const entry = entries.get(importer);
      if (entry) {
        extensions.set(importer, entry);
      }
    }
    const file = piFiles.get(path);
    const isHelper =
      importers.length > 0 &&
      !entries.has(path) &&
      (!file || file.kind === 'extension');
    if (file && !isHelper) {
      files.set(path, file);
      if (file.kind === 'extension' && !entries.has(path)) {
        extensions.set(path, file);
      }
    }
  }
  return {
    paths,
    files: [...files.values()],
    extensions: [...extensions.values()],
  };
}
