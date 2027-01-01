import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { findMember, jsonPositions } from './checks/json-positions.ts';
import { check, UsageError } from './commands.ts';
import type { CommandResult, Workbench } from './commands.ts';
import { unqueued, writeAtomically } from './fix.ts';
import type { WriteQueue } from './fix.ts';
import { asObject, parseJson } from './json.ts';
import { parseMcpServer, withMcpServer } from './mcp-server.ts';
import type { McpServer } from './mcp-server.ts';
import { PACKAGE_ROOT } from './package-root.ts';
import { ancestors, agentDir } from './paths.ts';
import { findPiRoots, isExtensionFolder, resourceFolder } from './pi-files.ts';
import type { PiRoot, ResourceKind } from './pi-files.ts';

const KINDS = [
  'extension',
  'skill',
  'prompt',
  'agent',
  'theme',
  'package',
  'mcp',
] as const;
type ResourceFileKind = 'skill' | 'prompt' | 'agent' | 'theme';

export type NewRequest =
  | { kind: 'extension' | 'package'; name: string; isTested: boolean }
  | { kind: ResourceFileKind; name: string }
  | { kind: 'mcp'; name: string; server: McpServer };

export interface RequestOptions {
  tested?: boolean | undefined;
  url?: string | undefined;
  bearerTokenEnvVar?: string | undefined;
}

interface NewFile {
  path: string;
  content: string;
}

interface Scaffold {
  files: Array<NewFile>;
  checked: Array<string>;
  taken: Array<string>;
  next: string;
}

const TESTED_EXTENSION = join(
  PACKAGE_ROOT,
  'skills',
  'pi-extension',
  'assets',
  'tested-extension',
);

const THEME_FOLDERS = ['theme', join('dist', 'modes', 'interactive', 'theme')];

const LOCKFILES = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['package-lock.json', 'npm'],
  ['yarn.lock', 'yarn'],
  ['bun.lock', 'bun'],
] as const;

function destinations(cwd: string): Array<PiRoot> {
  const user = { scope: 'user' as const, dir: agentDir() };
  const project = { scope: 'project' as const, dir: join(cwd, '.pi') };
  const enclosing = findPiRoots(cwd).filter(({ scope }) => scope !== 'shared');
  const userIndex = enclosing.findIndex(({ scope }) => scope === 'user');
  if (userIndex !== -1) {
    return enclosing.slice(0, userIndex + 1);
  }
  const hasProject =
    enclosing.some(({ scope }) => scope === 'project') ||
    project.dir === dirname(user.dir);
  return [...enclosing, ...(hasProject ? [] : [project]), user];
}

export function parseRequest(
  [kind = '', name = '', ...command]: Array<string>,
  { tested = false, url, bearerTokenEnvVar }: RequestOptions = {},
): NewRequest {
  const known = KINDS.find((candidate) => candidate === kind);
  if (!known) {
    throw new UsageError(
      `new needs what to create, one of ${KINDS.join(', ')}, and a name`,
    );
  }
  if (tested && known !== 'extension' && known !== 'package') {
    throw new UsageError('--tested only applies to new extension and package');
  }
  if (known !== 'mcp') {
    if (url !== undefined || bearerTokenEnvVar !== undefined) {
      throw new UsageError(
        '--url and --bearer-token-env-var only apply to new mcp',
      );
    }
    if (name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
      throw new UsageError(
        `"${name}" is not a usable name. Use at most 64 lowercase letters, digits and single hyphens, such as release-notes`,
      );
    }
    if (command.length > 0) {
      throw new UsageError(
        `new ${known} takes one name; did you mean "${[name, ...command].join('-')}"?`,
      );
    }
    if (name === 'index' && (known === 'extension' || known === 'package')) {
      throw new UsageError(
        '"index" is not a usable name: pi loads extensions/index.ts as the only extension of its folder. Choose another name.',
      );
    }
    return known === 'extension' || known === 'package'
      ? { kind: known, name, isTested: tested }
      : { kind: known, name };
  }
  if (!/^[\w-]{1,64}$/.test(name)) {
    throw new UsageError(
      `"${name}" is not a usable name. pi allows letters, digits, "_" and "-" in a server name`,
    );
  }
  return {
    kind: known,
    name,
    server: parseMcpServer(command, url, bearerTokenEnvVar),
  };
}

export function rootsFor(kind: string, cwd: string): Array<PiRoot> {
  const roots = destinations(cwd);
  return kind === 'mcp'
    ? roots.filter(({ scope }) => scope !== 'package')
    : roots;
}

