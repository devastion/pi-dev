import {
  fauxAssistantMessage,
  fauxText,
  fauxToolCall,
} from '@earendil-works/pi-ai';
import type { AgentSession } from '@earendil-works/pi-coding-agent';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import piDev from '../extensions/index.ts';
import { startSession } from './support/pi-session.ts';
import { createWorkspace } from './support/workspace.ts';

afterEach(() => vi.unstubAllEnvs());

const BROKEN = 'export default function () { throw new Error("no config"); }\n';
const SKILL =
  '---\nname: a\ndescription: Use for a\n---\nRead [b](references/b.md).\n';
const NOT_FOUND = 'pi does not find this extension';
const NOT_LOADED = 'pi loads only files directly inside prompts/';

const settings = (content: object) => ({
  '.pi/settings.json': JSON.stringify(content),
});
const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
  fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: 'toolUse' });
const write = (path: string, content: string) =>
  call('write', { path, content });
const bash = (command: string) => call('bash', { command });
const done = () => fauxAssistantMessage([fauxText('done')]);

const reports = (session: AgentSession) =>
  JSON.stringify(
    session.messages.filter(
      (message) =>
        message.role === 'custom' &&
        message.customType === 'pi-dev-finish-check',
    ),
  );

async function run(
  files: Record<string, string>,
  change: ReturnType<typeof call>,
) {
  const { session } = await startSession(
    piDev,
    [change, done(), done(), done()],
    files,
  );
  await session.prompt('go');
  return session;
}

const TEAM_PROMPT = {
  ...settings({ prompts: ['prompts/team'] }),
  '.pi/prompts/team/x.md': '---\ndescription: x\n---\nx',
};

const LISTED_MAIN = {
  ...settings({ extensions: ['extensions/foo/main.ts'] }),
  '.pi/extensions/foo/main.ts':
    'import { run } from "./util.ts";\nexport default () => run();\n',
  '.pi/extensions/foo/util.ts': 'export const run = () => {};\n',
};

test.each([
  ['a listed prompt folder', TEAM_PROMPT, ['.pi/prompts/team/x.md']],
  [
    'a listed extension and its helper',
    LISTED_MAIN,
    ['.pi/extensions/foo/main.ts', '.pi/extensions/foo/util.ts'],
  ],
  [
    'a listed extension outside .pi',
    {
      ...settings({ extensions: ['../tools/ext.ts'] }),
      'tools/ext.ts': 'export default () => {};\n',
    },
    ['tools/ext.ts'],
  ],
])('doctor and check accept %s', (_case, files, paths) => {
  const { write: add, cli } = createWorkspace();
  for (const [path, content] of Object.entries(files)) {
    add(path, content);
  }

  for (const { stdout, status } of [cli('check', ...paths), cli('doctor')]) {
    expect(stdout).not.toContain(NOT_LOADED);
    expect(stdout).not.toContain(NOT_FOUND);
    expect(status).toBe(0);
  }
});

test.each([
  [
    'a prompt in a listed folder',
    TEAM_PROMPT,
    write('.pi/prompts/team/x.md', TEAM_PROMPT['.pi/prompts/team/x.md']),
  ],
  [
    'a listed extension',
    LISTED_MAIN,
    write(
      '.pi/extensions/foo/main.ts',
      LISTED_MAIN['.pi/extensions/foo/main.ts'],
    ),
  ],
])('editing %s raises no problem', async (_case, files, edit) => {
  const session = await run(files, edit);

  expect(JSON.stringify(session.messages)).not.toContain(NOT_LOADED);
  expect(JSON.stringify(session.messages)).not.toContain(NOT_FOUND);
});

test.each([
  ['listed inside .pi', LISTED_MAIN, '.pi/extensions/foo/main.ts'],
  [
    'listed outside .pi',
    {
      ...settings({ extensions: ['../tools/ext.ts'] }),
      'tools/ext.ts': 'export default () => {};\n',
    },
    'tools/ext.ts',
  ],
  [
    'in a listed local package',
    {
      ...settings({ packages: ['../tools'] }),
      'tools/package.json': '{"name": "tools", "keywords": ["pi-package"]}',
    },
    'tools/extensions/a.ts',
  ],
])('an extension %s is load-tested', async (_case, files, path) => {
  const session = await run(files, write(path, BROKEN));

  expect(reports(session)).toContain('no config');
});

test.each([
  [
    'a listed skill folder outside .pi',
    {
      ...settings({ skills: ['../shared'] }),
      'shared/a/SKILL.md': SKILL,
      'shared/a/references/b.md': 'b',
    },
    'echo x > shared/a/SKILL.md',
    'no description',
  ],
  [
    'a skill of a listed local package',
    {
      ...settings({ packages: ['../tools'] }),
      'tools/package.json': '{"name": "tools", "keywords": ["pi-package"]}',
      'tools/skills/a/SKILL.md': SKILL,
      'tools/skills/a/references/b.md': 'b',
    },
    'echo x > tools/skills/a/SKILL.md',
    'no description',
  ],
  [
    'an instruction file',
    settings({}),
    "echo '[notes](notes.md)' > AGENTS.md",
    'notes.md',
  ],
  [
    'a skill whose linked file is deleted',
    {
      ...settings({}),
      '.pi/skills/a/SKILL.md': SKILL,
      '.pi/skills/a/references/b.md': 'b',
    },
    'rm .pi/skills/a/references/b.md',
    'references/b.md',
  ],
  [
    'a skill whose linked script is deleted',
    {
      ...settings({}),
      '.pi/skills/a/SKILL.md': SKILL.replace('references/b.md', 'scripts/c.sh'),
      '.pi/skills/a/scripts/c.sh': 'true',
    },
    'rm .pi/skills/a/scripts/c.sh',
    'scripts/c.sh',
  ],
])(
  '%s changed by a command is checked',
  async (_case, files, command, expected) => {
    const session = await run(files, bash(command));

    expect(reports(session)).toContain(expected);
  },
);

test.each([
  ['user', '~/settings.json', '../../../elsewhere/mine', 'warning', 0],
  ['project', '.pi/settings.json', '../../elsewhere/mine', 'error', 1],
])(
  'a broken link in a skill that %s settings list is as serious as in that folder',
  (_scope, settings, listed, level, status) => {
    const { write, cli } = createWorkspace();
    const skill = write(
      '../elsewhere/mine/SKILL.md',
      '---\nname: mine\ndescription: Use when testing.\n---\nSee [a](gone.md).\n',
    );
    write(settings, { skills: [listed] });

    for (const args of [
      ['doctor', '--approve'],
      ['check', skill, '--approve'],
    ]) {
      const result = cli(...args);

      expect(result.stdout).toMatch(
        new RegExp(`${level}: .*mine/SKILL\\.md.*gone\\.md`),
      );
      expect(result.status).toBe(status);
    }
  },
);

test('a broken file URL in settings is named, and the other checks still run', () => {
  const { write, cli } = createWorkspace();
  const settings = write('.pi/settings.json', {
    extensions: ['file://./ext.ts'],
    packages: [{ source: 'file://./package' }],
  });

  const { stdout, status } = cli('check', settings);

  expect(stdout).toContain('extensions lists "file://./ext.ts"');
  expect(stdout).toContain('packages lists "file://./package"');
  expect(status).toBe(1);
  expect(cli('doctor').stdout).toContain('extensions lists "file://./ext.ts"');
});
