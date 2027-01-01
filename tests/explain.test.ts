import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { createWorkspace } from './support/workspace.ts';
import type { Workspace } from './support/workspace.ts';

const skill = (name: string, extra = '') =>
  `---\nname: ${name}\ndescription: x\n${extra}---\nx`;

function twoSkills(): Workspace {
  const workspace = createWorkspace();
  workspace.write('~/skills/same/SKILL.md', skill('same'));
  workspace.write('.pi/skills/same/SKILL.md', skill('same'));
  return workspace;
}

test('explain shows every candidate of a name, which wins and how to change it', () => {
  const { project, agent, cli } = twoSkills();

  const { stdout, status } = cli('explain', 'same', '--approve');

  const winner = join(project, '.pi', 'skills', 'same', 'SKILL.md');
  expect(stdout).toContain(`${winner}\n  skill, active, project`);
  expect(stdout).toContain(
    `${join(agent, 'skills', 'same', 'SKILL.md')}\n  skill, shadowed, user`,
  );
  expect(stdout).toContain(`Why: ${winner} has the same name and comes first`);
  expect(stdout).toContain('Change: turn off the winner with "pi config"');
  expect(status).toBe(0);
});

test('explain says that an untrusted project file is skipped', () => {
  const { cli } = twoSkills();

  const { stdout } = cli('explain', 'same');

  expect(stdout).toContain('skill, untrusted, project');
  expect(stdout).toContain('skill, active, user');
  expect(stdout).toContain('/trust');
});

test('explain names the exclusion behind a disabled skill', () => {
  const { write, cli } = createWorkspace();
  write('~/skills/off/SKILL.md', skill('off'));
  write('~/settings.json', { skills: ['-skills/off/SKILL.md'] });

  const { stdout } = cli('explain', 'off');

  expect(stdout).toContain('skill, disabled, user');
  expect(stdout).toContain('"-skills/off/SKILL.md"');
});

test('explain points at the project file that turns an MCP server off', () => {
  const { project, write, cli } = createWorkspace();
  write('~/mcp.json', { mcpServers: { docs: { url: 'https://a' } } });
  write('.pi/mcp.json', { mcpServers: { docs: { enabled: false } } });

  const { stdout } = cli('explain', 'mcp:docs', '--approve');

  expect(stdout).toContain('mcp-server, disabled, user');
  expect(stdout).toContain(
    `Change: set "enabled": true for it in ${join(project, '.pi', 'mcp.json')}`,
  );
});

test('explain notes that the model is not told about a manual skill', () => {
  const { write, cli } = createWorkspace();
  write(
    '~/skills/manual/SKILL.md',
    skill('manual', 'disable-model-invocation: true\n'),
  );

  expect(cli('explain', 'manual').stdout).toContain('/skill:manual');
});

test('explain shows all kinds of a name and narrows to one', () => {
  const { write, cli } = createWorkspace();
  write('~/skills/night/SKILL.md', skill('night'));
  write('~/themes/night.json', { name: 'night' });

  const all = cli('explain', 'night').stdout;
  const themes = cli('explain', 'theme:night').stdout;

  expect(all).toContain('skill, active');
  expect(all).toContain('theme, active');
  expect(themes).toContain('theme, active');
  expect(themes).not.toContain('skill, active');
});

test.each([
  ['without trust', [], 'Applies: false, from the user file'],
  ['with trust', ['--approve'], 'Applies: true, from the project file'],
])('explain says which settings file applies %s', (_name, flags, applies) => {
  const { write, cli } = createWorkspace();
  write('~/settings.json', { compaction: { enabled: false } });
  write('.pi/settings.json', { compaction: { enabled: true } });

  const { stdout } = cli('explain', 'compaction.enabled', ...flags);

  expect(stdout).toContain('user file');
  expect(stdout).toContain('project file');
  expect(stdout).toContain(applies);
  expect(stdout).toContain('command-line flag');
});

test('explain says that a project cannot set a user-only setting', () => {
  const { write, cli } = createWorkspace();
  write('.pi/settings.json', { defaultProjectTrust: 'always' });

  const { stdout } = cli('explain', 'defaultProjectTrust', '--approve');

  expect(stdout).toContain('pi reads it only from the user file');
  expect(stdout).toContain('Applies: "ask", pi\'s default');
});

