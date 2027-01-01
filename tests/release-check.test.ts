import { existsSync, mkdirSync, readdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test } from 'vite-plus/test';
import { parseJson } from '../extensions/json.ts';
import type { JsonObject } from '../extensions/json.ts';
import { launchers } from './support/launchers.ts';
import { startRpcPi } from './support/rpc-pi.ts';
import type { RpcPi } from './support/rpc-pi.ts';
import { createWorkspace } from './support/workspace.ts';
import type { Workspace } from './support/workspace.ts';

const extension = (body = '', imports = '') =>
  `${imports}export default function (pi: import("@earendil-works/pi-coding-agent").ExtensionAPI) {\n${body}\n}\n`;
const command = (name: string) =>
  `pi.registerCommand("${name}", { description: "x", handler: async () => {} });`;

const MANIFEST = {
  name: 'my-tools',
  version: '1.2.0',
  type: 'module',
  license: 'MIT',
  keywords: ['pi-package'],
};

function createPackage(
  manifest: JsonObject = {},
  env: NodeJS.ProcessEnv = {},
): Workspace {
  const workspace = createWorkspace({
    npm_config_offline: 'true',
    NPM_CONFIG_IGNORE_SCRIPTS: 'false',
    ...env,
  });
  workspace.write('package.json', { ...MANIFEST, ...manifest });
  workspace.write('README.md', '# my-tools\n');
  workspace.write('extensions/hello.ts', extension(command('hello')));
  return workspace;
}

test('release accepts a package that installs and loads from its archive', () => {
  const temporary = createWorkspace().project;
  const { write, cli, project } = createPackage({}, { TMPDIR: temporary });
  write('skills/a/SKILL.md', '---\nname: a\ndescription: x\n---\nx');

  const { stdout, status } = cli('release');

  expect(stdout).toContain('Packed my-tools@1.2.0');
  expect(stdout).toContain('Loaded 1 extension(s)');
  expect(stdout).toContain('Commands: hello.');
  expect(stdout).toContain('Nothing was published.');
  expect(stdout).not.toContain('error:');
  expect(status).toBe(0);
  expect(
    readdirSync(temporary).filter((name) => name.startsWith('pi-dev-')),
  ).toEqual([]);
  expect(readdirSync(project).filter((name) => name.endsWith('.tgz'))).toEqual(
    [],
  );
});

test('release reports a resource that the archive leaves out', () => {
  const { write, cli } = createPackage({
    files: ['extensions'],
    pi: {
      extensions: ['./extensions'],
      skills: ['./skills'],
    },
  });
  write('skills/a/SKILL.md', '---\nname: a\ndescription: x\n---\nx');

  const { stdout, status } = cli('release');

  expect(stdout).toMatch(/error: .*skills\/a\/SKILL\.md: .*not in the npm/);
  expect(stdout).toContain('missing path ./skills');
  expect(status).toBe(1);
});

test('release does not miss files that pi would not load', () => {
  const { write, cli } = createPackage({
    files: ['extensions', '!extensions/old.ts', '!extensions/hello.test.ts'],
    pi: { extensions: ['./extensions', '!extensions/old.ts'] },
  });
  write('extensions/old.ts', extension(command('old')));
  write('extensions/hello.test.ts', 'export {};');

  const { stdout } = cli('release');

  expect(stdout).toContain('pi loads this test as an extension');
  expect(stdout).not.toContain('not in the npm');
});

