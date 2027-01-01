import { existsSync, realpathSync } from 'node:fs';
import { dirname } from 'node:path';
import { changesBetween, compareVersions, parseVersion } from './changelog.ts';
import { findAgentRunner } from './checks/agent.ts';
import { checkFiles } from './checks/index.ts';
import type { CheckContext } from './checks/index.ts';
import { describeSetup } from './describe-setup.ts';
import { error } from './findings.ts';
import type { Finding } from './findings.ts';
import { importersOfHelper } from './import-graph.ts';
import type { LoadedSetup } from './inventory.ts';
import { loadedEntries, readListedPaths } from './listed-paths.ts';
import type { ListedPaths } from './listed-paths.ts';
import { agentDir, isWithin, resolveUserPath } from './paths.ts';
import {
  classifyPiFile,
  extensionEntries,
  findActiveRoots,
  findPiRoots,
  listPiFiles,
} from './pi-files.ts';
import type { PiFile, PiRoot } from './pi-files.ts';
import { loadCheck } from './runtime/load-check.ts';
import type { LoadReport } from './runtime/load-check.ts';
import type { PiTypes } from './runtime/pi-types.ts';
import type { RunningPi } from './runtime/running-pi.ts';
import {
  checkSetup,
  listedExtensions,
  skippedExtensions,
  withoutCredentials,
} from './setup-checks.ts';
import type { ExtensionCandidate } from './setup-checks.ts';

export class UsageError extends Error {}

export interface CommandResult {
  heading?: string | undefined;
  findings?: Array<Finding> | undefined;
  text?: string | undefined;
  failed?: boolean;
}

export interface Workbench {
  cwd: string;
  pi: RunningPi;
  types: PiTypes | undefined;
  isProjectTrusted?: boolean | undefined;
  inventory: () => Promise<LoadedSetup>;
  failedDownload?: Finding;
  askToRun?: (dir: string) => Promise<boolean>;
  signal?: AbortSignal | undefined;
}

export function checkContext({
  cwd,
  pi,
  types,
  signal,
}: Workbench): CheckContext {
  return {
    packageDir: pi.packageDir,
    types,
    runner: findAgentRunner(cwd),
    listed: readListedPaths(cwd),
    signal,
  };
}

export function setup({ cwd, pi, types, isProjectTrusted }: Workbench): string {
  return describeSetup({
    ...pi,
    typesDir: types?.piDir,
    roots: findActiveRoots(cwd),
    isProjectTrusted,
  });
}

export async function check(
  bench: Workbench,
  paths: Array<string>,
): Promise<CommandResult> {
  return {
    findings: [
      ...downloadFindings(bench),
      ...(await checkFiles(
        classify(bench.cwd, paths, readListedPaths(bench.cwd)),
        checkContext(bench),
      )),
    ],
  };
}

export async function load(
  bench: Omit<Workbench, 'inventory'>,
  paths: Array<string>,
): Promise<CommandResult> {
  return loadEntries(bench, await extensionsToRun(bench, paths, 'load'));
}

const RUNNING = { load: 'Loading', trace: 'Tracing' };

export async function extensionsToRun(
  bench: Pick<Workbench, 'cwd' | 'askToRun'>,
  paths: Array<string>,
  command: keyof typeof RUNNING,
): Promise<Array<string>> {
  const listed = readListedPaths(bench.cwd);
  const isLoose = (path: string): boolean =>
    /\.[cm]?[jt]s$/.test(path) && filesAt(bench.cwd, path, listed).length === 0;
  const named = namedPaths(bench.cwd, paths);
  const loose = named.filter(isLoose);
  const files = classifyPaths(
    bench.cwd,
    named.filter((path) => !isLoose(path)),
    listed,
  );
  const entries = [...new Set([...entriesOf(files, listed), ...loose])];
  if (entries.length === 0) {
    throw new UsageError('No extension entry found to load.');
  }
  for (const dir of new Set([
    ...files.map(({ root }) => root.dir),
    ...loose.map((path) => dirname(path)),
  ])) {
    if (bench.askToRun && !(await bench.askToRun(dir))) {
      throw new UsageError(
        `${RUNNING[command]} runs the code of the extensions, and the user has not allowed that for ${dir}. They can with /trust, or start it themselves with /pi-dev ${command}.`,
      );
    }
  }
  return entries;
}

export async function doctor(
  bench: Workbench,
  options: { load: boolean },
): Promise<CommandResult> {
  const roots = findActiveRoots(bench.cwd);
  const { inventory, failures } = await readInventory(bench);
  const findings = [
    ...downloadFindings(bench),
    ...failures,
    ...(await checkSetup(roots, inventory, checkContext(bench))),
  ];
  const loaded = options.load
    ? await loadSetup(bench, roots, inventory)
    : undefined;
  return {
    ...loaded,
    heading: [
      setup(bench),
      ...inventory.items.flatMap(({ kind, status, scope, path }) =>
        kind === 'instructions' && status === 'active'
          ? [`${scope} instructions: ${path}`]
          : [],
      ),
    ].join('\n'),
    findings: [...findings, ...(loaded?.findings ?? [])],
  };
}

export function changelog(
  { version, packageDir }: RunningPi,
  fromVersion: string,
  toVersion = version,
): CommandResult {
  const from = parseVersion(fromVersion);
  const to = parseVersion(toVersion);
  if (!from || !to) {
    throw new UsageError(
      'changelog needs full versions, such as 1.11.0, to start from and to end at',
    );
  }
  if (compareVersions(to, version) > 0) {
    throw new UsageError(
      `The changelog of pi ${version} does not cover ${to}. Use the pi of that version.`,
    );
  }
  return {
    text:
      changesBetween(packageDir, from, to) ||
      'No changes that affect existing files.',
  };
}

