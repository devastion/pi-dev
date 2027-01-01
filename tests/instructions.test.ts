import { symlinkSync } from 'node:fs';
import { join } from 'node:path';
import {
  fauxAssistantMessage,
  fauxText,
  fauxToolCall,
} from '@earendil-works/pi-ai';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import piDev from '../extensions/index.ts';
import { startSession } from './support/pi-session.ts';
import { createWorkspace } from './support/workspace.ts';

afterEach(() => vi.unstubAllEnvs());

test('warns about links and repository paths that do not exist', () => {
  const { write, cli } = createWorkspace();
  write('src/a.ts', '');
  const file = write(
    'AGENTS.md',
    '# Rules\n[no](docs/no.md)\nSee `src/gone.ts:12` and `src/gone/`.\n',
  );

  const { stdout, status } = cli('check', file);

  expect(stdout).toMatch(/^warning: .+:2: links to missing file docs\/no\.md/m);
  expect(stdout).toMatch(
    /^warning: .+:3: names the missing path src\/gone\.ts/m,
  );
  expect(stdout).toMatch(/^warning: .+:3: names the missing path src\/gone\//m);
  expect(status).toBe(0);
});

test('accepts text that only looks like a path', () => {
  const { write, cli } = createWorkspace();
  write('src/a.ts', '');
  write('dist/a.js', '');
  const body = [
    '`src/a.ts` `./src/a.ts:3` `src/` `src/<name>.ts` `src/*.ts` `src/{a,b}.ts`',
    '`src/gone` `and/or` `node/26.15.1` `src\\gone.ts` `vp run src/gone.ts`',
    '`@scope/pkg/a.js` `elsewhere/gone.ts` `~/src/gone.ts` `/etc/gone.conf`',
    '`dist/cli.mjs` `src/.../gone.ts` `https://example.com/src/gone.ts`',
    '```sh',
    'cat `src/gone.ts`',
    '```',
  ].join('\n');

  expect(cli('check', write('AGENTS.md', body)).stdout).toBe(
    'No problems found.\n',
  );
});

test('accepts a missing path inside a generated folder at any depth', () => {
  const { write, cli } = createWorkspace();
  write('packages/api/src/index.ts', '');
  const body = '`packages/api/dist/index.js` `packages/api/node_modules/a/`';

  expect(cli('check', write('AGENTS.md', body)).stdout).toBe(
    'No problems found.\n',
  );
});

test.each([
  ['create', 'Then create `src/Button.tsx` for it.'],
  ['add, after an abbreviation', 'Add a module, e.g. `src/feature.ts`.'],
  ['add', '- Add a test in `src/button.test.ts`.'],
  ['new', 'Each feature gets a new file, such as\n`src/feature.ts`.'],
])('accepts a file the model is told to %s', (_name, body) => {
  const { write, cli } = createWorkspace();
  write('src/a.ts', '');

  expect(cli('check', write('AGENTS.md', body)).stdout).toBe(
    'No problems found.\n',
  );
});

test.each([
  ['an earlier sentence', 'Add tests. Read `src/gone.ts` first.'],
  ['an earlier list item', '- add tests\n- read `src/gone.ts`'],
  ['an earlier paragraph', 'What is new\n\nRead `src/gone.ts`'],
  ['a later word', 'Read `src/gone.ts` before you add tests.'],
])('still warns when %s speaks of creating', (_name, body) => {
  const { write, cli } = createWorkspace();
  write('src/a.ts', '');

  expect(cli('check', write('AGENTS.md', body)).stdout).toContain(
    'names the missing path src/gone.ts',
  );
});

test('a path may be named from the root of the repository', () => {
  const { write, cli } = createWorkspace();
  write('.git/HEAD', '');
  write('src/a.ts', '');

  expect(cli('check', write('sub/CLAUDE.md', 'Read `src/a.ts`.')).stdout).toBe(
    'No problems found.\n',
  );
});

test('warns about a CLAUDE.md that AGENTS.md hides', () => {
  const { write, cli } = createWorkspace();
  write('AGENTS.md', 'Use tabs.');
  const claude = write('CLAUDE.md', 'Use spaces.');

  expect(cli('check', claude).stdout).toContain(
    'pi reads AGENTS.md from this folder instead',
  );
  expect(cli('doctor').stdout).toContain('CLAUDE.md: pi reads AGENTS.md');
});

test.each([
  ['a pointer to the other', '# CLAUDE.md\n\n@AGENTS.md\n'],
  ['a copy of the other', 'Use tabs.'],
])('accepts a CLAUDE.md that is %s', (_name, content) => {
  const { write, cli } = createWorkspace();
  write('AGENTS.md', 'Use tabs.');

  expect(cli('check', write('CLAUDE.md', content)).stdout).toBe(
    'No problems found.\n',
  );
});

test('accepts a CLAUDE.md that is a link to AGENTS.md', () => {
  const { write, cli, project } = createWorkspace();
  write('AGENTS.md', 'Use tabs.');
  symlinkSync('AGENTS.md', join(project, 'CLAUDE.md'));

  expect(cli('check', 'CLAUDE.md', 'AGENTS.md').stdout).toBe(
    'No problems found.\n',
  );
});

test('warns about instructions that are large', () => {
  const { write, cli } = createWorkspace();

  const { stdout } = cli('check', write('AGENTS.md', 'a'.repeat(24_000)));

  expect(stdout).toContain('about 6,000 tokens');
});

test('warns that SYSTEM.md replaces the prompt of pi', () => {
  const { write, cli } = createWorkspace();

  expect(cli('check', write('.pi/SYSTEM.md', 'Be brief.')).stdout).toContain(
    "replaces pi's own system prompt",
  );
  expect(cli('check', write('.pi/APPEND_SYSTEM.md', 'Be brief.')).stdout).toBe(
    'No problems found.\n',
  );
  expect(cli('check', write('SYSTEM.md', 'Be brief.')).status).toBe(2);
});

test('an instruction file starts nothing beside it', () => {
  const { write, cli } = createWorkspace();
  write('index.ts', 'export default () => {};');

  expect(cli('load', write('AGENTS.md', 'x')).stderr).toContain(
    'No extension entry found',
  );
});

test('doctor lists the instruction files pi loads', () => {
  const { write, cliIn, project } = createWorkspace();
  const user = write('~/AGENTS.md', 'Be brief.');
  const root = write('AGENTS.md', 'Use tabs.');
  const nested = write('sub/AGENTS.override.md', 'Use spaces.');
  const replaced = write('sub/AGENTS.md', '[no](gone.md)');
  const appended = write('~/APPEND_SYSTEM.md', 'Be kind.');

  const { stdout } = cliIn(join(project, 'sub'), 'doctor');

  for (const path of [user, root, nested]) {
    expect(stdout).toContain(`instructions: ${path}`);
  }
  expect(stdout).toContain(`instructions: ${appended}`);
  expect(stdout).not.toContain(`instructions: ${replaced}`);
});

const edit = () => [
  fauxAssistantMessage(
    [
      fauxToolCall('write', {
        path: 'AGENTS.md',
        content: '[no](gone.md)\n',
      }),
    ],
    { stopReason: 'toolUse' },
  ),
  fauxAssistantMessage([fauxText('done')]),
];

test.each([
  ['checks', { '.pi/settings.json': '{}' }, true],
  ['ignores', {}, false],
])('the extension %s an edited AGENTS.md', async (_name, files, isChecked) => {
  const { session } = await startSession(piDev, edit(), files);

  await session.prompt('go');

  expect(session.getActiveToolNames().includes('pi_dev')).toBe(isChecked);
  expect(
    JSON.stringify(session.messages).includes('missing file gone.md'),
  ).toBe(isChecked);
});
