import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import {
  fauxAssistantMessage,
  fauxText,
  fauxToolCall,
} from '@earendil-works/pi-ai';
import type { AgentSession } from '@earendil-works/pi-coding-agent';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { registerFinishGate } from '../extensions/session/finish-gate.ts';
import { loadCheck } from '../extensions/runtime/load-check.ts';
import { runningPi } from '../extensions/runtime/running-pi.ts';
import { startSession } from './support/pi-session.ts';
import { entriesOf } from '../extensions/commands.ts';

afterEach(() => vi.unstubAllEnvs());

const BROKEN = 'export default function () { throw new Error("no config"); }\n';
const WORKING = 'export default function () {}\n';

const write = (content: string) =>
  fauxAssistantMessage(
    [fauxToolCall('write', { path: '.pi/extensions/ext.ts', content })],
    {
      stopReason: 'toolUse',
    },
  );
const done = () => fauxAssistantMessage([fauxText('done')]);

const start = (
  responses: Parameters<typeof startSession>[1],
  files: Record<string, string> = {},
) =>
  startSession(
    (pi) => {
      registerFinishGate(pi, {
        mayRecord: () => true,
        isEnabled: () => true,
        check: async ({ extensions }) =>
          (await loadCheck(entriesOf(extensions), runningPi().launcher))
            .findings,
      });
    },
    responses,
    files,
  );

const reports = (session: AgentSession) =>
  session.messages.filter(
    (message) =>
      message.role === 'custom' && message.customType === 'pi-dev-finish-check',
  );

test('the agent sees why its extension fails and gets to fix it', async () => {
  const { session, requests } = await start([
    write(BROKEN),
    done(),
    (context) => {
      expect(JSON.stringify(context.messages.at(-1))).toContain('no config');
      return write(WORKING);
    },
    done(),
  ]);

  await session.prompt('go');

  expect(reports(session)).toHaveLength(1);
  expect(requests()).toBe(4);
  expect(session.messages.at(-1)).toMatchObject({ stopReason: 'stop' });
});

test('the agent stops after three failed fixes, and a new request starts over', async () => {
  const attempts = Array.from({ length: 4 }, () => [write(BROKEN), done()]);
  const { session, requests } = await start([
    ...attempts.flat(),
    write(BROKEN),
    done(),
    done(),
  ]);

  await session.prompt('go');
  expect(reports(session)).toHaveLength(4);
  expect(JSON.stringify(reports(session).at(-1))).toContain(
    'still fail after 3',
  );
  expect(requests()).toBe(8);

  await session.prompt('again');
  expect(reports(session)).toHaveLength(5);
  expect(requests()).toBe(11);
});

test('a report without another edit does not repeat the test', async () => {
  const { session, requests } = await start([write(BROKEN), done(), done()]);

  await session.prompt('go');

  expect(reports(session)).toHaveLength(1);
  expect(requests()).toBe(3);
});

test('a path with ~ is checked in the user folder', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'pi-dev-home-')));
  const path = '.pi/agent/extensions/ext.ts';
  const { session } = await start([
    fauxAssistantMessage(
      [fauxToolCall('write', { path: `~/${path}`, content: BROKEN })],
      { stopReason: 'toolUse' },
    ),
    done(),
    done(),
  ]);
  vi.stubEnv('HOME', home);
  vi.stubEnv('PI_CODING_AGENT_DIR', join(home, '.pi', 'agent'));

  await session.prompt('go');

  expect(JSON.stringify(reports(session))).toContain(join(home, path));
});

const bash = (command: string) =>
  fauxAssistantMessage([fauxToolCall('bash', { command })], {
    stopReason: 'toolUse',
  });

const HELPED = {
  '.pi/extensions/ext.ts':
    'import { run } from "../../src/h.ts";\nexport default () => run();\n',
  'src/h.ts': 'export const run = () => {};\n',
};

test.each([
  [
    'an extension written by a command',
    {},
    `mkdir -p .pi/extensions && echo 'throw new Error("no config")' > .pi/extensions/ext.ts`,
    'no config',
  ],
  [
    'a changed helper of an extension',
    HELPED,
    `echo 'export const run = () => { throw new Error("bad helper"); };' > src/h.ts`,
    'bad helper',
  ],
  ['a deleted helper', HELPED, 'rm src/h.ts', 'src/h.ts'],
  ['a renamed helper', HELPED, 'mv src/h.ts src/i.ts', 'src/h.ts'],
])('%s is checked', async (_case, files, command, expected) => {
  const { session } = await start([bash(command), done(), done()], files);

  await session.prompt('go');

  expect(JSON.stringify(reports(session))).toContain(expected);
  expect(reports(session)).toHaveLength(1);
});

