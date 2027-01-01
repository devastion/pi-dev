import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vite-plus/test';
import { planEvals, runEvals } from '../extensions/evals.ts';
import type { PiLauncher } from '../extensions/runtime/running-pi.ts';
import { launchers } from './support/launchers.ts';
import { startModelServer } from './support/model-server.ts';
import type { ModelReply, ModelRequest } from './support/model-server.ts';
import { startRpcPi } from './support/rpc-pi.ts';
import { createWorkspace } from './support/workspace.ts';
import type { Workspace } from './support/workspace.ts';

const servers: Array<{ close: () => void }> = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const server of servers.splice(0)) {
    server.close();
  }
});

const REPOSITORY = join(import.meta.dirname, '..');

interface Task {
  name?: string;
  prompt?: string;
  files?: string;
  maxRequests?: number;
  bash?: boolean;
  checks?: Array<object>;
}

const addSkill = (
  { write }: Workspace,
  name: string,
  tasks: Array<Task>,
): void => {
  write(
    `skills/${name}/SKILL.md`,
    `---\nname: ${name}\ndescription: how to write the greeting\n---\nWrite MAGIC into out.txt.`,
  );
  write(
    `skills/${name}/evals/tasks.json`,
    tasks.map((task) => ({
      name: 'greeting',
      prompt: 'write the greeting',
      checks: [{ file: 'out.txt', contains: 'MAGIC' }],
      ...task,
    })),
  );
};

const call = (name: string, args: object): ModelReply => ({
  calls: [[name, args]],
});

const skillLocation = ({ system }: ModelRequest): string | undefined =>
  /<location>([^<]*SKILL\.md)<\/location>/.exec(system)?.[1];

const followsSkill = (request: ModelRequest): ModelReply => {
  const location = skillLocation(request);
  if (request.toolResults === 0 && location) {
    return call('read', { path: location });
  }
  if (request.toolResults === (location ? 1 : 0)) {
    return call('write', {
      path: 'out.txt',
      content: location ? 'MAGIC' : 'hello',
    });
  }
  return { text: 'The greeting is written.' };
};

async function start(
  workspace: Workspace,
  reply: (request: ModelRequest) => ModelReply,
) {
  const server = await startModelServer(reply);
  servers.push(server);
  server.register(workspace.agent);
  vi.stubEnv('PI_CODING_AGENT_DIR', workspace.agent);
  vi.stubEnv('HOME', join(workspace.agent, '..', '..'));
  vi.stubEnv('PI_OFFLINE', '1');
  vi.stubEnv('TMPDIR', mkdtempSync(join(tmpdir(), 'pi-dev-evals-')));
  return server;
}

const evaluate = (
  workspace: Workspace,
  launcher: PiLauncher,
  {
    runs = 1,
    ...options
  }: {
    runs?: number;
    signal?: AbortSignal;
    timeoutMs?: number;
    commandTimeoutMs?: number;
  } = {},
) =>
  runEvals(planEvals(workspace.project, ['skills'], runs), launcher, {
    model: 'local/m',
    ...options,
  });

const runFolders = () =>
  readdirSync(tmpdir()).filter((name) => name.startsWith('pi-dev-run-'));

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const pidsIn = (file: string): Array<number> =>
  existsSync(file)
    ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(Number)
    : [];

const bothSleeping = async (file: string): Promise<Array<number>> => {
  await vi.waitFor(
    () => {
      expect(pidsIn(file)).toHaveLength(2);
    },
    { timeout: 20_000, interval: 50 },
  );
  return pidsIn(file);
};

const recordsAndSleeps = (pidFile: string): ModelReply =>
  call('bash', { command: `echo $$ >> '${pidFile}'; exec sleep 300` });

const gone = (pid: number) =>
  vi.waitFor(
    () => {
      expect(isAlive(pid)).toBe(false);
    },
    { timeout: 10_000, interval: 50 },
  );

