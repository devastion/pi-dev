import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test } from 'vite-plus/test';
import { launchers } from './support/launchers.ts';
import { startRpcPi } from './support/rpc-pi.ts';
import type { RpcPi } from './support/rpc-pi.ts';
import { createWorkspace } from './support/workspace.ts';

const MISSPELLED = '{ "defaultTols": [] }';
const FIXED = '{ "defaultTools": [] }';
const read = (path: string) => readFileSync(path, 'utf8');

test('check --fix reports what it fixed and exits from what is left', () => {
  const { write, cli } = createWorkspace();
  const settings = write('.pi/settings.json', MISSPELLED);

  const result = cli('check', '--fix', settings);

  expect(result).toMatchObject({ status: 0 });
  expect(result.stdout).toContain(
    `Fixed:\n- ${settings}: rename to "defaultTools"`,
  );
  expect(result.stdout).toContain('No problems found.');
  expect(read(settings)).toBe(FIXED);
});

test('check --fix fails while an error is left', () => {
  const { write, cli } = createWorkspace();
  const settings = write(
    '.pi/settings.json',
    '{ "defaultTols": [], "theme": 1 }',
  );

  expect(cli('check', '--fix', settings)).toMatchObject({
    status: 1,
    stdout: expect.stringContaining('/theme'),
  });
  expect(read(settings)).toBe('{ "defaultTools": [], "theme": 1 }');
});

test('check --fix writes through a symlink and keeps the file mode', () => {
  const { project, write, cli } = createWorkspace();
  const target = write('dotfiles/settings.json', MISSPELLED);
  chmodSync(target, 0o600);
  const link = join(project, '.pi/settings.json');
  mkdirSync(dirname(link));
  symlinkSync(target, link);

  expect(cli('check', '--fix', link)).toMatchObject({ status: 0 });
  expect(lstatSync(link).isSymbolicLink()).toBe(true);
  expect(statSync(target).mode & 0o777).toBe(0o600);
  expect(read(target)).toBe(FIXED);
});

test('check --fix reports a file it cannot write', () => {
  const { project, write, cli } = createWorkspace();
  const settings = write('.pi/settings.json', MISSPELLED);
  chmodSync(join(project, '.pi'), 0o500);

  const result = cli('check', '--fix', settings);
  chmodSync(join(project, '.pi'), 0o700);

  expect(result.stdout).toContain('Nothing was fixed.');
  expect(result.stdout).toContain('the fix could not be applied');
  expect(read(settings)).toBe(MISSPELLED);
});

test.each([
  '~/npm/node_modules/tools/skills/a/SKILL.md',
  '~/git/github.com/me/tools/skills/a/SKILL.md',
  '.pi/git/github.com/me/tools/skills/a/SKILL.md',
])('check --fix refuses the installed file %s', (path) => {
  const { write, cli } = createWorkspace();
  write(join(dirname(path), '../../package.json'), { pi: {} });
  const content = '---\nname: a\ndesciption: x\n---\nx\n';
  const skill = write(path, content);
  const settings = write('.pi/settings.json', MISSPELLED);

  expect(cli('check', '--fix', settings, skill)).toMatchObject({
    status: 2,
    stderr: expect.stringContaining('installed package'),
  });
  expect(read(skill)).toBe(content);
  expect(read(settings)).toBe(MISSPELLED);
});

function doctorWorkspace() {
  const workspace = createWorkspace();
  const { write } = workspace;
  write('shared/package.json', { pi: {} });
  return {
    ...workspace,
    settings: write('.pi/settings.json', {
      packages: ['../shared'],
      defaultTols: [],
    }),
    packageSkill: write(
      'shared/skills/a/SKILL.md',
      '---\nname: a\ndescription: x\ndisable-model-invocaton: true\n---\nx\n',
    ),
    user: write('~/settings.json', MISSPELLED),
  };
}