test('what did not change during a run is not checked', async () => {
  const { session } = await start([bash('echo x > notes.txt'), done()], {
    '.pi/extensions/ext.ts': BROKEN,
  });

  await session.prompt('go');

  expect(reports(session)).toHaveLength(0);
});

const edit = (cwd: string, path: string, content: string) => () => {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), content);
  return done();
};

test.each([
  ['an aborted run', 'aborted'],
  ['a failed run', 'error'],
] as const)(
  'what the user changes after %s is not blamed on the agent',
  async (_case, stopReason) => {
    const { session, cwd } = await start([
      fauxAssistantMessage([], { stopReason, errorMessage: 'stopped' }),
      done(),
    ]);
    await session.prompt('go');
    edit(cwd, '.pi/extensions/ext.ts', BROKEN)();

    await session.prompt('a question');

    expect(reports(session)).toHaveLength(0);
  },
);

test.each([
  ['written', write(BROKEN), {}, 'no config'],
  ['left without its helper', bash('rm src/h.ts'), HELPED, 'src/h.ts'],
])(
  'an extension %s by an aborted run is checked after the next one',
  async (_case, call, files, expected) => {
    const { session } = await start(
      [
        call,
        fauxAssistantMessage([], { stopReason: 'aborted' }),
        done(),
        done(),
      ],
      files,
    );
    await session.prompt('go');
    expect(reports(session)).toHaveLength(0);

    await session.prompt('a question');

    expect(JSON.stringify(reports(session))).toContain(expected);
  },
);

const startListing = async (
  responses: Parameters<typeof startSession>[1],
  isEnabled: () => boolean = () => true,
  mayRecord: () => boolean = () => true,
) => {
  const checked: Array<string> = [];
  const started = await startSession(
    (pi) => {
      registerFinishGate(pi, {
        mayRecord,
        isEnabled,
        check: async ({ files }) => {
          checked.push(...files.map(({ path }) => basename(path)));
          return [];
        },
      });
    },
    responses,
    { '.pi/settings.json': '{}', '.pi/prompts/a.md': 'x' },
  );
  return { ...started, checked };
};

test('settings that pi saves during a run are not checked', async () => {
  let cwd = '';
  const started = await startListing([
    () => edit(cwd, '.pi/settings.json', '{"defaultModel": "a"}')(),
  ]);
  ({ cwd } = started);

  await started.session.prompt('go');

  expect(started.checked).toEqual([]);
});

test.each([
  ['a command', bash(`echo '{"theme": "a"}' > .pi/settings.json`)],
  [
    'a write',
    fauxAssistantMessage(
      [fauxToolCall('write', { path: '.pi/settings.json', content: '{ }' })],
      { stopReason: 'toolUse' },
    ),
  ],
])('settings changed by %s are checked', async (_case, call) => {
  const { session, checked } = await startListing([call, done()]);

  await session.prompt('go');

  expect(checked).toEqual(['settings.json']);
});

test('nothing is recorded while the checks are off', async () => {
  let isEnabled = false;
  const { session, checked } = await startListing(
    [bash('echo y > .pi/prompts/a.md'), done()],
    () => true,
    () => isEnabled,
  );
  session.subscribe(({ type }) => {
    isEnabled ||= type === 'tool_execution_start';
  });

  await session.prompt('go');

  expect(checked).toEqual([]);
});

test('unreadable folders and symlink cycles do not stop a check', async () => {
  const { session, cwd, checked } = await startListing([
    bash('echo y > .pi/prompts/a.md'),
    done(),
  ]);
  const skills = join(cwd, '.pi', 'skills');
  mkdirSync(join(skills, 'locked'), { recursive: true });
  symlinkSync('.', join(skills, 'one'));
  symlinkSync('.', join(skills, 'two'));
  symlinkSync('self', join(cwd, 'AGENTS.md'));
  symlinkSync('AGENTS.md', join(cwd, 'self'));
  chmodSync(join(skills, 'locked'), 0);
  const errors: Array<string> = [];
  session.extensionRunner.onError(({ error }) => errors.push(error));

  await session.prompt('go');
  chmodSync(join(skills, 'locked'), 0o755);

  expect(errors).toEqual([]);
  expect(checked).toEqual(['a.md']);
});

test('the run that turns a folder into a pi folder is checked', async () => {
  let isActive = false;
  const { session, checked } = await startListing(
    [bash('echo y > .pi/prompts/a.md'), done()],
    () => isActive,
  );
  session.subscribe(({ type }) => {
    isActive ||= type === 'tool_execution_end';
  });

  await session.prompt('go');

  expect(checked).toEqual(['a.md']);
});
