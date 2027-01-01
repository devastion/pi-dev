import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VERSION } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { Value } from 'typebox/value';
import { afterEach, describe, expect, test } from 'vite-plus/test';
import { launchers } from './support/launchers.ts';
import { startRpcPi } from './support/rpc-pi.ts';
import type { RpcPi } from './support/rpc-pi.ts';
import { createWorkspace } from './support/workspace.ts';

const CREATED = {
  status: 0,
  stdout: expect.stringContaining('No problems'),
};

test.each([
  ['extension', '.pi/extensions/demo.ts'],
  ['skill', '.pi/skills/demo/SKILL.md'],
  ['prompt', '.pi/prompts/demo.md'],
  ['agent', '.pi/agents/demo.md'],
  ['theme', '.pi/themes/demo.json'],
  ['package', 'demo/package.json'],
])('a new %s passes the checks', (kind, path) => {
  const { project, cli } = createWorkspace();

  expect(cli('new', kind, 'demo')).toMatchObject(CREATED);
  expect(existsSync(join(project, path))).toBe(true);
});

test('a new package loads in pi', () => {
  const { project, cli } = createWorkspace();
  cli('new', 'package', 'demo');

  expect(cli('load', join(project, 'demo/extensions/demo.ts'))).toMatchObject({
    status: 0,
    stdout: expect.stringContaining('Commands: demo.'),
  });
});

test('--user creates it in the user folder', () => {
  const { agent, cli } = createWorkspace();

  cli('new', 'skill', 'demo', '--user');

  expect(existsSync(join(agent, 'skills/demo/SKILL.md'))).toBe(true);
});

test('inside a package it goes where the manifest points', () => {
  const { project, write, cli } = createWorkspace();
  write('package.json', { pi: { skills: ['./resources/skills'] } });

  expect(cli('new', 'skill', 'demo')).toMatchObject(CREATED);
  expect(existsSync(join(project, 'resources/skills/demo/SKILL.md'))).toBe(
    true,
  );
  expect(cli('new', 'extension', 'demo')).toMatchObject({
    status: 2,
    stderr: expect.stringContaining('no folder for extensions'),
  });
});

test.each([
  ['an existing file', ['extension', 'taken'], 'already exists'],
  ['a name with a path', ['skill', '../demo'], 'not a usable name'],
  ['an unknown kind', ['widget', 'demo'], 'one of extension, skill'],
  ['an extension that hides the others', ['extension', 'index'], 'only'],
  ['a package with such an extension', ['package', 'index'], 'only'],
])('new refuses %s', (_name, args, expected) => {
  const { write, cli } = createWorkspace();
  write('.pi/extensions/taken/index.ts', 'export default () => {};');

  expect(cli('new', ...args)).toMatchObject({
    status: 2,
    stderr: expect.stringContaining(expected),
  });
});

test('in the user folder it goes there', () => {
  const { agent, cliIn } = createWorkspace();

  cliIn(agent, 'new', 'skill', 'demo');

  expect(existsSync(join(agent, 'skills/demo/SKILL.md'))).toBe(true);
});

test.each([
  ['extension', 'extensions/index.ts', 'itself one extension'],
  ['skill', 'skills/SKILL.md', 'itself one skill'],
])('a new %s is refused where pi would ignore it', (kind, path, expected) => {
  const { write, cli } = createWorkspace();
  write('package.json', { pi: {} });
  write(path, 'x');

  expect(cli('new', kind, 'demo')).toMatchObject({
    status: 2,
    stderr: expect.stringContaining(expected),
  });
});

const read = (path: string) => readFileSync(path, 'utf8');
const installed = process.env.PI_DEV_TEST_PI;
const Theme = Type.Object({
  name: Type.String(),
  colors: Type.Record(Type.String(), Type.Unknown()),
});
const McpConfig = Type.Object({
  mcpServers: Type.Record(Type.String(), Type.Unknown()),
});

const themedPis: Array<[string, Array<string>]> = [
  ['the npm package', []],
  ...(installed
    ? [[installed, ['--pi', installed]] satisfies [string, Array<string>]]
    : []),
];

test.each(themedPis)(
  'a new theme is the complete dark theme of %s under the new name',
  (_name, options) => {
    const { project, cli } = createWorkspace();

    expect(cli('new', 'theme', 'demo', ...options)).toMatchObject({
      status: 0,
    });
    const theme = Value.Parse(
      Theme,
      JSON.parse(read(join(project, '.pi/themes/demo.json'))),
    );
    expect(theme.name).toBe('demo');
    expect(Object.keys(theme.colors).length).toBeGreaterThan(40);
  },
);

test.each(['dark', 'light', 'system'])(
  'new theme refuses the name %s, which pi would ignore',
  (name) => {
    const { project, cli } = createWorkspace();

    expect(cli('new', 'theme', name)).toMatchObject({
      status: 2,
      stderr: expect.stringContaining('its own theme'),
    });
    expect(existsSync(join(project, '.pi/themes'))).toBe(false);
  },
);