test('release reports secrets, local config and tests in the archive', () => {
  const { write, cli } = createPackage();
  write('.env', 'TOKEN=x');
  write('.env.example', 'TOKEN=');
  write('auth.json', {});
  write(
    'certs/server.pem',
    '-----BEGIN RSA PRIVATE KEY-----\nx\n-----END RSA PRIVATE KEY-----\n',
  );
  write('certs/public.pem', '-----BEGIN CERTIFICATE-----\nx\n');
  write('.pi/settings.json', {});
  write('tests/hello.ts', 'export {};');
  write('skills/a/SKILL.md', '---\nname: a\ndescription: x\n---\nx');
  write('skills/a/assets/example.test.ts', 'export {};');

  const { stdout, status } = cli('release');

  expect(stdout).toMatch(/error: .*\/\.env: .*secret/);
  expect(stdout).toMatch(/error: .*auth\.json: .*secret/);
  expect(stdout).toMatch(/error: .*server\.pem: .*secret/);
  expect(stdout).toMatch(/warning: .*settings\.json: .*local config/);
  expect(stdout).toMatch(/warning: .*tests\/hello\.ts: .*test/);
  expect(stdout).not.toContain('.env.example');
  expect(stdout).not.toContain('public.pem');
  expect(stdout).not.toContain('example.test.ts');
  expect(status).toBe(1);
});

test.each([
  [
    'a dependency that is only a dev dependency',
    { devDependencies: { 'pi-dev-missing-fixture': '1.0.0' } },
    'import "pi-dev-missing-fixture";\n',
  ],
  [
    'a file that the archive leaves out',
    { files: ['extensions'] },
    'import "../helper.ts";\n',
  ],
])('release loads the packed copy, so it finds %s', (_name, manifest, line) => {
  const { write, cli } = createPackage(manifest);
  write('helper.ts', 'export {};');
  write('node_modules/pi-dev-missing-fixture/package.json', {
    name: 'pi-dev-missing-fixture',
    version: '1.0.0',
  });
  write('node_modules/pi-dev-missing-fixture/index.js', '');
  write('extensions/hello.ts', extension('', line));

  const { stdout, status } = cli('release');

  expect(stdout).toContain('in the packed copy:');
  expect(stdout).not.toContain('pi-dev-release-');
  expect(status).toBe(1);
});

test('release runs prepack, so a package can build what it ships', () => {
  const { write, cli } = createPackage({
    files: ['dist'],
    pi: { extensions: ['./dist'] },
    scripts: { prepack: 'node build.mjs' },
  });
  write(
    'build.mjs',
    `import { mkdirSync, writeFileSync } from "node:fs";\nmkdirSync("dist", { recursive: true });\nwriteFileSync("dist/index.js", 'export default (pi) => { ${command('built')} };');\n`,
  );

  const { stdout, status } = cli('release');

  expect(stdout).toContain('Commands: built.');
  expect(status).toBe(0);
});

test('release follows an npm configuration that turns scripts off', () => {
  const { write, cli, project } = createPackage(
    {
      bin: './dist/cli.mjs',
      files: ['dist', 'extensions'],
      scripts: { prepack: 'node build.mjs' },
    },
    { NPM_CONFIG_IGNORE_SCRIPTS: 'true' },
  );
  write(
    'build.mjs',
    "import { mkdirSync, writeFileSync } from 'node:fs'; mkdirSync('dist'); writeFileSync('dist/cli.mjs', '');",
  );

  const { stdout, status } = cli('release');

  expect(existsSync(join(project, 'dist'))).toBe(false);
  expect(stdout).toMatch(/warning: .*ignore-scripts.*prepack/);
  expect(stdout).toMatch(/error: .*"bin" points to \.\/dist\/cli\.mjs/);
  expect(status).toBe(1);
});

test('release reports a prepack script that fails', () => {
  const { cli } = createPackage({
    scripts: { prepack: 'node -e "process.exit(3)"' },
  });

  const { stdout, status } = cli('release');

  expect(stdout).toContain('npm pack failed');
  expect(status).toBe(1);
});

test('release --json stays one document when a script prints', () => {
  const { cli } = createPackage({
    scripts: { prepack: 'node -e "console.log(\'building\')"' },
  });

  const { stdout, status } = cli('release', '--json');

  expect(parseJson(stdout)).toMatchObject({
    ok: true,
    text: expect.stringContaining('Commands: hello.'),
  });
  expect(status).toBe(0);
});

test('release needs a version before it can pack', () => {
  const { cli } = createPackage({ version: undefined });

  const { stdout, status } = cli('release');

  expect(stdout).toContain('no "version"');
  expect(stdout).toContain('Nothing was packed.');
  expect(status).toBe(1);
});