describe.each(launchers)('with %s', (_name, launcher) => {
  test('compares the runs of a task with and without the skill', async () => {
    const workspace = createWorkspace();
    addSkill(workspace, 'greet', [{}]);
    const server = await start(workspace, followsSkill);

    const { text, failed } = await evaluate(workspace, launcher, { runs: 2 });

    expect(text).toContain(
      'greet / greeting: with the skill 2 of 2 passed, without it 0 of 2.',
    );
    expect(text).toContain('The skill does better here (2 runs per side');
    expect(text).toContain(
      'With: 6 requests, 90 tokens, $0.0000; it opened the skill in 2 of 2 runs.',
    );
    expect(text).toContain('Without: 4 requests, 60 tokens, $0.0000.');
    expect(text).toContain(
      'without the skill, run 1: out.txt does not contain "MAGIC"',
    );
    expect(failed).toBe(false);
    expect(server.requests).toHaveLength(10);
    expect(runFolders()).toEqual([]);
  });

  test('a skill that is never opened, or changes nothing, gets no praise', async () => {
    const workspace = createWorkspace();
    addSkill(workspace, 'greet', [{ checks: [{ answer: 'done' }] }]);
    await start(workspace, () => ({ text: 'done' }));

    const { text } = await evaluate(workspace, launcher);

    expect(text).toContain('with the skill 1 of 1 passed, without it 1 of 1.');
    expect(text).toContain('No verdict: the model never opened the skill');
  });

  test('the system prompts of the two sides differ only in the skill', async () => {
    const workspace = createWorkspace();
    addSkill(workspace, 'greet', [{ checks: [{ answer: 'done' }] }]);
    workspace.write('~/SYSTEM.md', 'USER-SYSTEM');
    workspace.write('~/APPEND_SYSTEM.md', 'USER-APPENDED');
    workspace.write('~/AGENTS.md', 'USER-CONTEXT');
    workspace.write(
      '~/skills/mine/SKILL.md',
      '---\nname: mine\ndescription: USER-SKILL\n---\nx',
    );
    workspace.write('~/prompts/mine.md', 'USER-PROMPT');
    workspace.write(
      '~/extensions/mine.ts',
      'export default (pi) => { pi.on("before_agent_start", (event) => { event.systemPromptOptions.sections.mine = "USER-EXTENSION"; }); };',
    );
    const server = await start(workspace, () => ({ text: 'done' }));

    await evaluate(workspace, launcher);

    const prompts = server.requests.map(({ system }) =>
      system.replaceAll(/[^"\\ >]*pi-dev-run-\w+/g, 'RUN'),
    );
    const [withSkill = '', without = ''] = [
      prompts.find((prompt) => prompt.includes('<skills>')),
      prompts.find((prompt) => !prompt.includes('<skills>')),
    ];
    expect(withSkill).not.toContain('USER-');
    expect(without).not.toContain('USER-');
    expect(without).toContain('You are a coding assistant');
    expect(withSkill.replace(/<skills>.*<\/skills>(\\n)*/s, '')).toBe(without);
  });

  test('the model gets no evals folder and only a copy of the task files', async () => {
    const workspace = createWorkspace();
    addSkill(workspace, 'greet', [
      {
        name: 'ONLY-IN-TASKS',
        files: 'start',
        checks: [{ answer: 'done' }],
      },
    ]);
    workspace.write('skills/greet/evals/start/in.txt', 'FROM-THE-TASK');
    workspace.write('skills/greet/extra.md', 'EXTRA');
    const server = await start(workspace, (request) => {
      const location = skillLocation(request);
      if (request.toolResults > 0) {
        return { text: 'done' };
      }
      return {
        calls: [
          ['read', { path: 'in.txt' }],
          ...(location
            ? ([
                ['read', { path: location.replace('SKILL.md', 'extra.md') }],
                [
                  'read',
                  { path: location.replace('SKILL.md', 'evals/tasks.json') },
                ],
              ] satisfies Array<[string, object]>)
            : []),
        ],
      };
    });

    await evaluate(workspace, launcher);

    const seen = server.requests.map(({ body }) => body).join('\n');
    expect(seen).toContain('FROM-THE-TASK');
    expect(seen).toContain('EXTRA');
    expect(seen).toContain('ENOENT');
    expect(seen).not.toContain('ONLY-IN-TASKS');
  });

  test('a provider that answers 429 gets one request, whatever the user retries', async () => {
    const workspace = createWorkspace();
    addSkill(workspace, 'greet', [{}]);
    workspace.write('~/settings.json', {
      retry: { enabled: true, maxRetries: 3, provider: { maxRetries: 3 } },
    });
    const server = await start(workspace, () => ({
      status: 429,
      message: 'Rate limit reached',
    }));

    const { text, failed } = await evaluate(workspace, launcher);

    expect(server.requests).toHaveLength(2);
    expect(text).toContain('No verdict: not every run finished');
    expect(text).toContain('Rate limit reached');
    expect(failed).toBe(true);
  });

  test('stops at the first failure that will repeat', async () => {
    const workspace = createWorkspace();
    addSkill(workspace, 'greet', [{}, { name: 'second' }]);
    const server = await start(workspace, () => ({
      status: 401,
      message: 'Incorrect API key',
    }));

    const { text, failed } = await evaluate(workspace, launcher, { runs: 5 });

    expect(server.requests.length).toBeLessThanOrEqual(2);
    expect(text).toContain('Stopped early');
    expect(text).toContain('Incorrect API key');
    expect(failed).toBe(true);
  });

  test('stops when pi cannot start a run', async () => {
    const workspace = createWorkspace();
    addSkill(workspace, 'greet', [{}]);
    const server = await start(workspace, () => ({ text: 'done' }));

    const { text, failed } = await runEvals(
      planEvals(workspace.project, ['skills'], 5),
      launcher,
      { model: 'nowhere/missing' },
    );

    expect(server.requests).toHaveLength(0);
    expect(text).toContain('Stopped early, because this would repeat:');
    expect(text).toContain('missing');
    expect(text).toMatch(/[12] of 10 runs ran/);
    expect(failed).toBe(true);
  });

  test('pi and what it runs are gone when the parent exits', async () => {
    const workspace = createWorkspace();
    addSkill(workspace, 'greet', [{ bash: true }]);
    const pidFile = join(workspace.project, 'pid');
    await start(workspace, () => recordsAndSleeps(pidFile));
    const parent = spawn(
      process.execPath,
      [
        join(import.meta.dirname, 'support', 'exit-during-evals.ts'),
        workspace.project,
        pidFile,
        launcher.command,
        ...launcher.args,
      ],
      { cwd: workspace.project, env: process.env, stdio: 'ignore' },
    );
    const pids = await bothSleeping(pidFile);

    const status = await new Promise((done) => {
      parent.on('exit', done);
    });

    for (const pid of pids) {
      await gone(pid);
    }
    expect(status).toBe(0);
  });

  test('no request over the limit reaches the provider', async () => {
    const workspace = createWorkspace();
    addSkill(workspace, 'greet', [{ maxRequests: 3 }]);
    const server = await start(workspace, () => ({
      calls: [
        ['write', { path: 'a.txt', content: 'a' }],
        ['write', { path: 'b.txt', content: 'b' }],
        ['read', { path: 'a.txt' }],
      ],
    }));

    const { text, failed } = await evaluate(workspace, launcher);

    expect(server.requests).toHaveLength(6);
    expect(text).toContain(
      'with the skill, run 1: limit of 3 requests reached',
    );
    expect(text).toContain(
      'without the skill, run 1: limit of 3 requests reached',
    );
    expect(failed).toBe(true);
  });

  test('a compaction that an extension forces sends nothing', async () => {
    const workspace = createWorkspace();
    addSkill(workspace, 'greet', [{ checks: [{ answer: 'done' }] }]);
    workspace.write('~/settings.json', {
      compaction: { keepRecentTokens: 1 },
    });
    const compactor = workspace.write(
      'compactor.ts',
      `import { appendFileSync } from 'node:fs';
export default (pi) => {
  pi.on('agent_settled', (_event, ctx) =>
    new Promise((resolve) => ctx.compact({
      onComplete: () => { appendFileSync(${JSON.stringify(join(workspace.project, 'compacted'))}, 'sent\\n'); resolve(); },
      onError: (error) => { appendFileSync(${JSON.stringify(join(workspace.project, 'compacted'))}, error.message + '\\n'); resolve(); },
    })));
};`,
    );
    const server = await start(workspace, () => ({ text: 'done' }));

    await evaluate(workspace, {
      command: launcher.command,
      args: [...launcher.args, '-e', compactor],
    });

    expect(
      readFileSync(join(workspace.project, 'compacted'), 'utf8'),
    ).toContain('Compaction cancelled');
    expect(server.requests).toHaveLength(2);
  });

  test('a run and a check command that take too long are ended', async () => {
    const workspace = createWorkspace();
    addSkill(workspace, 'greet', [
      { name: 'slow', bash: true },
      { name: 'slow-check', checks: [{ command: ['sleep', '300'] }] },
    ]);
    await start(workspace, (request) =>
      request.body.includes('"bash"')
        ? call('bash', { command: 'sleep 300' })
        : { text: 'done' },
    );

    const { text, failed } = await evaluate(workspace, launcher, {
      timeoutMs: 5000,
      commandTimeoutMs: 500,
    });

    expect(text).toContain('with the skill, run 1: not finished after 5s');
    expect(text).toContain('No verdict: not every run finished.');
    expect(text).toContain('command ["sleep","300"] took more than 0.5s');
    expect(failed).toBe(true);
  });

  test('a running command of the model is gone after an abort', async () => {
    const workspace = createWorkspace();
    addSkill(workspace, 'greet', [{ bash: true }]);
    const pidFile = join(workspace.project, 'pid');
    const server = await start(workspace, () => recordsAndSleeps(pidFile));
    const controller = new AbortController();

    const running = evaluate(workspace, launcher, {
      signal: controller.signal,
    });
    const pids = await bothSleeping(pidFile);
    controller.abort();
    const { text, failed } = await running;

    for (const pid of pids) {
      await gone(pid);
    }
    expect(server.requests).toHaveLength(2);
    expect(text).toContain('Stopped');
    expect(failed).toBe(true);
    expect(runFolders()).toEqual([]);
  });

  test('Ctrl-C on the command line stops pi and what it runs', async () => {
    const workspace = createWorkspace();
    addSkill(workspace, 'greet', [{ bash: true }]);
    const pidFile = join(workspace.project, 'pid');
    await start(workspace, () => recordsAndSleeps(pidFile));
    const cli = spawn(
      process.execPath,
      [
        join(REPOSITORY, 'extensions', 'cli.ts'),
        'evals',
        'skills/greet',
        '--model',
        'local/m',
        '--yes',
        '--approve',
        '--pi',
        launcher.args[0] ?? launcher.command,
      ],
      {
        cwd: workspace.project,
        env: {
          ...process.env,
          PATH: `${join(REPOSITORY, 'node_modules', '.bin')}:${process.env.PATH ?? ''}`,
        },
        stdio: 'ignore',
      },
    );
    const pids = await bothSleeping(pidFile);

    cli.kill('SIGINT');
    const status = await new Promise((done) => {
      cli.on('exit', done);
    });

    for (const pid of pids) {
      await gone(pid);
    }
    expect(status).toBe(1);
  });

  test('commands check the folder the model worked in', async () => {
    const workspace = createWorkspace();
    addSkill(workspace, 'greet', [
      {
        checks: [
          { command: ['test', '-f', 'out.txt'] },
          { command: ['grep', '-q', 'MAGIC', 'out.txt'] },
        ],
      },
    ]);
    await start(workspace, followsSkill);

    const { text } = await evaluate(workspace, launcher);

    expect(text).toContain('with the skill 1 of 1 passed, without it 0 of 1.');
    expect(text).toContain(
      'command ["grep","-q","MAGIC","out.txt"] exited with 1',
    );
  });

  test('a link does not let a file check look outside', async () => {
    const workspace = createWorkspace();
    const secret = workspace.write('secret.txt', 'MAGIC');
    addSkill(workspace, 'greet', [{ bash: true }]);
    await start(workspace, (request) =>
      request.toolResults === 0
        ? call('bash', { command: `ln -s '${secret}' out.txt` })
        : { text: 'done' },
    );

    const { text } = await evaluate(workspace, launcher);

    expect(text).toContain('out.txt leaves the working folder through a link');
  });

  test('/pi-dev evals sends nothing when the plan is declined', async () => {
    const running = startRpcPi(
      launcher,
      [
        join(REPOSITORY, 'extensions', 'index.ts'),
        join(import.meta.dirname, 'fixtures', 'trigger-model.ts'),
      ],
      'project',
    );
    try {
      const workspace = createWorkspace();
      addSkill(workspace, 'greet', [{ maxRequests: 4 }]);
      running.send({
        type: 'prompt',
        message: `/pi-dev evals ${join(workspace.project, 'skills/greet')}`,
      });

      const question = await running.next(({ method }) => method === 'confirm');
      running.send({
        type: 'extension_ui_response',
        id: question.id,
        confirmed: false,
      });
      const answer = await running.next(({ method }) => method === 'notify');

      expect(question.message).toContain(
        'at most 8 model requests by pi; a provider may resend a failed one',
      );
      expect(answer.message).toContain('No request was sent.');
    } finally {
      running.stop();
    }
  });
});

test('without --yes only the plan is shown', () => {
  const workspace = createWorkspace();
  addSkill(workspace, 'greet', [
    { bash: true },
    {
      name: 'second',
      maxRequests: 4,
      checks: [{ command: ['node', 'check.js'] }],
    },
  ]);

  const { status, stderr } = workspace.cli(
    'evals',
    'skills/greet',
    '--model',
    'local/m',
    '--runs',
    '2',
  );

  expect(status).toBe(2);
  expect(stderr).toContain(
    '8 runs on local/m, at most 56 model requests by pi',
  );
  expect(stderr).toContain('not a sandbox');
  expect(stderr).toContain(
    'bash: greet / greeting. What the model runs there is neither counted nor contained',
  );
  expect(stderr).toContain('greet / second: ["node","check.js"]');
});

test.each([
  ['a command check', { checks: [{ command: ['true'] }] }],
  ['bash', { bash: true }],
])('%s needs a trusted folder', (_name, task) => {
  const workspace = createWorkspace();
  addSkill(workspace, 'greet', [task]);

  expect(
    workspace.cli('evals', 'skills/greet', '--model', 'local/m', '--yes'),
  ).toMatchObject({
    status: 2,
    stderr: expect.stringContaining('--approve'),
  });
});

test.each<[string, (Task & { maxrequests?: number }) | undefined, string]>([
  ['no tasks', undefined, 'No tasks found'],
  ['a misspelled key', { maxrequests: 2 }, 'unknown key "maxrequests"'],
  ['a limit of zero', { maxRequests: 0 }, 'maxRequests must be >= 1'],
  ['no checks', { checks: [] }, 'checks must not have fewer'],
  ['a check of another shape', { checks: [{ exists: 'a' }] }, 'check 1'],
  ['a check outside', { checks: [{ file: '../a' }] }, 'relative path inside'],
  ['an absolute check', { checks: [{ file: '/etc/hosts' }] }, 'relative path'],
  ['files outside evals', { files: '..' }, 'folder inside evals'],
  ['the evals folder as files', { files: '.' }, 'folder inside evals'],
])('%s is refused', (_name, task, expected) => {
  const workspace = createWorkspace();
  addSkill(workspace, 'greet', task ? [task] : []);

  expect(() => planEvals(workspace.project, ['skills'])).toThrow(expected);
});

test.each([
  ['.pi settings', '.pi/settings.json', 'contains .pi'],
  ['a link', undefined, 'is a link'],
])('task files with %s are refused', (_name, path, expected) => {
  const workspace = createWorkspace();
  addSkill(workspace, 'greet', [{ files: 'start' }]);
  workspace.write('skills/greet/evals/start/a.txt', 'a');
  if (path) {
    workspace.write(`skills/greet/evals/start/${path}`, '{}');
  } else {
    symlinkSync(
      workspace.project,
      join(workspace.project, 'skills/greet/evals/start/out'),
    );
  }

  expect(() => planEvals(workspace.project, ['skills'])).toThrow(expected);
});