export async function create(
  bench: Workbench,
  request: NewRequest,
  root: PiRoot,
  queue: WriteQueue = unqueued,
): Promise<CommandResult> {
  if (request.kind === 'mcp') {
    return addMcpServer(bench, request, root, queue);
  }
  const { files, checked, taken, next } = scaffoldFor(bench, request, root);
  const existing = taken.find((path) => existsSync(path));
  if (existing) {
    throw new UsageError(`${existing} already exists`);
  }
  for (const { path, content } of files) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  const { findings = [] } = await check(bench, checked);
  return {
    heading: ['Created:', ...files.map(({ path }) => `- ${path}`)].join('\n'),
    findings,
    text: next,
  };
}

async function addMcpServer(
  bench: Workbench,
  { name, server }: { name: string; server: McpServer },
  { scope, dir }: PiRoot,
  queue: WriteQueue,
): Promise<CommandResult> {
  const path = join(dir, 'mcp.json');
  await queue(path, async () => {
    const source = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
    const content = withMcpServer(source, path, name, server);
    mkdirSync(dir, { recursive: true });
    writeAtomically(path, content);
  });
  const { findings = [] } = await check(bench, [path]);
  return {
    heading: `Added MCP server "${name}" to ${path}.`,
    findings,
    text: [
      'Run /reload in pi, then check the server with: pi mcp list',
      ...(scope === 'project'
        ? ['pi reads this file only once the project is trusted.']
        : []),
      '"pi mcp add" is the better choice for env variables, other headers, OAuth, exposure or a description. It writes the same files, and replaces a server of the same name.',
    ].join('\n'),
  };
}

function scaffoldFor(
  bench: Workbench,
  request: Exclude<NewRequest, { kind: 'mcp' }>,
  root: PiRoot,
): Scaffold {
  switch (request.kind) {
    case 'package':
      return newPackage(bench, request);
    case 'extension':
      return newExtension(bench, request, extensionFolder(root));
    case 'skill':
    case 'prompt':
    case 'agent':
    case 'theme': {
      const file = resourceFile(bench, root, request.kind, request.name);
      return {
        files: [file],
        checked: [file.path],
        taken: [file.path],
        next:
          request.kind === 'theme'
            ? 'Edit it, run /reload in pi, then choose it under Theme in /settings.'
            : 'Edit it, then run /reload in pi.',
      };
    }
  }
}

function newExtension(
  bench: Workbench,
  { name, isTested }: { name: string; isTested: boolean },
  folder: string,
): Scaffold {
  const file = join(folder, `${name}.ts`);
  const own = join(folder, name);
  const taken = [file, own];
  if (!isTested) {
    return {
      files: [{ path: file, content: extension(name) }],
      checked: [file],
      taken,
      next: 'Edit it, then run /reload in pi.',
    };
  }
  return {
    files: testedExtension(own, name, bench.pi.version),
    checked: [join(own, 'index.ts')],
    taken,
    next: `${howToTest(bench.cwd, own)}\nThen run /reload in pi.`,
  };
}

function newPackage(
  bench: Workbench,
  { name, isTested }: { name: string; isTested: boolean },
): Scaffold {
  const dir = join(bench.cwd, name);
  const manifest = {
    name,
    version: '0.1.0',
    private: true,
    type: 'module',
    keywords: ['pi-package'],
    ...(isTested
      ? {
          files: [
            'extensions',
            '!**/*.test.ts',
            '!**/pi-session.ts',
            '!**/tsconfig.json',
          ],
        }
      : null),
    pi: {},
    peerDependencies: {
      '@earendil-works/pi-coding-agent': '*',
      ...(isTested ? { typebox: '*' } : null),
    },
  };
  const own = join(dir, 'extensions', name);
  const code = isTested
    ? testedExtension(own, name, bench.pi.version)
    : [{ path: `${own}.ts`, content: extension(name) }];
  const files = [
    {
      path: join(dir, 'package.json'),
      content: `${JSON.stringify(manifest, undefined, 2)}\n`,
    },
    ...code,
    {
      path: join(dir, 'README.md'),
      content: `# ${name}\n\nSay what this package adds to pi.\n\nInstall it with \`pi install ./${name}\`.\n`,
    },
  ];
  return {
    files,
    checked: [
      join(dir, 'package.json'),
      isTested ? join(own, 'index.ts') : `${own}.ts`,
    ],
    taken: files.map(({ path }) => path),
    next: [
      ...(isTested ? [howToTest(bench.cwd, own)] : []),
      `Try it with: pi -e ${dir}`,
    ].join('\n'),
  };
}

const testedAsset = (file: string): string =>
  readFileSync(join(TESTED_EXTENSION, file), 'utf8');