const servers = (path: string) =>
  Value.Parse(McpConfig, JSON.parse(read(path))).mcpServers;

test('new mcp adds a stdio server to the project', () => {
  const { project, cli } = createWorkspace();

  const result = cli('new', 'mcp', 'files', '--', 'npx', '-y', 'server', '.');

  expect(result).toMatchObject({
    status: 0,
    stdout: expect.stringContaining('pi mcp add'),
  });
  expect(servers(join(project, '.pi/mcp.json'))).toEqual({
    files: { command: 'npx', args: ['-y', 'server', '.'] },
  });
});

test('new mcp --url --user adds to the user file with the token variable', () => {
  const { agent, cli } = createWorkspace();

  cli(
    'new',
    'mcp',
    'docs',
    '--url',
    'https://example.com/mcp',
    '--bearer-token-env-var',
    'DOCS_TOKEN',
    '--user',
  );

  expect(servers(join(agent, 'mcp.json'))).toEqual({
    docs: {
      url: 'https://example.com/mcp',
      headers: { Authorization: 'Bearer ${DOCS_TOKEN}' },
    },
  });
});

test.each([
  [
    'a multi-line file',
    '\uFEFF{\r\n\t"mcpServers": {\r\n\t\t"a": { "command": "a" }\r\n\t},\r\n\t"autoEnableCodemode":false\r\n}',
    '\uFEFF{\r\n\t"mcpServers": {\r\n\t\t"a": { "command": "a" },\r\n\t\t"b": {\r\n\t\t\t"command": "b"\r\n\t\t}\r\n\t},\r\n\t"autoEnableCodemode":false\r\n}',
  ],
  [
    'a file on one line',
    '{"mcpServers":{"a":{"command":"a"}}}\n',
    '{"mcpServers":{"a":{"command":"a"}, "b": {"command":"b"}}}\n',
  ],
  [
    'an empty server list',
    '{\n  "mcpServers": {}\n}\n',
    '{\n  "mcpServers": {\n    "b": {\n      "command": "b"\n    }\n  }\n}\n',
  ],
  [
    'a file without servers',
    '{\n  "autoEnableCodemode": false\n}\n',
    '{\n  "autoEnableCodemode": false,\n  "mcpServers": {\n    "b": {\n      "command": "b"\n    }\n  }\n}\n',
  ],
])('new mcp keeps the formatting of %s', (_name, before, after) => {
  const { write, cli } = createWorkspace();
  const file = write('.pi/mcp.json', before);

  cli('new', 'mcp', 'b', '--', 'b');

  expect(read(file)).toBe(after);
});

test('new mcp writes through a symlink and keeps the file mode', () => {
  const { project, write, cli } = createWorkspace();
  const target = write('dotfiles/mcp.json', { mcpServers: {} });
  chmodSync(target, 0o600);
  mkdirSync(join(project, '.pi'));
  symlinkSync(target, join(project, '.pi/mcp.json'));

  cli('new', 'mcp', 'b', '--', 'b');

  expect(servers(target)).toEqual({ b: { command: 'b' } });
  expect(statSync(target).mode & 0o777).toBe(0o600);
});

const TOKEN = 'ghp_0123456789abcdefghij';

test.each([
  ['an existing name', ['my-server', '--', 'x'], 'already has'],
  ['a name pi rejects', ['a.b', '--', 'x'], 'not a usable name'],
  [
    'both a url and a command',
    ['b', '--url', 'https://x.dev', '--', 'x'],
    'either',
  ],
  ['neither', ['b'], 'either'],
  ['a url that is not http', ['b', '--url', 'file:///x'], 'http'],
  [
    'a token as the variable name',
    ['b', '--url', 'https://x.dev', '--bearer-token-env-var', TOKEN],
    'variable',
  ],
  [
    'a token as an argument',
    ['b', '--', 'server', '--api-key', TOKEN],
    'literal credential',
  ],
  [
    'a token in the url',
    ['b', '--url', `https://x.dev/mcp?token=${TOKEN}`],
    'literal credential',
  ],
  [
    'a password in the url',
    ['b', '--url', `https://me:${TOKEN}@x.dev/mcp`],
    'literal credential',
  ],
  [
    'a token variable for a command',
    ['b', '--bearer-token-env-var', 'A', '--', 'x'],
    '--url',
  ],
])('new mcp refuses %s', (_name, args, expected) => {
  const { write, cli } = createWorkspace();
  const before = '{ "mcpServers": { "my_server": { "command": "x" } } }';
  const file = write('.pi/mcp.json', before);

  const result = cli('new', 'mcp', ...args);

  expect(result).toMatchObject({
    status: 2,
    stderr: expect.stringContaining(expected),
  });
  expect(result.stderr).not.toContain(TOKEN);
  expect(read(file)).toBe(before);
});