test('release reports what is wrong with the package metadata', () => {
  const workspace = createWorkspace({ npm_config_offline: 'true' });
  const { write, cli } = workspace;
  write('tool/package.json', {
    name: 'tool',
    version: '2.0.0',
    private: true,
    pi: {},
    bin: { tool: './cli.ts' },
  });
  write('tool/cli.ts', '');
  write('tool/CHANGELOG.md', '## [1.9.0]\n');

  const { stdout, status } = cli('release', 'tool');

  expect(stdout).toContain('no heading for 2.0.0');
  expect(stdout).toContain('Node.js does not run TypeScript');
  expect(stdout).toContain('npm refuses to publish');
  expect(stdout).toContain('no README');
  expect(stdout).toContain('no license');
  expect(status).toBe(1);
});

test('release accepts a changelog heading and a license file', () => {
  const { write, cli } = createPackage({ license: undefined });
  write('LICENSE', 'MIT');
  write('CHANGELOG.md', '## 1.2.0 - 2026-01-01\n');

  const { stdout } = cli('release');

  expect(stdout).not.toContain('heading');
  expect(stdout).not.toContain('no license');
});

test('release checks a package whose devEngines name another manager', () => {
  const { cli } = createPackage({
    devEngines: { packageManager: { name: 'pnpm', version: '12.0.0' } },
  });

  const { stdout, status } = cli('release');

  expect(stdout).toContain('npm refuses to pack or publish');
  expect(stdout).toContain('Loaded 1 extension(s)');
  expect(status).toBe(0);
});

test('release says that npm is missing', () => {
  const bin = join(createWorkspace().project, 'bin');
  mkdirSync(bin);
  symlinkSync(process.execPath, join(bin, 'node'));
  const { cli } = createPackage({}, { PATH: bin });

  const { stderr, status } = cli(
    'release',
    '--pi',
    fileURLToPath(new URL('../node_modules/.bin/pi', import.meta.url)),
  );

  expect(stderr).toContain('npm is not on PATH');
  expect(status).toBe(2);
});

test.each([
  [[], 'gone', 'package.json'],
  [['a', 'b'], undefined, 'one folder'],
])('release refuses %s %s', (args, missing, expected) => {
  const { stderr, status } = createWorkspace().cli(
    'release',
    ...args,
    ...(missing ? [missing] : []),
  );

  expect(stderr).toContain(expected);
  expect(status).toBe(2);
});

const EXTENSIONS = [
  '../extensions/index.ts',
  'fixtures/editing-extension.ts',
].map((path) => fileURLToPath(new URL(path, import.meta.url)));

let pi: RpcPi | undefined;
afterEach(() => pi?.stop());

describe.each(launchers)('with %s', (_name, launcher) => {
  test('/pi-dev release runs code only after the user agrees', async () => {
    const { project } = createPackage({
      scripts: { prepack: "node -e \"require('fs').writeFileSync('ran','')\"" },
    });
    const running = startRpcPi(launcher, EXTENSIONS, 'other');
    pi = running;
    running.send({ type: 'prompt', message: `/pi-dev release ${project}` });
    const question = await running.next(({ method }) => method === 'confirm');
    running.send({
      type: 'extension_ui_response',
      id: question.id,
      confirmed: false,
    });

    const { message } = await running.next(({ method }) => method === 'notify');

    expect(message).toContain('has not allowed');
    expect(existsSync(join(project, 'ran'))).toBe(false);
  });

  test('/pi-dev release reports on a package the user allowed', async () => {
    const { project } = createPackage();
    const running = startRpcPi(launcher, EXTENSIONS, 'other');
    pi = running;
    running.send({ type: 'prompt', message: `/pi-dev release ${project}` });
    const question = await running.next(({ method }) => method === 'confirm');
    running.send({
      type: 'extension_ui_response',
      id: question.id,
      confirmed: true,
    });

    const { message } = await running.next(
      (request) => request.message?.includes('Nothing was') === true,
    );

    expect(message).toContain('Packed my-tools@1.2.0');
    expect(message).toContain('Commands: hello.');
  });
});