function testedExtension(
  folder: string,
  name: string,
  version: string,
): Array<NewFile> {
  const renamed = (file: string): string =>
    testedAsset(file)
      .replaceAll('word_count', name.replaceAll('-', '_'))
      .replaceAll('Word count', title(name));
  const manifest = asObject(parseJson(testedAsset('package.json')));
  const devDependencies = Object.fromEntries(
    Object.entries(asObject(manifest.devDependencies)).map(
      ([dependency, range]) => [
        dependency,
        dependency.startsWith('@earendil-works/') ? version : range,
      ],
    ),
  );
  return [
    { path: join(folder, 'index.ts'), content: renamed('index.ts') },
    { path: join(folder, 'index.test.ts'), content: renamed('index.test.ts') },
    {
      path: join(folder, 'pi-session.ts'),
      content: testedAsset('pi-session.ts'),
    },
    {
      path: join(folder, 'tsconfig.json'),
      content: testedAsset('tsconfig.json'),
    },
    {
      path: join(folder, 'package.json'),
      content: `${JSON.stringify({ ...manifest, name, devDependencies }, undefined, 2)}\n`,
    },
  ];
}

function howToTest(cwd: string, folder: string): string {
  const manager =
    ancestors(cwd)
      .flatMap((dir) =>
        LOCKFILES.filter(([lockfile]) => existsSync(join(dir, lockfile))),
      )
      .map(([, name]) => name)[0] ?? 'pnpm';
  const alone = manager === 'pnpm' ? ' --ignore-workspace' : '';
  return `Install, type-check and test it: cd "${folder}" && ${manager} install --ignore-scripts${alone} && ${manager} run check && ${manager} run test`;
}

function extensionFolder(root: PiRoot): string {
  const folder = folderFor(root, 'extension');
  if (isExtensionFolder(folder)) {
    throw new UsageError(
      `${folder} is itself one extension, so pi ignores other files in it. Use another folder, and list both in "pi" in package.json.`,
    );
  }
  return folder;
}

function folderFor(root: PiRoot, kind: ResourceKind): string {
  const folder = resourceFolder(root, kind);
  if (!folder) {
    throw new UsageError(
      kind === 'agent'
        ? `${join(root.dir, 'package.json')} names no folder for agents. Add "pi-subagents": { "agents": ["./agents"] } first.`
        : `${join(root.dir, 'package.json')} lists resources, but no folder for ${kind}s. Add one to "pi" first.`,
    );
  }
  return folder;
}

function resourceFile(
  bench: Workbench,
  root: PiRoot,
  kind: ResourceFileKind,
  name: string,
): NewFile {
  const folder = folderFor(root, kind);
  if (kind === 'skill' && existsSync(join(folder, 'SKILL.md'))) {
    throw new UsageError(
      `${folder} is itself one skill, so pi does not look for others in it. Add another folder to "pi" in package.json.`,
    );
  }
  switch (kind) {
    case 'skill':
      return { path: join(folder, name, 'SKILL.md'), content: skill(name) };
    case 'prompt':
      return { path: join(folder, `${name}.md`), content: PROMPT };
    case 'agent':
      return { path: join(folder, `${name}.md`), content: agent(name) };
    case 'theme':
      return {
        path: join(folder, `${name}.json`),
        content: theme(bench.pi.packageDir, name),
      };
  }
}

function theme(packageDir: string, name: string): string {
  const builtin = THEME_FOLDERS.map((folder) => join(packageDir, folder)).find(
    (folder) => existsSync(join(folder, 'dark.json')),
  );
  if (!builtin) {
    throw new UsageError(`No built-in dark theme was found in ${packageDir}`);
  }
  if (name === 'system' || existsSync(join(builtin, `${name}.json`))) {
    throw new UsageError(
      `pi has its own theme "${name}", so it would ignore a new one. Choose another name.`,
    );
  }
  const source = readFileSync(join(builtin, 'dark.json'), 'utf8');
  const found = findMember(jsonPositions(source), '/name');
  if (!found) {
    throw new UsageError(`The dark theme in ${builtin} has no name to change`);
  }
  const { start, end } = found.member.value;
  return source.slice(0, start) + JSON.stringify(name) + source.slice(end);
}

const extension = (
  name: string,
): string => `import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

export default function (pi: ExtensionAPI): void {
  pi.registerCommand('${name}', {
    description: 'Say what /${name} does',
    handler: async (_args, ctx) => {
      ctx.ui.notify('${name} works');
    },
  });
}
`;

const skill = (name: string): string => `---
name: ${name}
description: Say what this skill does and when to use it, in the words users type.
---

# ${title(name)}

1. Name the first step, with the exact command.
2. Say when to stop and ask.
`;

const PROMPT = `---
description: Say what this prompt does
argument-hint: '[focus]'
---

State the goal, the files or commands to read, and the output format. Focus on \${1:-everything}.
`;

const agent = (name: string): string => `---
name: ${name}
description: Say what this agent does and when to use it.
tools: read, grep, find, ls
---

State the task and its limits. The agent does not see the conversation.

Return:

- what the caller needs, with \`path:line\`
- what you could not confirm
`;

function title(name: string): string {
  const words = name.replaceAll('-', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
