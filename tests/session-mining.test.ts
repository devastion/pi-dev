import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fauxAssistantMessage, fauxText } from '@earendil-works/pi-ai';
import { afterEach, describe, expect, test, vi } from 'vite-plus/test';
import piDev from '../extensions/index.ts';
import { PACKAGE_ROOT } from '../extensions/package-root.ts';
import { launchers } from './support/launchers.ts';
import { startSession } from './support/pi-session.ts';
import type { TestSession } from './support/pi-session.ts';
import { startRpcPi } from './support/rpc-pi.ts';
import type { RpcPi } from './support/rpc-pi.ts';
import {
  daysAgo,
  sessionEntries,
  writeSession,
} from './support/session-files.ts';
import type { Turn } from './support/session-files.ts';

let rpc: RpcPi | undefined;
afterEach(() => {
  vi.unstubAllEnvs();
  rpc?.stop();
});

interface Run extends TestSession {
  sessions: (turns: Array<Turn>, times?: number, cwd?: string) => void;
  folder: string;
  run: (args?: string) => Promise<string>;
}

async function start(
  files: Record<string, string> = {},
  sessionsIn?: string,
): Promise<Run> {
  vi.stubEnv('PI_CODING_AGENT_SESSION_DIR', '');
  const notices: Array<string> = [];
  const started = await startSession(
    piDev,
    [fauxAssistantMessage([fauxText('answer')])],
    files,
    sessionsIn,
  );
  await started.session.bindExtensions({
    mode: 'tui',
    uiContext: {
      ...started.session.extensionRunner.getUIContext(),
      notify: (message) => {
        notices.push(message);
      },
    },
  });
  const folder =
    sessionsIn ?? join(started.agentDir, 'sessions', '--project--');
  return {
    ...started,
    folder,
    sessions: (turns, times = 3, cwd = started.cwd) => {
      for (let count = 0; count < times; count += 1) {
        writeSession(folder, cwd, sessionEntries(turns));
      }
    },
    run: async (args = '') => {
      await started.session.prompt(`/pi-dev sessions ${args}`);
      return notices.at(-1) ?? '';
    },
  };
}

const temporary = () => mkdtempSync(join(tmpdir(), 'pi-dev-mining-'));

test('a request repeated in three sessions becomes a prompt template', async () => {
  const { folder, cwd, run } = await start();
  const requests = [
    'Run the tests in src/a.ts and fix what fails',
    'run the  tests in lib/other.ts and fix what fails.',
    'Please run the tests in ./b and fix what fails',
  ];
  for (const [index, request] of requests.entries()) {
    writeSession(
      folder,
      cwd,
      sessionEntries([{ user: request }], daysAgo(3 - index)),
    );
  }
  for (const number of [12, 408]) {
    writeSession(
      folder,
      cwd,
      sessionEntries([{ user: `deploy build ${String(number)} to staging` }]),
    );
  }
  for (const [number, title] of [
    [1, 'first'],
    [22, 'second'],
    [333, 'third'],
  ]) {
    const url = `https://example.com/${String(number)}`;
    writeSession(
      folder,
      cwd,
      sessionEntries([
        {
          user: `Review pull request ${String(number)} at ${url} titled "${String(title)}"`,
        },
      ]),
    );
  }

  const report = await run();

  expect(report).toContain(
    `3 times in 3 sessions, last ${daysAgo(1).slice(0, 10)}`,
  );
  expect(report).toContain('/pi-dev new prompt run-tests-fix-fails');
  expect(report).toContain('Review pull request');
  expect(report).not.toContain('staging');
  expect(report).toContain('messages sent by extensions can be included');
  expect(report).toContain('recognized in English only');
});

test('requests in other languages are found', async () => {
  const { sessions, run } = await start();
  sessions([{ user: 'Обнови зависимостите и пусни тестовете' }]);

  const report = await run();

  expect(report).toContain('Обнови зависимостите и пусни тестовете');
  expect(report).toContain('/pi-dev new prompt <name>');
});

test('short acknowledgements are not suggestions', async () => {
  const { sessions, run } = await start();
  for (const user of [
    'ok',
    'continue',
    'yes',
    'yes, please do it',
    'ok go ahead and continue',
    "don't do that",
    "I don't know.",
    'Never mind, looks good',
  ]) {
    sessions([{ assistant: 'done' }, { user }]);
  }

  expect(await run()).toContain('Nothing came up in three different sessions');
});