test('explain adds project tool changes to the user selection', () => {
  const { write, cli } = createWorkspace();
  write('~/settings.json', { defaultTools: ['read'] });
  write('.pi/settings.json', { defaultTools: ['+grep'] });

  expect(cli('explain', 'defaultTools', '--approve').stdout).toContain(
    'Applies: ["read","+grep"], from both files',
  );
});

test.each([
  ['httpProxy', { httpProxy: 'http://me:hunter2@proxy' }],
  ['npmCommand', { npmCommand: ['npm', '--//r/:_authToken=hunter2'] }],
  ['myExtension', { myExtension: { key: 'hunter2' } }],
  ['retry', { retry: { apiKey: 'hunter2' } }],
  ['packages', { packages: ['https://me:hunter2@host/repo'] }],
])('explain never prints a secret of %s', (key, settings) => {
  const { write, cli } = createWorkspace();
  write('~/settings.json', settings);

  const { stdout, status } = cli('explain', `setting:${key}`);

  expect(stdout).toContain(`setting ${key}`);
  expect(stdout).not.toContain('hunter2');
  expect(status).toBe(0);
});

test('explain reports a settings file pi cannot read without quoting it', () => {
  const { write, cli } = createWorkspace();
  write('~/settings.json', '{"theme": "a", "apiKey": hunter2}');

  const { stdout } = cli('explain', 'theme');

  expect(stdout).toContain('not valid JSON, so pi ignores the whole file');
  expect(stdout).not.toContain('hunter2');
});

test('explain suggests the setting that was meant', () => {
  const { write, cli } = createWorkspace();
  write('~/settings.json', { defaultTols: [] });

  expect(cli('explain', 'defaultTols').stdout).toContain(
    'does not document this setting. Did you mean "defaultTools"?',
  );
  expect(cli('explain', 'compaction.enable').stdout).toContain(
    'Close matches: compaction.enabled',
  );
});

test('explain offers close names, otherwise says what it searched', () => {
  const { write, cli } = createWorkspace();
  write('~/skills/release-notes/SKILL.md', skill('release-notes'));

  expect(cli('explain', 'release-note').stdout).toContain(
    'Close matches: release-notes',
  );
  const { stdout, status } = cli('explain', 'zzzzzzzz');
  expect(stdout).toContain('Nothing here is called "zzzzzzzz"');
  expect(stdout).toContain('Searched: ');
  expect(status).toBe(0);
});

test('explain finds settings entries and files that pi cannot load', () => {
  const { write, cli } = createWorkspace();
  write('~/settings.json', { skills: ['./gone'] });
  write('~/skills/empty/SKILL.md', '---\nname: empty\n---\nx');

  expect(cli('explain', 'gone').stdout).toContain(
    'skills lists missing path ./gone',
  );
  expect(cli('explain', 'empty').stdout).toContain('cannot load it');
});

test('explain on the command line leaves tools to a running pi', () => {
  const { stdout } = createWorkspace().cli('explain', 'tool:read');

  expect(stdout).toContain('/pi-dev explain tool:read');
});

test('explain needs a name', () => {
  expect(createWorkspace().cli('explain')).toMatchObject({ status: 2 });
});

test('explain shows an installed package by its name and what it provides', () => {
  const { write, cli } = createWorkspace();
  write('~/tools/package.json', { name: 'tools', pi: { skills: ['skills'] } });
  write('~/tools/skills/a/SKILL.md', skill('a'));
  write('~/settings.json', { packages: ['./tools'] });

  const { stdout } = cli('explain', 'tools');

  expect(stdout).toContain('package ./tools\n  installed, user, in ');
  expect(stdout).toContain('skill:a, active');
});

test('explain does not blame settings of a project that is not trusted', () => {
  const { write, cli } = createWorkspace();
  write('~/skills/mine/SKILL.md', skill('mine'));
  write('~/settings.json', { skills: ['!mine'] });
  const ignored = write('.pi/settings.json', { skills: ['!*'] });

  const { stdout } = cli('explain', 'mine');

  expect(stdout).toContain('skill, disabled, user');
  expect(stdout).toContain('"!mine"');
  expect(stdout).not.toContain(ignored);
});
