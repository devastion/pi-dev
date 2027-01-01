import { chmodSync, existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vite-plus/test';
import { runningPi } from '../extensions/runtime/running-pi.ts';
import { createWorkspace } from './support/workspace.ts';
import type { Workspace } from './support/workspace.ts';

const marking = (marker: string, name: string) =>
  `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "");\nexport default function (pi: import("@earendil-works/pi-coding-agent").ExtensionAPI) {\n pi.registerCommand("${name}", { description: "x", handler: async () => {} });\n}\n`;

function projectTypeScript({ project, write }: Workspace): string {
  const marker = join(project, 'typescript-ran');
  write('node_modules/@earendil-works/pi-coding-agent/package.json', {
    version: runningPi().version,
  });
  for (const name of [
    '@types/node',
    'typebox',
    '@earendil-works/pi-ai',
    '@earendil-works/pi-agent-core',
    '@earendil-works/pi-tui',
  ]) {
    write(`node_modules/${name}/package.json`, {});
  }
  write('node_modules/typescript/package.json', { version: '7.0.2' });
  write(
    'node_modules/typescript/bin/tsc',
    `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "")`,
  );
  write('.pi/extensions/a.ts', 'export default () => {};\n');
  return marker;
}

const TRUSTED: Array<[string, (workspace: Workspace) => Array<string>]> = [
  ['--approve', () => ['--approve']],
  [
    'a saved decision for a parent',
    ({ project, write }) => {
      write('~/trust.json', { [join(project, '..')]: true });
      return [];
    },
  ],
  [
    'defaultProjectTrust "always"',
    ({ write }) => {
      write('~/settings.json', { defaultProjectTrust: 'always' });
      return [];
    },
  ],
];

const UNTRUSTED: Array<[string, (workspace: Workspace) => void]> = [
  ['no decision', () => {}],
  [
    'a saved "do not trust" over defaultProjectTrust "always"',
    ({ project, write }) => {
      write('~/settings.json', { defaultProjectTrust: 'always' });
      write('~/trust.json', { [project]: false });
    },
  ],
  [
    'a trust file pi cannot read',
    ({ project, write }) => {
      write('~/trust.json', { [project]: true, '/elsewhere': 'yes' });
    },
  ],
];

describe.each(UNTRUSTED)('with %s', (_name, decide) => {
  test.each([
    ['doctor'],
    ['check', '.pi/extensions/a.ts'],
    ['new', 'extension', 'b'],
  ])("%s does not run the project's TypeScript", (...args) => {
    const workspace = createWorkspace();
    const marker = projectTypeScript(workspace);
    decide(workspace);

    workspace.cli(...args);

    expect(existsSync(marker)).toBe(false);
  });
});

test.each(TRUSTED)("%s lets the project's TypeScript run", (_name, trust) => {
  const workspace = createWorkspace();
  const marker = projectTypeScript(workspace);

  workspace.cli('check', '.pi/extensions/a.ts', ...trust(workspace));

  expect(existsSync(marker)).toBe(true);
});

test('missing types name --approve', () => {
  const { write, cli } = createWorkspace({ PI_DEV_CACHE_DIR: '/nonexistent' });
  write('.pi/extensions/a.ts', 'export default () => {};\n');

  expect(cli('check', '.pi/extensions/a.ts').stdout).toContain('--approve');
});

function projectPi(): Workspace & { marker: string } {
  const workspace = createWorkspace({ PATH: '/usr/bin:/bin' });
  const marker = join(workspace.project, 'pi-ran');
  const pi = workspace.write(
    'node_modules/.bin/pi',
    `#!/bin/sh\ntouch '${marker}'\n`,
  );
  chmodSync(pi, 0o755);
  return { ...workspace, marker };
}

test.each([
  ['doctor'],
  ['check', 'package.json'],
  ['changelog', '--from', '1.11.0'],
])("%s does not run an untrusted project's pi", (...args) => {
  const { write, cli, marker } = projectPi();
  write('package.json', { pi: {} });

  const { stderr, status } = cli(...args);

  expect(existsSync(marker)).toBe(false);
  expect(stderr).toContain('--approve');
  expect(status).toBe(2);
});

test.each([
  ['ancestor', '.'],
  ['link', 'link'],
])(
  "the project's pi does not run through a PATH set by npx (%s)",
  (_name, prefix) => {
    const env: NodeJS.ProcessEnv = {};
    const { project, write, cliIn } = createWorkspace(env);
    const marker = join(project, 'pi-ran');
    chmodSync(
      write('node_modules/.bin/pi', `#!/bin/sh\ntouch '${marker}'\n`),
      0o755,
    );
    const inner = join(project, 'packages', 'a');
    mkdirSync(inner, { recursive: true });
    symlinkSync(project, join(project, 'link'));
    const bin = join(project, prefix, 'node_modules', '.bin');

    env.PATH = `${bin}:/usr/bin:/bin`;

    const { status } = cliIn(inner, 'doctor');

    expect(existsSync(marker)).toBe(false);
    expect(status).toBe(2);
  },
);

test("--approve runs the project's pi when none is on PATH", () => {
  const { cli, marker } = projectPi();

  cli('doctor', '--approve');

  expect(existsSync(marker)).toBe(true);
});

function extensionsOfBothKinds({ project, write }: Workspace): Array<string> {
  const markers = [join(project, 'auto'), join(project, 'packaged')];
  write('package.json', { pi: { extensions: ['./src/b.ts'] } });
  write('.pi/extensions/a.ts', marking(markers[0] ?? '', 'auto'));
  write('src/b.ts', marking(markers[1] ?? '', 'packaged'));
  return markers;
}

test.each(UNTRUSTED)(
  'doctor --load with %s starts no extension of the project',
  (_name, decide) => {
    const workspace = createWorkspace();
    const markers = extensionsOfBothKinds(workspace);
    workspace.write('~/extensions/mine.ts', 'export default () => {};\n');
    decide(workspace);

    const { stdout } = workspace.cli('doctor', '--load');

    expect(markers.filter((marker) => existsSync(marker))).toEqual([]);
    expect(stdout).toContain('2 extension(s) were not started');
    expect(stdout).toContain('--approve');
    expect(stdout).toContain('Loaded 1 extension(s)');
  },
);

test('doctor --load does not take a folder with nothing to trust as trusted', () => {
  const { project, write, cli } = createWorkspace();
  const marker = join(project, 'started');
  write('package.json', { pi: {} });
  write('extensions/a.ts', marking(marker, 'a'));

  const { stdout } = cli('doctor', '--load');

  expect(existsSync(marker)).toBe(false);
  expect(stdout).toContain('1 extension(s) were not started');
});

test('doctor --load --approve starts the extensions of the project', () => {
  const workspace = createWorkspace();
  const markers = extensionsOfBothKinds(workspace);

  const { stdout } = workspace.cli('doctor', '--load', '--approve');

  expect(markers.filter((marker) => existsSync(marker))).toEqual(markers);
  expect(stdout).toContain('Loaded 2 extension(s)');
});