test('corrections and standing instructions become lines for AGENTS.md', async () => {
  const { sessions, run } = await start();
  for (const part of ['parser', 'lexer', 'printer']) {
    sessions(
      [
        { user: `Add the ${part}` },
        { assistant: 'done' },
        { user: `No, use pnpm instead of npm. The ${part} is broken.` },
      ],
      1,
    );
  }
  sessions([{ user: "Don't commit without asking." }]);
  sessions([
    { assistant: 'done' },
    { user: 'do not commit without asking please' },
  ]);

  const report = await run();

  expect(report).toMatch(/Line for AGENTS\.md: 3 times in 3 sessions/);
  expect(report).toContain('"Use pnpm instead of npm"');
  expect(report).toContain('6 times in 6 sessions');
  expect(report).toMatch(/commit without asking/);
  expect(report).toContain('add the line to AGENTS.md');
  expect(report).not.toContain('is broken');
});

test('an instruction inside a first task message is not a standing one', async () => {
  const { sessions, run } = await start();
  for (const name of ['alpha', 'beta', 'gamma']) {
    sessions([{ user: `Write the ${name} module. Always use tabs there.` }], 1);
  }

  expect(await run()).not.toContain('tabs');
});

test('only text that the user typed counts', async () => {
  const skill =
    '<skill name="tidy" location="/x/SKILL.md">\nTidy the whole code base now.\n</skill>';
  const { sessions, folder, cwd, run } = await start({
    '.pi/prompts/ship.md':
      '---\ndescription: x\n---\nPackage the archive called $1 and write notes for it.\n',
    '.pi/prompts/bump.md': '---\ndescription: x\n---\nBump it now.\n',
    '.pi/settings.json': '{}',
  });
  sessions([{ user: [skill] }]);
  sessions([{ user: `${skill}\n\nwith these extra words here` }]);
  sessions([
    { user: 'Package the archive called nightly and write notes for it.' },
  ]);
  sessions([{ user: 'Bump it now.' }]);
  sessions([{ user: `Read ${PACKAGE_ROOT}/resources and follow it closely.` }]);
  sessions([{ user: `explain the architecture ${'again '.repeat(80)}` }]);
  sessions([{ user: '<notice>agent two finished its work</notice>' }]);
  sessions([{ user: '[Request interrupted by the user now]' }]);
  for (const entry of [
    {
      type: 'custom_message',
      customType: 'x',
      content: 'injected extension words here',
      display: true,
    },
    { type: 'compaction', summary: 'summarized earlier conversation words' },
    { type: 'branch_summary', summary: 'summarized abandoned branch words' },
    {
      type: 'message',
      message: { role: 'bashExecution', command: 'list all local files' },
    },
  ]) {
    sessions([{ entry }]);
  }
  sessionsInNestedFolder(folder, cwd);
  const original = sessionEntries([
    { user: 'rebase this branch onto main' },
    { assistant: 'done' },
    { user: "don't push to the remote" },
  ]);
  for (let count = 0; count < 4; count += 1) {
    writeSession(folder, cwd, original);
  }

  const report = await run();

  expect(report).toContain('Nothing came up in three different sessions');
});

function sessionsInNestedFolder(folder: string, cwd: string): void {
  for (const run of ['run-0', 'run-1', 'run-2']) {
    writeSession(
      join(folder, 'parent', run),
      cwd,
      sessionEntries([{ user: 'inspect the subagent task carefully' }]),
    );
  }
}

test('what a prompt, skill or AGENTS.md line covers is not repeated', async () => {
  const { sessions, run } = await start({
    '.pi/prompts/notes.md':
      '---\ndescription: Write release notes from the git log\n---\nSummarize.\n',
    '.pi/skills/deps/SKILL.md':
      '---\nname: deps\ndescription: Update dependencies and verify the build\n---\nSteps.\n',
    'AGENTS.md': '- Never commit without asking first.\n- Use pnpm, not npm.\n',
    '.pi/settings.json': '{}',
  });
  sessions([{ user: 'write the release notes' }]);
  sessions([{ user: 'update dependencies and verify the build' }]);
  sessions([{ assistant: 'x' }, { user: "don't commit without asking" }]);
  sessions([{ assistant: 'x' }, { user: 'use pnpm instead of npm' }]);
  sessions([{ assistant: 'x' }, { user: 'always commit without asking' }]);

  const report = await run();

  expect(report).toContain('Always commit without asking');
  expect(report).not.toContain('release notes');
  expect(report).not.toContain('dependencies');
  expect(report).not.toContain("Don't commit");
  expect(report).not.toContain('pnpm');
});

