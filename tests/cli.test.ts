import { tmpdir } from 'node:os';
import { symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { createWorkspace } from './support/workspace.ts';

const extension = (body: string) =>
  `export default function (pi: import("@earendil-works/pi-coding-agent").ExtensionAPI) {\n${body}\n}\n`;
const COMMAND =
  'pi.registerCommand("hi", { description: "x", handler: async () => {} });';

test('load lists what an extension registers', () => {
  const { write, cli } = createWorkspace();

  const { stdout, status } = cli(
    'load',
    write('.pi/extensions/a/index.ts', extension(COMMAND)),
  );

  expect(stdout).toContain('Commands: hi.');
  expect(status).toBe(0);
});

test('load starts every entry of a package', () => {
  const { write, cli } = createWorkspace();
  write('package.json', { pi: { extensions: ['./src/a.ts', './src/b.ts'] } });
  write('src/b.ts', extension(COMMAND.replace('hi', 'bye')));

  const { stdout } = cli('load', write('src/a.ts', extension(COMMAND)));

  expect(stdout).toContain('Loaded 2 extension(s)');
  expect(stdout).toContain('hi, bye');
});

test.each([
  ['a throwing factory', 'throw new Error("no config");', 'no config'],
  [
    'a throwing session_start handler',
    'pi.on("session_start", () => { throw new Error("no repo"); });',
    'session_start handler failed: no repo',
  ],
])('load reports %s', (_name, body, expected) => {
  const { write, cli } = createWorkspace();

  const { stdout, status } = cli(
    'load',
    write('.pi/extensions/a.ts', extension(body)),
  );

  expect(stdout).toContain(expected);
  expect(status).toBe(1);
});

test('load warns about a dialog that RPC mode cannot answer', () => {
  const { write, cli } = createWorkspace();
  const body = `pi.on("session_start", async (_event, ctx) => { await ctx.ui.confirm("Sure?", "x"); });\n${COMMAND}`;

  const { stdout, status } = cli(
    'load',
    write('.pi/extensions/a.ts', extension(body)),
  );

  expect(stdout).toContain('waits for the dialog "Sure?" in session_start');
  expect(status).toBe(0);
});

test('changelog covers the releases after one version up to another', () => {
  const { stdout } = createWorkspace().cli(
    'changelog',
    '--from',
    '1.10.0',
    '--to',
    '1.11.0',
  );

  expect(stdout).toContain('## [1.11.0]');
  expect(stdout).not.toContain('## [1.12.0]');
  expect(stdout).not.toContain('## [1.10.0]');
  expect(stdout).not.toContain('### Fixed');
});

test('load returns when the extension leaves a process holding its output', () => {
  const { write, cli } = createWorkspace();
  const source = `import { spawn } from "node:child_process";\n${extension('spawn("sleep", ["30"], { stdio: "inherit" });')}`;
  const started = Date.now();

  const { stdout } = cli('load', write('.pi/extensions/a.ts', source));

  expect(stdout).toContain('leaves a process running');
  expect(Date.now() - started).toBeLessThan(15_000);
});

test('load ignores output that only looks like a pi record', () => {
  const { write, cli } = createWorkspace();
  const source = `import { writeSync } from "node:fs";\n${extension(`writeSync(1, "{raw}\\n");${COMMAND}`)}`;

  expect(cli('load', write('.pi/extensions/a.ts', source)).stdout).toContain(
    'Commands: hi.',
  );
});

test('doctor --load accepts a setup without extensions', () => {
  expect(createWorkspace().cli('doctor', '--load')).toMatchObject({
    status: 0,
  });
});

test.each([
  ['--from', 'latest'],
  ['--from', '1.11'],
  ['--from', '1.11.0', '--to', '99.0.0'],
])('changelog refuses a range it cannot answer: %s %s', (...args) => {
  expect(createWorkspace().cli('changelog', ...args)).toMatchObject({
    status: 2,
    stdout: '',
  });
});

test('a pi that is not pi is refused', () => {
  const { stderr, status } = createWorkspace().cli(
    'doctor',
    '--pi',
    '/bin/echo',
  );

  expect(stderr).toContain('did not start as pi');
  expect(status).toBe(2);
});

test('types that are not available are reported, and the other checks still run', () => {
  const { write, cli } = createWorkspace({ PI_DEV_CACHE_DIR: '/nonexistent' });
  const file = write(
    '.pi/extensions/a.ts',
    'import { str } from "@earendil-works/pi-schema"; export default () => str();',
  );

  const { stdout } = cli('check', file);

  expect(stdout).toContain('does not supply @earendil-works/pi-schema');
  expect(stdout).toContain('types: not checked');
});

test('a relative --pi path is read from the current folder', () => {
  const { project, write, cli } = createWorkspace();
  write('.pi/settings.json', {});
  symlinkSync(
    join(import.meta.dirname, '..', 'node_modules', '.bin'),
    join(project, 'bin'),
  );

  expect(cli('doctor', '--pi', './bin/pi')).toMatchObject({ status: 0 });
});

test('doctor --load reports an extension without an entry as an error', () => {
  const { write, cli } = createWorkspace();
  write('.pi/extensions/a/tool.ts', 'export {};');

  expect(cli('doctor', '--load')).toMatchObject({
    status: 1,
    stdout: expect.stringContaining('does not find this extension'),
  });
});

test('doctor skips a skill link without a target', () => {
  const { project, write, cli } = createWorkspace();
  write('.pi/skills/a/SKILL.md', '---\nname: a\ndescription: x\n---\nx');
  symlinkSync('/missing', join(project, '.pi', 'skills', 'old'));

  expect(cli('doctor')).toMatchObject({ status: 0 });
});

test('a failed download is an error, and the other checks still run', () => {
  const { project, write, cli } = createWorkspace({
    PI_DEV_CACHE_DIR: join(tmpdir(), 'pi-dev-test-empty-cache'),
    npm_config_registry: 'http://127.0.0.1:9',
    npm_config_fetch_retries: '0',
  });
  write('.pi/prompts/git/pr.md', 'x');

  const { stdout, status } = cli(
    'check',
    '--download',
    join(project, '.pi/prompts/git/pr.md'),
  );

  expect(stdout).toContain('error: download: ');
  expect(stdout).toContain('only files directly inside prompts/');
  expect(status).toBe(1);
});

test.each([
  ['a pi folder without package.json', undefined, '7.0.2'],
  ['a TypeScript that is too old', '1.12.0', '4.9.5'],
])('%s in the project is passed over for the download', (_name, pi, ts) => {
  const { write, cli } = createWorkspace();
  const modules = 'node_modules';
  write(`${modules}/@types/node/package.json`, {});
  write(`${modules}/typescript/package.json`, { version: ts });
  write(
    `${modules}/@earendil-works/pi-coding-agent/${pi ? 'package.json' : 'x'}`,
    { version: pi },
  );

  const { stdout } = cli(
    'check',
    '--approve',
    write('.pi/extensions/a.ts', 'export default () => {};'),
  );

  expect(stdout).toBe('No problems found.\n');
});

test('a command that cannot be started is explained', () => {
  const { stderr } = createWorkspace().cli('doctor', '--pi', './gone');

  expect(stderr).toContain('ENOENT');
});

test.each(['load', 'trace'])(
  '%s runs an extension outside a pi folder',
  (command) => {
    const { write, cli } = createWorkspace();
    const file = write(
      'loose.ts',
      extension('pi.on("session_start", () => {});'),
    );

    const { stdout, stderr, status } = cli(command, file);

    expect({ stderr, status }).toEqual({ stderr: '', status: 0 });
    expect(stdout).toContain(command === 'load' ? 'Loaded 1' : 'session_start');
  },
);