describe('doctor --fix', () => {
  test('changes the project and its packages, not the user folder', () => {
    const { cli, settings, packageSkill, user } = doctorWorkspace();

    const result = cli('doctor', '--fix');

    expect(result.stdout).toContain('Fixed:');
    expect(result.stdout).toContain('were not changed');
    expect(result.stdout).toContain(user);
    expect(read(settings)).toContain('defaultTools');
    expect(read(packageSkill)).toContain('disable-model-invocation');
    expect(read(user)).toBe(MISSPELLED);
  });

  test('changes the user folder with --user', () => {
    const { cli, user } = doctorWorkspace();

    cli('doctor', '--fix', '--user');

    expect(read(user)).toBe(FIXED);
  });

  test('leaves a file that only user settings list, outside the project', () => {
    const { write, cli, agent } = createWorkspace();
    const skill = write(
      '../dotfiles/a/SKILL.md',
      '---\nname: a\ndesciption: x\n---\nx\n',
    );
    writeFileSync(
      join(agent, 'settings.json'),
      JSON.stringify({ skills: [dirname(skill)] }),
    );

    cli('doctor', '--fix');

    expect(read(skill)).toContain('desciption');
  });
});

const EXTENSIONS = [
  '../extensions/index.ts',
  'fixtures/editing-extension.ts',
].map((path) => fileURLToPath(new URL(path, import.meta.url)));

let pi: RpcPi | undefined;
afterEach(() => pi?.stop());

describe.each(launchers)('with %s', (_name, launcher) => {
  test.each([
    [true, FIXED],
    [false, MISSPELLED],
  ])(
    '/pi-dev fix asks before writing and follows the answer %s',
    async (confirmed, expected) => {
      const running = startRpcPi(launcher, EXTENSIONS, 'other');
      pi = running;
      const settings = join(running.cwd, '.pi/settings.json');
      mkdirSync(dirname(settings));
      writeFileSync(settings, MISSPELLED);
      running.send({ type: 'prompt', message: `/pi-dev fix ${settings}` });

      const question = await running.next(({ method }) => method === 'confirm');
      expect(question.message).toContain('rename to "defaultTools"');
      expect(read(settings)).toBe(MISSPELLED);
      running.send({
        type: 'extension_ui_response',
        id: question.id,
        confirmed,
      });
      await running.next(({ method }) => method === 'notify');

      expect(read(settings)).toBe(expected);
    },
  );

  test('/pi-dev fix without files fixes what applies here', async () => {
    const running = startRpcPi(launcher, EXTENSIONS, 'other');
    pi = running;
    const settings = join(running.cwd, '.pi/settings.json');
    mkdirSync(dirname(settings));
    writeFileSync(settings, MISSPELLED);
    running.send({ type: 'prompt', message: '/pi-dev fix' });

    const question = await running.next(({ method }) => method === 'confirm');
    running.send({
      type: 'extension_ui_response',
      id: question.id,
      confirmed: true,
    });
    const { message } = await running.next(({ method }) => method === 'notify');

    expect(message).toContain('Fixed:');
    expect(read(settings)).toBe(FIXED);
  });
});

test('check --fix leaves a read-only file alone', () => {
  const { write, cli } = createWorkspace();
  const settings = write('.pi/settings.json', MISSPELLED);
  chmodSync(settings, 0o444);

  const result = cli('check', '--fix', settings);

  expect(result.stdout).toContain('the fix could not be applied');
  expect(read(settings)).toBe(MISSPELLED);
});

test('check --fix does not turn a value without a unit into milliseconds', () => {
  const { write, cli } = createWorkspace();
  const source = '{ "httpIdleTimeout": 30 }';
  const settings = write('.pi/settings.json', source);

  const { stdout } = cli('check', '--fix', settings);

  expect(stdout).toContain('did you mean "httpIdleTimeoutMs"');
  expect(read(settings)).toBe(source);
});

test.each(['session_stop', 'message_stop', 'tool_execution_stop'])(
  'check --fix does not turn %s into an event that means the opposite',
  (name) => {
    const { write, cli } = createWorkspace();
    const source = `export default (pi) => {\n  pi.on('${name}', () => {});\n};\n`;
    const extension = write('.pi/extensions/a.js', source);

    const { stdout } = cli('check', '--fix', extension);

    expect(stdout).toContain(`no event "${name}"`);
    expect(stdout).not.toContain('_start');
    expect(read(extension)).toBe(source);
  },
);
