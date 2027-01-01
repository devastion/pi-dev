import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { parseJson } from '../extensions/json.ts';
import type { JsonValue } from '../extensions/json.ts';
import { createWorkspace } from './support/workspace.ts';

const report = (stdout: string): JsonValue => parseJson(stdout);

test('--json prints the findings as one document', () => {
  const { write, cli } = createWorkspace();
  const file = write('.pi/prompts/git/pr.md', '---\ndescription: x\n---\nx');

  const { stdout, status } = cli('check', '--json', file);

  expect(report(stdout)).toEqual({
    ok: false,
    findings: [
      {
        severity: 'error',
        code: expect.any(String),
        file,
        message: expect.stringContaining('only files directly inside prompts/'),
        fixable: false,
      },
    ],
  });
  expect(status).toBe(1);
});

test('--json keeps the heading and the text of a result', () => {
  const { stdout, status } = createWorkspace().cli('doctor', '--json');

  expect(report(stdout)).toEqual({
    ok: true,
    findings: [],
    heading: expect.stringContaining('Installed: pi'),
  });
  expect(status).toBe(0);
});

test.each([
  [['--json'], 'Usage: pi-dev', 2],
  [['nothing', '--json'], 'Usage: pi-dev', 2],
  [['check', '--json'], 'at least one file', 2],
  [['check', '--json', '--bogus'], '--bogus', 2],
  [['doctor', '--json', '--github'], 'cannot be combined', 2],
])('--json reports %s as a failed document', (args, expected, code) => {
  const { stdout, status } = createWorkspace().cli(...args);

  expect(report(stdout)).toEqual({
    ok: false,
    findings: [],
    error: expect.stringContaining(expected),
  });
  expect(status).toBe(code);
});

test('--help documents the output options, as text and as JSON', () => {
  const { cli } = createWorkspace();

  expect(cli('--help').stdout).toMatch(/--json[\s\S]*--github/);
  expect(report(cli('--help', '--json').stdout)).toMatchObject({
    ok: true,
    text: expect.stringContaining('--github'),
  });
});

test('--github annotates findings with paths from the repository root', () => {
  const { project, write, cliIn } = createWorkspace();
  mkdirSync(join(project, '.git'));
  const file = write('sub/.pi/prompts/a,b:c%/pr.md', 'x');

  const { stdout, status } = cliIn(
    join(project, 'sub'),
    'check',
    '--github',
    file,
  );

  const [annotation] = stdout.split('\n');
  expect(annotation).toMatch(
    /^::error file=sub\/\.pi\/prompts\/a%2Cb%3Ac%25\/pr\.md,title=prompt-not-loaded::pi loads only files directly inside prompts\//,
  );
  expect(stdout).toContain(`error: ${file}: pi loads only files`);
  expect(status).toBe(1);
});

test('--github escapes the line breaks of a message and gives its line', () => {
  const { project, write, cli } = createWorkspace();
  write(
    'extensions/a.ts',
    String.raw`export default () => { throw new Error("100%\nbroken"); };`,
  );
  write('package.json', { pi: {} });

  const { stdout } = cli(
    'load',
    '--github',
    join(project, 'extensions', 'a.ts'),
  );

  expect(stdout).toMatch(/^::error file=extensions\/a\.ts,.*100%25%0Abroken/m);
});

test('--github annotates a command that could not run', () => {
  const { stdout, stderr, status } = createWorkspace().cli('check', '--github');

  expect(stdout).toBe(
    '::error title=pi-dev::This command needs at least one file\n',
  );
  expect(stderr).toContain('at least one file');
  expect(status).toBe(2);
});

function runnerCommands(log: string): Array<string> {
  const commands: Array<string> = [];
  let resume: string | undefined;
  for (const line of log.split(/\r\n|\r|\n/)) {
    const start = line.trimStart();
    const old = line.indexOf('##[');
    let command: string | undefined;
    if (start.startsWith('::')) {
      command = /^::([^ :]+)(?: .*?)?::/.exec(start)?.[1];
    } else if (old >= 0) {
      command = /^##\[([^ \]]+)/.exec(line.slice(old))?.[1];
    }
    if (command === undefined) {
      continue;
    }
    if (resume === undefined) {
      commands.push(command);
      resume =
        command === 'stop-commands'
          ? start.slice('::stop-commands::'.length)
          : undefined;
    } else if (command === resume) {
      resume = undefined;
    }
  }
  expect(resume).toBeUndefined();
  return commands;
}

const INJECTED = [
  'A\n::stop-commands::x',
  'B\n::add-mask::error',
  'C\r  ::set-env name=a::b',
  'D ##[add-mask]error',
];

test('--github lets no text of a checked file act as a workflow command', () => {
  const { write, cli } = createWorkspace();
  const file = write(
    '.pi/agents/a.md',
    `---\nname: a\ndescription: x\ntools: ${JSON.stringify(INJECTED)}\n---\nx`,
  );

  const { stdout, stderr } = cli('check', '--github', file);

  expect(stdout).toContain('::add-mask::');
  expect(stdout).toContain('##[add-mask]');
  const commands = runnerCommands(stdout + stderr);
  expect(commands.filter((name) => name !== 'stop-commands')).toEqual(
    expect.arrayContaining(['error']),
  );
  expect(new Set(commands)).toEqual(new Set(['error', 'stop-commands']));
});

test('--github lets no text of a failed command act as a workflow command', () => {
  const { stdout, stderr, status } = createWorkspace().cli(
    'check',
    '--github',
    'gone\n::add-mask::x.md',
  );

  expect(stderr).toContain('::add-mask::x.md');
  expect(new Set(runnerCommands(`${stdout}\n${stderr}`))).toEqual(
    new Set(['error', 'stop-commands']),
  );
  expect(status).toBe(2);
});
