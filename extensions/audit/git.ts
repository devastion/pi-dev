import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { lastLines, runTool, TOOL_LIMITS } from '../package-archive.ts';
import type { GitSource } from './source.ts';
import { clean } from './text.ts';

const HARDENED = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'protocol.ext.allow=never',
];
const SHORT_HASH = /^[0-9a-f]{7,39}$/i;
const WHOLE_HISTORY = 2_147_483_647;
const NO_ATTRIBUTE_PROGRAMS = '* -filter -ident -text -working-tree-encoding\n';
const REPOSITORY_VARIABLES = new Set([
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_COMMON_DIR',
  'GIT_TEMPLATE_DIR',
]);

export async function cloneRepository(
  { url, ref }: GitSource,
  destination: string,
): Promise<string> {
  await git(dirname(destination), [
    'clone',
    '--quiet',
    '--no-checkout',
    '--depth',
    '1',
    '--single-branch',
    '--no-recurse-submodules',
    '--template=',
    '--',
    url,
    destination,
  ]);
  const target = ref ? await fetchRef(destination, ref) : 'HEAD';
  const info = join(destination, '.git', 'info');
  mkdirSync(info, { recursive: true });
  writeFileSync(join(info, 'attributes'), NO_ATTRIBUTE_PROGRAMS);
  await git(destination, [
    'checkout',
    '--quiet',
    '--force',
    '--detach',
    target,
  ]);
  return (await git(destination, ['rev-parse', 'HEAD'])).trim();
}

async function fetchRef(repository: string, ref: string): Promise<string> {
  const fetch = (args: Array<string>): Promise<string> =>
    git(repository, ['fetch', '--quiet', '--no-recurse-submodules', ...args]);
  try {
    await fetch(['--depth', '1', '--', 'origin', ref]);
    return 'FETCH_HEAD';
  } catch (error) {
    if (!SHORT_HASH.test(ref)) {
      throw error;
    }
  }
  await fetch([
    '--depth',
    String(WHOLE_HISTORY),
    '--tags',
    '--',
    'origin',
    '+refs/heads/*:refs/remotes/origin/*',
  ]);
  const commit = await git(repository, [
    'rev-parse',
    '--verify',
    '--end-of-options',
    `${ref}^{commit}`,
  ]);
  return commit.trim();
}

async function git(cwd: string, args: Array<string>): Promise<string> {
  const run = await runTool(
    'git',
    [...HARDENED, ...args],
    cwd,
    TOOL_LIMITS,
    gitEnvironment(),
  );
  if (!run.ok) {
    throw new Error(
      `git could not get the package:\n${clean(lastLines(run), 600)}`,
    );
  }
  return run.stdout;
}

function gitEnvironment(): NodeJS.ProcessEnv {
  const inherited = Object.entries(process.env).filter(
    ([name]) => !REPOSITORY_VARIABLES.has(name),
  );
  return {
    ...Object.fromEntries(inherited),
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '',
    SSH_ASKPASS_REQUIRE: 'never',
    GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes',
  };
}
