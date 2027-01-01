import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { createWorkspace } from './support/workspace.ts';

test.each([
  ['git:https://user:SECRET@github.com/o/r', 'github.com/o/r'],
  ['https://SECRET@github.com/o/r', 'github.com/o/r'],
  ['git:user:SECRET@github.com/o/r', 'github.com/o/r'],
  ['git:git@github.com:o/r', 'git@github.com:o/r'],
])('a package that is not installed is named without %s', (source, shown) => {
  const { write, cli } = createWorkspace();
  write('~/settings.json', { packages: [source] });

  for (const format of [[], ['--json'], ['--github']]) {
    const { stdout, stderr } = cli('doctor', ...format);

    expect(stdout).toContain('is not installed');
    expect(stdout).toContain(shown);
    expect(`${stdout}${stderr}`).not.toContain('SECRET');
  }
});

test('problems inside an installed git package do not name its token', () => {
  const { write, cli } = createWorkspace();
  write('~/settings.json', {
    packages: ['git:https://user:SECRET@github.com/o/r'],
  });
  write('~/git/github.com/o/r/skills/a/SKILL.md', '---\nname: a\n---\nx');

  const { stdout } = cli('doctor');

  expect(stdout).toContain('inside this installed package');
  expect(stdout).not.toContain('SECRET');
});

test.each([['npm:other@2'], ['npm:other@1.0.1'], ['npm:other@^1.1.0']])(
  'doctor reports that %s does not match the installed version',
  (source) => {
    const { write, cli } = createWorkspace();
    write('~/settings.json', { packages: [source] });
    write('~/npm/node_modules/other/package.json', { version: '1.0.0' });

    const { stdout, status } = cli('doctor');

    expect(stdout).toContain(
      `${source} does not match the installed version 1.0.0`,
    );
    expect(stdout).toContain(`pi install ${source}`);
    expect(status).toBe(0);
  },
);

test('doctor tells how to install the declared version in the project', () => {
  const { write, cli } = createWorkspace();
  write('.pi/settings.json', { packages: ['npm:other@2'] });
  write('.pi/npm/node_modules/other/package.json', { version: '1.0.0' });

  expect(cli('doctor', '--approve').stdout).toContain(
    'pi install npm:other@2 -l',
  );
});

test.each([
  ['npm:other'],
  ['npm:other@1'],
  ['npm:other@1.0.0'],
  ['npm:other@^1.0.0'],
])('doctor accepts %s with version 1.0.0 installed', (source) => {
  const { write, cli } = createWorkspace();
  write('~/settings.json', { packages: [source] });
  write('~/npm/node_modules/other/package.json', { version: '1.0.0' });

  expect(cli('doctor').stdout).toContain('No problems found.');
});

test.each([
  ['check', '.pi/prompts/pr.md'],
  ['new', 'prompt', 'review'],
])('%s does not ask npm where packages are installed', (...args) => {
  const { project, write, cli } = createWorkspace();
  const marker = join(project, 'npm-ran');
  write('~/settings.json', {
    npmCommand: ['sh', '-c', `touch '${marker}'`],
    packages: ['npm:not-installed-thing'],
  });
  write('.pi/prompts/pr.md', '---\ndescription: x\n---\nx');

  const { status } = cli(...args);

  expect(status).toBe(0);
  expect(existsSync(marker)).toBe(false);
});

test('doctor shows the system prompt that an undecided project leaves in place', () => {
  const { write, cli } = createWorkspace();
  const own = write('~/SYSTEM.md', 'Be brief.');
  const project = write('.pi/SYSTEM.md', 'Be kind.');

  const { stdout } = cli('doctor');

  expect(stdout).toContain(`user instructions: ${own}`);
  expect(stdout).toContain(`warning: ${own}: replaces pi's own system prompt`);
  expect(stdout).not.toContain(`instructions: ${project}`);
});

test('doctor --approve shows the system prompt of the project', () => {
  const { write, cli } = createWorkspace();
  const own = write('~/SYSTEM.md', 'Be brief.');
  const project = write('.pi/SYSTEM.md', 'Be kind.');

  const { stdout } = cli('doctor', '--approve');

  expect(stdout).toContain(`project instructions: ${project}`);
  expect(stdout).not.toContain(`instructions: ${own}`);
  expect(stdout).toContain('(trusted)');
});