const MODULES = join(import.meta.dirname, '..', 'node_modules');
const TSC = join(MODULES, 'typescript', 'bin', 'tsc');
const VITEST = join(MODULES, '.pnpm', 'node_modules', 'vitest');

function linkItsDependencies(folder: string): void {
  mkdirSync(join(folder, 'node_modules'));
  for (const [name, target] of [
    ['@earendil-works', join(MODULES, '@earendil-works')],
    ['@types', join(MODULES, '@types')],
    ['typebox', join(MODULES, 'typebox')],
    ['vitest', VITEST],
  ] as const) {
    symlinkSync(target, join(folder, 'node_modules', name));
  }
}

const runIn = (folder: string, ...args: Array<string>) =>
  spawnSync(process.execPath, args, {
    cwd: folder,
    encoding: 'utf8',
    env: { PATH: process.env.PATH },
  });

test.each([
  ['extension', '.pi/extensions/text-stats'],
  ['package', 'text-stats/extensions/text-stats'],
])('a new tested %s passes its own type check and test', (kind, path) => {
  const { project, cli } = createWorkspace();

  const result = cli('new', kind, 'text-stats', '--tested');

  expect(result).toMatchObject({
    status: 0,
    stdout: expect.stringContaining('pnpm install --ignore-scripts'),
  });
  const folder = join(project, path);
  expect(JSON.parse(read(join(folder, 'package.json')))).toMatchObject({
    name: 'text-stats',
    devDependencies: {
      '@earendil-works/pi-ai': VERSION,
      '@earendil-works/pi-coding-agent': VERSION,
    },
  });
  expect(read(join(folder, 'index.ts'))).toContain("name: 'text_stats'");
  expect(existsSync(join(folder, 'node_modules'))).toBe(false);
  linkItsDependencies(folder);
  expect(runIn(folder, TSC)).toMatchObject({ status: 0, stdout: '' });
  expect(runIn(folder, join(VITEST, 'vitest.mjs'), '--run')).toMatchObject({
    status: 0,
  });
});

test('a new tested package leaves its test out of the release', () => {
  const { project, cli } = createWorkspace();
  cli('new', 'package', 'demo', '--tested');

  const result = cli('release', join(project, 'demo'));

  expect(result.stdout).not.toContain('a test is in the npm archive');
  expect(result.stdout).toContain(': 4 files.');
  expect(result.stdout).toContain('Tools: demo.');
});

test.each([
  [['skill', 'demo', '--tested'], '--tested'],
  [['skill', 'demo', '--url', 'https://x.dev'], '--url'],
])('new refuses options that do not apply: %j', (args, expected) => {
  const { cli } = createWorkspace();

  expect(cli('new', ...args)).toMatchObject({
    status: 2,
    stderr: expect.stringContaining(expected),
  });
});

const EXTENSIONS = [
  '../extensions/index.ts',
  'fixtures/editing-extension.ts',
].map((path) => fileURLToPath(new URL(path, import.meta.url)));

let pi: RpcPi | undefined;
afterEach(() => pi?.stop());

describe.each(launchers)('with %s', (_name, launcher) => {
  test('/pi-dev new mcp adds the server where the user chooses', async () => {
    const running = startRpcPi(launcher, EXTENSIONS, 'other');
    pi = running;
    running.send({
      type: 'prompt',
      message: '/pi-dev new mcp files -- npx -y server',
    });

    const question = await running.next(({ method }) => method === 'select');
    const [project = ''] = question.options ?? [];
    running.send({
      type: 'extension_ui_response',
      id: question.id,
      value: project,
    });
    const { message } = await running.next(({ method }) => method === 'notify');

    expect(message).toContain('Added MCP server "files"');
    expect(read(join(running.cwd, '.pi/mcp.json'))).toContain('"-y"');
  });
});

test.each([
  ['skill', ['release', 'notes']],
  ['extension', ['release', 'notes', 'now']],
])('new %s refuses a name of several words', (kind, words) => {
  const { project, cli } = createWorkspace();

  expect(cli('new', kind, ...words)).toMatchObject({
    status: 2,
    stderr: expect.stringContaining(words.join('-')),
  });
  expect(existsSync(join(project, '.pi'))).toBe(false);
});

test('new mcp does not replace a link whose target is missing', () => {
  const { project, cli } = createWorkspace();
  mkdirSync(join(project, '.pi'));
  const link = join(project, '.pi', 'mcp.json');
  symlinkSync(join(project, 'dotfiles', 'mcp.json'), link);

  const { status, stderr } = cli(
    'new',
    'mcp',
    'docs',
    '--url',
    'https://x.dev',
  );

  expect(status).toBe(2);
  expect(stderr).toContain('link');
  expect(lstatSync(link).isSymbolicLink()).toBe(true);
});