export function entriesOf(
  files: Array<PiFile>,
  listed?: ListedPaths,
): Array<string> {
  return [...new Set(files.flatMap((file) => loadedEntries(file, listed)))];
}

export async function readInventory({
  cwd,
  inventory,
}: Workbench): Promise<{ inventory: LoadedSetup; failures: Array<Finding> }> {
  try {
    return { inventory: await inventory(), failures: [] };
  } catch (error_) {
    const reason = error_ instanceof Error ? error_.message : String(error_);
    return {
      inventory: { items: [], missing: [], packages: [], unloadable: [] },
      failures: [
        error(
          'inventory-failed',
          cwd,
          `pi could not list what it loads here, so instruction files, packages and settings entries were not checked: ${withoutCredentials(reason)}`,
        ),
      ],
    };
  }
}

async function loadSetup(
  bench: Workbench,
  roots: Array<PiRoot>,
  inventory: LoadedSetup,
): Promise<CommandResult> {
  const candidates = onePerRealFile([
    ...rootExtensions(roots),
    ...listedExtensions(inventory),
  ]);
  const entries: Array<string> = [];
  for (const { file, projectDir } of candidates) {
    if (
      projectDir === undefined ||
      (await mayRunProjectCode(bench, projectDir))
    ) {
      entries.push(file);
    }
  }
  const loaded = entries.length > 0 ? await loadEntries(bench, entries) : {};
  return {
    ...loaded,
    findings: [
      ...skippedExtensions(bench.cwd, candidates.length - entries.length),
      ...(loaded.findings ?? []),
    ],
  };
}

function rootExtensions(roots: Array<PiRoot>): Array<ExtensionCandidate> {
  return roots
    .flatMap(listPiFiles)
    .filter(({ kind }) => kind === 'extension')
    .flatMap((file) =>
      extensionEntries(file).map((entry) => ({
        file: entry,
        projectDir: isInUserFolder(file.root.dir) ? undefined : file.root.dir,
      })),
    );
}

function isInUserFolder(dir: string): boolean {
  const user = agentDir();
  return existsSync(user) && isWithin(realpathSync(user), realpathSync(dir));
}

function onePerRealFile(
  candidates: Array<ExtensionCandidate>,
): Array<ExtensionCandidate> {
  const byRealPath = new Map<string, ExtensionCandidate>();
  for (const candidate of candidates) {
    const realPath = realpathSync(candidate.file);
    if (!byRealPath.has(realPath)) {
      byRealPath.set(realPath, candidate);
    }
  }
  return [...byRealPath.values()];
}

async function mayRunProjectCode(
  { askToRun, isProjectTrusted }: Workbench,
  dir: string,
): Promise<boolean> {
  return askToRun ? askToRun(dir) : isProjectTrusted === true;
}

async function loadEntries(
  { pi, signal }: Pick<Workbench, 'pi' | 'signal'>,
  entries: Array<string>,
): Promise<CommandResult> {
  const report = await loadCheck(entries, pi.launcher, { signal });
  return report.findings.length > 0
    ? { findings: report.findings }
    : { text: describeLoaded(entries, report) };
}

export function describeLoaded(
  entries: Array<string>,
  { tools, commands }: LoadReport,
): string {
  return `Loaded ${String(entries.length)} extension(s). Tools: ${tools.join(', ') || 'none'}. Commands: ${commands.join(', ') || 'none'}.`;
}

function downloadFindings({ failedDownload }: Workbench): Array<Finding> {
  return failedDownload ? [failedDownload] : [];
}

export const classify = (
  cwd: string,
  given: Array<string>,
  listed: ListedPaths,
): Array<PiFile> => classifyPaths(cwd, namedPaths(cwd, given), listed);

function classifyPaths(
  cwd: string,
  paths: Array<string>,
  listed: ListedPaths,
): Array<PiFile> {
  const files = paths.flatMap((path) => {
    const found = filesAt(cwd, path, listed);
    if (found.length === 0) {
      throw new UsageError(
        `${path} has no checks. They cover extensions and the files they import, skills, prompts, agents, themes, JSON config and package.json in pi's user folder, .pi/, .agents/, a pi package or a path that settings list, and instruction files such as AGENTS.md`,
      );
    }
    return found;
  });
  return [...new Map(files.map((file) => [file.path, file])).values()];
}

function namedPaths(cwd: string, given: Array<string>): Array<string> {
  if (given.length === 0) {
    throw new UsageError('This command needs at least one file');
  }
  return given.map((name) => {
    const path = resolveUserPath(cwd, name);
    if (!existsSync(path)) {
      throw new UsageError(`${name} does not exist`);
    }
    return path;
  });
}

function filesAt(
  cwd: string,
  path: string,
  listed: ListedPaths,
): Array<PiFile> {
  const file = classifyPiFile(path) ?? listed.files.get(realpathSync(path));
  if (!file || file.kind === 'extension') {
    const importers = importersOfHelper(
      path,
      [...findPiRoots(dirname(path)), ...findActiveRoots(cwd)],
      listed,
    );
    if (importers.length > 0) {
      return importers;
    }
  }
  return file ? [file] : [];
}