test('a suggestion that holds a secret is dropped, not masked', async () => {
  const { sessions, run } = await start();
  const secrets = [
    'deploy the service with token=abcd1234efgh now',
    'deploy the worker with sk-ant-api03-abcdefgh12345678 now',
    'log in to the database using password hunter2hunter2',
    'log in to the server, the password is swordfish',
    'call the billing endpoint with api key QmFzZTY0VG9r',
    'connect to postgres://admin:s3cretpw@db/app and migrate',
    'send the webhook using Zx81kq92Lm73pQ64vB55nR46 for auth',
  ];
  for (const user of secrets) {
    sessions([{ user }]);
  }
  sessions([{ user: "never log the secret: 'opensesame'" }]);

  const report = await run('--all');

  expect(report).toContain('Nothing came up in three different sessions');
  for (const secret of [
    'abcd1234efgh',
    'sk-ant',
    'hunter2',
    'swordfish',
    's3cretpw',
    'Zx81',
    'opensesame',
  ]) {
    expect(report).not.toContain(secret);
  }
});

test('excerpts are short and hold no control characters', async () => {
  const { sessions, run } = await start();
  sessions([
    {
      user: `summarize\u001B[31m the \u202Echanges ${'in every module '.repeat(12)}`,
    },
  ]);

  const report = await run();
  const excerpt = report.split('\n').find((line) => line.includes('summarize'));

  expect(excerpt?.trim().length).toBeLessThan(120);
  expect(report).not.toContain('\u001B');
  expect(report).not.toContain('\u202E');
});

test('at most ten suggestions are listed', async () => {
  const { sessions, run } = await start();
  for (const letter of 'abcdefghijklm') {
    sessions([{ user: `refactor the ${letter}${letter} module carefully` }]);
  }

  const report = await run();

  expect(report.match(/Prompt template:/g)).toHaveLength(10);
});

test('the folder of the header, --all and --days decide what is read', async () => {
  const { sessions, folder, cwd, agentDir, run } = await start();
  sessions([{ user: 'tidy the imports of this project' }]);
  sessions([{ user: 'sort the fixtures of other project' }], 3, '/elsewhere');
  const elsewhere = join(agentDir, 'sessions', '--elsewhere--');
  for (let count = 0; count < 3; count += 1) {
    writeSession(
      elsewhere,
      cwd,
      sessionEntries([{ user: 'format the tables in this folder' }]),
    );
    writeSession(
      folder,
      cwd,
      sessionEntries([{ user: 'prune the stale local branches' }], daysAgo(40)),
    );
  }

  const here = await run();
  expect(here).toContain('of this folder, last 90 days');
  expect(here).toContain('tidy the imports');
  expect(here).toContain('format the tables');
  expect(here).toContain('prune the stale');
  expect(here).not.toContain('sort the fixtures');

  const everywhere = await run('--all --days 30');
  expect(everywhere).toContain('of every folder, last 30 days');
  expect(everywhere).toContain('sort the fixtures');
  expect(everywhere).not.toContain('prune the stale');

  expect(await run('--days soon')).toContain('--days needs a whole number');
  expect(await run('--everything')).toContain('--everything');
});

test('--all leaves out text that a template of the other folder expands to', async () => {
  const { sessions, run, agentDir } = await start();
  const other = join(dirname(agentDir), 'other');
  mkdirSync(join(other, '.pi', 'prompts'), { recursive: true });
  writeFileSync(
    join(other, '.pi', 'prompts', 'ship.md'),
    'Ship the release to production with $1 today',
  );
  sessions(
    [{ user: 'Ship the release to production with Ada today' }],
    3,
    other,
  );

  expect(await run('--all')).toContain('Nothing came up');
});

