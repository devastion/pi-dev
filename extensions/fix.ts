import { randomUUID } from 'node:crypto';
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, sep } from 'node:path';
import { checkFile, onePerFile } from './checks/index.ts';
import type { CheckContext } from './checks/index.ts';
import {
  check,
  checkContext,
  classify,
  doctor,
  readInventory,
  UsageError,
} from './commands.ts';
import type { CommandResult, Workbench } from './commands.ts';
import { warning } from './findings.ts';
import type { Finding, Fix } from './findings.ts';
import type { LoadedSetup } from './inventory.ts';
import { readListedPaths } from './listed-paths.ts';
import { agentDir, isWithin } from './paths.ts';
import { findActiveRoots, listPiFiles } from './pi-files.ts';
import type { PiFile } from './pi-files.ts';
import { ownSetup } from './setup-checks.ts';

const ROUNDS = 5;

export type WriteQueue = <T>(
  path: string,
  write: () => Promise<T>,
) => Promise<T>;

export const unqueued: WriteQueue = (_path, write) => write();

export interface FixOptions {
  queue?: WriteQueue;
  confirm?: (planned: Array<Finding>) => Promise<boolean>;
}

interface Targets {
  files: Array<PiFile>;
  context: CheckContext;
}

export interface FixRun {
  fixed: Array<Finding>;
  failures: Array<Finding>;
}

export async function fixPaths(
  bench: Workbench,
  paths: Array<string>,
  options: FixOptions = {},
): Promise<CommandResult> {
  const targets = async (): Promise<Targets> => {
    const files = classify(bench.cwd, paths, readListedPaths(bench.cwd));
    const installed = files.find(({ path }) => isInstalled(path));
    if (installed) {
      throw new UsageError(
        `${installed.path} is inside an installed package, so an update would undo the change. Fix it in the package's own repository, or tell its author`,
      );
    }
    return { files, context: checkContext(bench) };
  };
  const run = await applyFixes(targets, options);
  return run ? withRun(await check(bench, paths), run) : DECLINED;
}

export async function fixSetup(
  bench: Workbench,
  { load, user }: { load: boolean; user: boolean },
  options: FixOptions = {},
): Promise<CommandResult> {
  let inventory: Promise<LoadedSetup> | undefined;
  const cached: Workbench = {
    ...bench,
    inventory: () => (inventory ??= bench.inventory()),
  };
  const targets = async (): Promise<Targets> => {
    inventory = undefined;
    const files = await setupFiles(cached);
    const isUsersOwn = usersOwn(bench.cwd);
    return {
      files: user ? files : files.filter(({ path }) => !isUsersOwn(path)),
      context: checkContext(bench),
    };
  };
  const run = await applyFixes(targets, options);
  if (!run) {
    return DECLINED;
  }
  const result = withRun(await doctor(cached, { load }), run);
  const skipped = user ? [] : await skippedUserFiles(cached);
  return skipped.length === 0
    ? result
    : {
        ...result,
        text: [
          result.text,
          `These are your own files, so they were not changed: ${skipped.join(', ')}. To fix them too, run pi-dev doctor --fix --user, or name the file.`,
        ]
          .filter(Boolean)
          .join('\n'),
      };
}

const acceptEvery = (_finding: Finding): boolean => true;

export async function applyFixes(
  findTargets: () => Promise<Targets>,
  { queue = unqueued, confirm }: FixOptions = {},
): Promise<FixRun | undefined> {
  let targets = await findTargets();
  let isAccepted = acceptEvery;
  if (confirm) {
    const planned = targets.files.flatMap((file) =>
      fixable(file, targets.context),
    );
    if (planned.length > 0 && !(await confirm(planned))) {
      return undefined;
    }
    const accepted = new Set(planned.map(identity));
    isAccepted = (finding) => accepted.has(identity(finding));
  }
  const fixed: Array<Finding> = [];
  const failures = new Map<string, Finding>();
  for (let round = 0; round < ROUNDS; round += 1) {
    const { files, context } = targets;
    const changes: Array<Finding> = [];
    for (const file of files) {
      try {
        changes.push(
          ...(await queue(realpathSync(file.path), async () =>
            fixFile(file, context, isAccepted),
          )),
        );
      } catch (error_) {
        const reason =
          error_ instanceof Error ? error_.message : String(error_);
        failures.set(
          file.path,
          warning(
            'fix-failed',
            file.path,
            `the fix could not be applied, so the problem stays: ${reason}. Change the file where it comes from, or make it writable`,
          ),
        );
      }
    }
    if (changes.length === 0) {
      break;
    }
    fixed.push(...changes);
    targets = await findTargets();
  }
  return { fixed, failures: [...failures.values()] };
}

export const describeFixes = (findings: Array<Finding>): string =>
  findings
    .map(({ file, fix }) => `- ${file}: ${fix?.description ?? ''}`)
    .join('\n');

