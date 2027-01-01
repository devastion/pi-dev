import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { createWorkspace } from './support/workspace.ts';
import type { Workspace } from './support/workspace.ts';

const command = (name: string) =>
  `export default function (pi: import("@earendil-works/pi-coding-agent").ExtensionAPI) {\n pi.registerCommand("${name}", { description: "x", handler: async () => {} });\n}\n`;
const marking = (marker: string, name: string) =>
  `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "");\n${command(name)}`;
const occurrences = (text: string, part: string) => text.split(part).length - 1;

const trust = ({ project, write }: Workspace) =>
  write('~/trust.json', { [project]: true });

function listedSettings(workspace: Workspace): string {
  const { project, write } = workspace;
  const marker = join(project, 'started');
  write('.pi/settings.json', {
    packages: ['npm:not-installed-thing'],
    skills: ['./nope'],
    extensions: ['./missing.ts', './real.ts'],
  });
  write('.pi/real.ts', marking(marker, 'real'));
  return marker;
}

const expectThreeMissing = (stdout: string) => {
  expect(stdout).toContain('npm:not-installed-thing');
  expect(stdout).toContain('missing path ./nope');
  expect(stdout).toContain('missing path ./missing.ts');
};

test('doctor reports what settings list and starts the listed extensions', () => {
  const workspace = createWorkspace();
  const marker = listedSettings(workspace);
  trust(workspace);

  const { stdout, status } = workspace.cli('doctor', '--load');

  expectThreeMissing(stdout);
  expect(stdout).toContain('Commands: real.');
  expect(existsSync(marker)).toBe(true);
  expect(status).toBe(1);
});

test('doctor does not start what the settings of an undecided project list', () => {
  const workspace = createWorkspace();
  const marker = listedSettings(workspace);

  const { stdout } = workspace.cli('doctor', '--load');

  expectThreeMissing(stdout);
  expect(stdout).toContain('1 extension(s) were not started');
  expect(stdout).toContain('/trust');
  expect(existsSync(marker)).toBe(false);
});

test('doctor --load starts what user settings list, whatever the project trust', () => {
  const { write, cli } = createWorkspace();
  write('.pi/settings.json', {});
  write('~/settings.json', { extensions: ['./mine.ts'] });
  write('~/mine.ts', command('mine'));

  const { stdout } = cli('doctor', '--load');

  expect(stdout).toContain('Commands: mine.');
});

test('doctor never runs the npmCommand of an undecided project', () => {
  const workspace = createWorkspace();
  const { project, write, cli } = workspace;
  const marker = join(project, 'npm-ran');
  write('~/settings.json', { packages: ['npm:not-installed-user-thing'] });
  write('.pi/settings.json', {
    npmCommand: ['sh', '-c', `touch '${marker}'`],
    packages: ['npm:not-installed-thing'],
  });

  const { stdout } = cli('doctor', '--load');

  expect(stdout).toContain('npm:not-installed-thing');
  expect(existsSync(marker)).toBe(false);

  trust(workspace);
  cli('doctor');

  expect(existsSync(marker)).toBe(true);
});

test('doctor loads no code of a package an undecided project declares', () => {
  const { project, write, cli } = createWorkspace();
  const marker = join(project, 'started');
  write('.pi/settings.json', { packages: ['../tools'] });
  write('tools/package.json', { name: 'tools', keywords: ['pi-package'] });
  write('tools/extensions/a.ts', marking(marker, 'a'));

  const { stdout } = cli('doctor', '--load');

  expect(stdout).toContain('1 extension(s) were not started');
  expect(existsSync(marker)).toBe(false);
});

test('doctor --load starts the extensions of a local package but of no installed one', () => {
  const workspace = createWorkspace();
  const { write, cli } = workspace;
  trust(workspace);
  write('.pi/settings.json', { packages: ['../tools', 'npm:other'] });
  write('tools/extensions/a.ts', command('local'));
  write('.pi/npm/node_modules/other/package.json', { version: '1.0.0' });
  write('.pi/npm/node_modules/other/extensions/b.ts', command('installed'));

  const { stdout, status } = cli('doctor', '--load');

  expect(stdout).toContain('Commands: local.');
  expect(status).toBe(0);
});