test('a correction from several folders belongs in the user AGENTS.md', async () => {
  const { sessions, agentDir, run } = await start();
  sessions([{ user: 'Never rewrite the history.' }], 2);
  sessions([{ user: 'never rewrite the history' }], 1, '/elsewhere');

  expect(await run('--all')).toContain(
    `add the line to ${join(agentDir, 'AGENTS.md')}`,
  );
});

test('a request that mentions tests passing is not taken for a password', async () => {
  const { sessions, run } = await start();
  sessions([{ user: 'make the tests pass on node22 before committing' }]);

  expect(await run()).toContain('make the tests pass on node22');
});

test('broken lines and unreadable files are skipped and counted', async () => {
  const { sessions, folder, cwd, run } = await start();
  sessions([{ user: 'check the links in the manual' }]);
  writeSession(folder, cwd, ['{"type":"message",', 'null', '']);
  writeFileSync(join(folder, 'not-a-session.jsonl'), 'hello\n');
  const locked = writeSession(folder, cwd, []);
  chmodSync(locked, 0o000);

  const report = await run();

  expect(report).toContain('check the links');
  expect(report).toContain('Skipped: 2 broken lines, 2 unreadable files');
});

test('a custom session folder is read', async () => {
  const custom = temporary();
  const { sessions, run } = await start({}, custom);
  sessions([{ user: 'list the open review comments' }]);

  expect(await run()).toContain('list the open review comments');
});

test('without a saved session of its own pi-dev follows the sessionDir setting', async () => {
  const custom = temporary();
  const { agentDir, cwd, run } = await start();
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(
    join(agentDir, 'settings.json'),
    JSON.stringify({ sessionDir: custom }),
  );
  for (let count = 0; count < 3; count += 1) {
    writeSession(
      custom,
      cwd,
      sessionEntries([{ user: 'measure the startup time again' }]),
    );
  }

  expect(await run()).toContain('measure the startup time');
});

test('the result reaches the user only and nothing is written', async () => {
  const { sessions, session, run, requests } = await start();
  sessions([{ user: 'describe the zebra crossing rules' }]);
  const entries = session.sessionManager.getEntries().length;
  const messages = session.messages.length;

  expect(await run()).toContain('zebra crossing');

  expect(session.sessionManager.getEntries()).toHaveLength(entries);
  expect(session.messages).toHaveLength(messages);
  expect(requests()).toBe(0);
  await session.prompt('hello');
  expect(JSON.stringify(session.messages)).not.toContain('zebra');
});

test('the agent has no way to ask for it', async () => {
  const { session } = await start({ '.pi/settings.json': '{}' });
  const tool = session.getAllTools().find(({ name }) => name === 'pi_dev');

  expect(JSON.stringify(tool?.parameters)).not.toContain('sessions');
});

test('without a UI it does not run', async () => {
  const errors: Array<string> = [];
  const { session } = await startSession(piDev, []);
  await session.bindExtensions({
    onError: ({ error }) => {
      errors.push(error);
    },
  });

  await session.prompt('/pi-dev sessions');

  expect(errors.join('\n')).toContain('needs an interactive session');
});

describe.each(launchers)('with %s', (_name, launcher) => {
  test('/pi-dev sessions prints no excerpt outside the terminal UI', async () => {
    const extensions = [
      '../extensions/index.ts',
      'fixtures/editing-extension.ts',
    ].map((path) => fileURLToPath(new URL(path, import.meta.url)));
    vi.stubEnv('PI_CODING_AGENT_SESSION_DIR', '');
    const running = startRpcPi(launcher, extensions, 'other');
    rpc = running;
    const folder = join(dirname(running.cwd), 'agent', 'sessions', '--other--');
    for (let count = 0; count < 3; count += 1) {
      writeSession(
        folder,
        running.cwd,
        sessionEntries([{ user: 'bump the changelog for release' }]),
      );
    }

    running.send({ type: 'prompt', message: '/pi-dev sessions' });
    const { message } = await running.next(
      (request) => request.message?.includes('/pi-dev sessions') === true,
    );

    expect(message).toContain("needs pi's terminal UI");
    expect(message).not.toContain('bump the changelog');
  });
});