export function writeAtomically(path: string, content: string): void {
  const exists = existsSync(path);
  const target = exists ? realpathSync(path) : path;
  if (exists) {
    accessSync(target, constants.W_OK);
  } else if (lstatSync(path, { throwIfNoEntry: false })) {
    throw new Error(`${path} is a link to a file that does not exist`);
  }
  const mode = exists ? statSync(target).mode & 0o7777 : undefined;
  const temporary = join(
    dirname(target),
    `.${basename(target)}.${randomUUID()}`,
  );
  try {
    writeFileSync(temporary, content, { flag: 'wx', mode });
    if (mode !== undefined) {
      chmodSync(temporary, mode);
    }
    renameSync(temporary, target);
  } finally {
    rmSync(temporary, { force: true });
  }
}

const DECLINED: CommandResult = { text: 'Nothing was changed.' };

function withRun(
  result: CommandResult,
  { fixed, failures }: FixRun,
): CommandResult {
  const report =
    fixed.length > 0 ? `Fixed:\n${describeFixes(fixed)}` : 'Nothing was fixed.';
  return {
    ...result,
    heading: [report, result.heading].filter(Boolean).join('\n\n'),
    findings: [...failures, ...(result.findings ?? [])],
  };
}

function fixable(file: PiFile, context: CheckContext): Array<Finding> {
  return checkFile(file, context).filter(
    (finding) => finding.fix !== undefined && finding.file === file.path,
  );
}

const identity = ({ file, code, fix }: Finding): string =>
  JSON.stringify([file, code, fix?.description]);

function fixFile(
  file: PiFile,
  context: CheckContext,
  isAccepted: (finding: Finding) => boolean,
): Array<Finding> {
  const bytes = readFileSync(file.path);
  const source = bytes.toString('utf8');
  if (!Buffer.from(source).equals(bytes)) {
    return [];
  }
  const { content, applied } = applyWithoutOverlap(
    source,
    fixable(file, context).filter(isAccepted),
  );
  if (content === source) {
    return [];
  }
  writeAtomically(file.path, content);
  return applied;
}

type Edit = Fix['edits'][number];

function applyWithoutOverlap(
  source: string,
  findings: Array<Finding>,
): { content: string; applied: Array<Finding> } {
  const edits: Array<Edit> = [];
  const applied = findings.filter(({ fix }) => {
    const added = (fix?.edits ?? []).filter(
      (edit) => !edits.some((other) => isSameEdit(edit, other)),
    );
    const overlaps = added.some((edit) =>
      edits.some((other) => isOverlapping(edit, other)),
    );
    if (!overlaps) {
      edits.push(...added);
    }
    return !overlaps;
  });
  return {
    content: edits
      .toSorted((a, b) => a.start - b.start)
      .reduceRight(
        (text, { start, end, text: replacement }) =>
          text.slice(0, start) + replacement + text.slice(end),
        source,
      ),
    applied,
  };
}

const isSameEdit = (a: Edit, b: Edit): boolean =>
  a.start === b.start && a.end === b.end && a.text === b.text;

const isOverlapping = (a: Edit, b: Edit): boolean =>
  a.start === b.start || (a.start < b.end && b.start < a.end);

function isInstalled(path: string): boolean {
  const userGit = join(agentDir(), 'git');
  const gitFolders = [
    userGit,
    ...(existsSync(userGit) ? [realpathSync(userGit)] : []),
  ];
  return [path, realpathSync(path)].some((candidate) => {
    const parts = candidate.split(sep);
    return (
      parts.includes('node_modules') ||
      parts.some(
        (part, index) => part === '.pi' && parts[index + 1] === 'git',
      ) ||
      gitFolders.some((folder) => isWithin(folder, candidate))
    );
  });
}

function usersOwn(cwd: string): (path: string) => boolean {
  const folders = [agentDir(), join(homedir(), '.agents')];
  const realFolders = folders.flatMap((folder) =>
    existsSync(folder) ? [realpathSync(folder)] : [],
  );
  const listedByUser = readListedPaths(cwd, false).files;
  const project = realpathSync(cwd);
  return (path) => {
    const real = realpathSync(path);
    return (
      folders.some((folder) => isWithin(folder, path)) ||
      realFolders.some((folder) => isWithin(folder, real)) ||
      (listedByUser.has(real) && !isWithin(project, real))
    );
  };
}

async function setupFiles(bench: Workbench): Promise<Array<PiFile>> {
  const { inventory } = await readInventory(bench);
  const { roots, listed } = ownSetup(findActiveRoots(bench.cwd), inventory);
  return onePerFile([...roots.flatMap(listPiFiles), ...listed]).filter(
    ({ path }) => !isInstalled(path),
  );
}

async function skippedUserFiles(bench: Workbench): Promise<Array<string>> {
  const isUsersOwn = usersOwn(bench.cwd);
  const context = checkContext(bench);
  return (await setupFiles(bench))
    .filter(
      (file) => isUsersOwn(file.path) && fixable(file, context).length > 0,
    )
    .map(({ path }) => path);
}