const BROKEN_SKILL = '---\nname: a\n---\nx';

test('problems inside an installed package are one warning', () => {
  const { write, cli } = createWorkspace();
  write('~/settings.json', { packages: ['npm:other'] });
  write('~/npm/node_modules/other/package.json', { version: '1.0.0' });
  write('~/npm/node_modules/other/skills/a/SKILL.md', BROKEN_SKILL);
  write('~/npm/node_modules/other/skills/b/SKILL.md', BROKEN_SKILL);

  const { stdout, status } = cli('doctor');

  expect(stdout).toContain('2 errors inside this installed package');
  expect(occurrences(stdout, 'warning: ')).toBe(1);
  expect(stdout).not.toContain('error: ');
  expect(status).toBe(0);
});

test("problems inside a local package are the user's own", () => {
  const { write, cli } = createWorkspace();
  write('~/settings.json', { packages: ['./mine'] });
  write('~/mine/skills/a/SKILL.md', BROKEN_SKILL);
  write('~/mine/package.json', {
    pi: { skills: ['./skills'], prompts: ['./gone'] },
  });

  const { stdout, status } = cli('doctor');

  expect(stdout).toContain('no description');
  expect(stdout).toContain('missing path ./gone');
  expect(status).toBe(1);
});

test('doctor checks the files that settings list', () => {
  const { write, cli } = createWorkspace();
  write('.pi/settings.json', {
    skills: ['../shared-skills'],
    extensions: ['./tool.ts'],
  });
  write('shared-skills/a/SKILL.md', BROKEN_SKILL);
  write('.pi/tool.ts', 'const a: number = "x"; export default () => a;');

  const { stdout } = cli('doctor');

  expect(stdout).toContain('no description');
  expect(stdout).toContain("not assignable to type 'number'");
  expect(stdout).not.toContain('pi does not find this extension');
});

test('doctor reports a file that is reachable twice only once', () => {
  const { write, cli } = createWorkspace();
  write('.pi/settings.json', {
    packages: ['..'],
    skills: ['./skills'],
    extensions: ['./extensions/a.ts'],
  });
  write('package.json', { pi: { prompts: ['./gone'] } });
  write('.pi/skills/a/SKILL.md', BROKEN_SKILL);
  write(
    '.pi/extensions/a.ts',
    'const a: number = "x"; export default () => a;',
  );

  const { stdout } = cli('doctor');

  expect(occurrences(stdout, 'no description, so pi')).toBe(1);
  expect(occurrences(stdout, "to type 'number'")).toBe(1);
  expect(occurrences(stdout, 'missing path ./gone')).toBe(1);
});

test('a project entry that filters or replaces a user package is not missing', () => {
  const workspace = createWorkspace();
  const { write, cli } = workspace;
  trust(workspace);
  write('~/settings.json', {
    packages: ['npm:filtered', 'npm:replaced@1.0.0'],
  });
  write('~/npm/node_modules/filtered/package.json', { version: '1.0.0' });
  write('.pi/npm/node_modules/replaced/package.json', { version: '2.0.0' });
  write('.pi/settings.json', {
    packages: [{ source: 'npm:filtered', autoload: false }, 'npm:replaced'],
  });

  expect(cli('doctor').stdout).not.toContain('is not installed');
});

test('doctor still runs its other checks when pi cannot list what it loads', () => {
  const { write, cli } = createWorkspace();
  write('~/settings.json', { packages: [5] });

  const { stdout, status } = cli('doctor');

  expect(stdout).toContain('pi could not list what it loads here');
  expect(stdout).toContain('/packages/0');
  expect(status).toBe(1);
});
