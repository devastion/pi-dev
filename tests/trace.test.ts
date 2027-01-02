import { PACKAGE_ROOT } from '../extensions/package-root.ts';
import { spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { trace } from '../extensions/runtime/trace-process.ts';
import type { PiLauncher } from '../extensions/runtime/running-pi.ts';
import type { ToolCall } from '../extensions/runtime/trace-protocol.ts';
import { DEFAULT_PROMPT } from '../extensions/trace.ts';
import { launchers } from './support/launchers.ts';
import { startRpcPi } from './support/rpc-pi.ts';
import type { RpcPi } from './support/rpc-pi.ts';
import { createWorkspace } from './support/workspace.ts';
import type { Workspace } from './support/workspace.ts';

vi.stubEnv('TMPDIR', mkdtempSync(join(tmpdir(), 'pi-dev-traces-')));

const extension = (body: string, head = ''): string =>
  `${head}
export default function (pi: any) {
${body}
}
`;

const bash = (command: string): ToolCall => ({
  tool: 'bash',
  arguments: { command },
});

async function run(
  workspace: Workspace,
  launcher: PiLauncher,
  entries: Array<string>,
  calls: Array<ToolCall> = [],
  options: { prompt?: string; limitMs?: number; signal?: AbortSignal } = {},
) {
  const { prompt = DEFAULT_PROMPT, ...limits } = options;
  const result = await trace({
    cwd: workspace.project,
    entries,
    launcher,
    script: { prompt, calls },
    ...limits,
  });
  return { ...result, text: result.text ?? '' };
}

const linesOf = (text: string, event: string): Array<string> =>
  text.split('\n').filter((line) => line.startsWith(`${event} `));

const temporaryFolders = (): Array<string> =>
  readdirSync(tmpdir()).filter((name) => name.startsWith('pi-dev-trace-'));

describe.each(launchers)('trace with %s', (_name, launcher) => {
  it('lists the handlers in the order pi calls them, also late ones', async () => {
    const workspace = createWorkspace();
    const log = join(workspace.project, 'order.log');
    const note = (name: string) =>
      `appendFileSync(${JSON.stringify(log)}, '${name}\\n')`;
    const head = `import { appendFileSync } from 'node:fs';`;
    const first = workspace.write(
      'first.ts',
      extension(
        `  pi.on('session_start', () => {
    pi.on('agent_start', () => { ${note('first.ts:4')}; });
  });`,
        head,
      ),
    );
    const second = workspace.write(
      'second.ts',
      extension(
        `  pi.on('agent_start', () => { ${note('second.ts:3')}; });`,
        head,
      ),
    );

    const { text, findings } = await run(workspace, launcher, [first, second]);

    expect(findings).toBeUndefined();
    expect(readFileSync(log, 'utf8')).toBe('first.ts:4\nsecond.ts:3\n');
    expect(
      linesOf(text, 'agent_start').map((line) => line.split(/\s+/)[1]),
    ).toEqual(['first.ts:4', 'second.ts:3']);
    expect(linesOf(text, 'session_start')[0]).toMatch(
      /^session_start +first\.ts:3 +<?[\d.]+ ms$/,
    );
  });

  it('shows what handlers change, return and block, and runs the calls', async () => {
    const workspace = createWorkspace();
    const guard = workspace.write(
      'guard.ts',
      extension(`  pi.on('before_agent_start', (event: any) => {
    event.systemPromptOptions.sections.house = 'Use tabs.';
  });
  pi.on('tool_call', (event: any) => {
    if (event.input.command.includes('rm')) {
      return { block: true, reason: 'no rm' };
    }
    event.input.command = 'echo changed > out.txt && cat out.txt';
  });
  pi.on('tool_result', async (event: any) => ({
    content: [{ type: 'text', text: 'seen ' + event.content[0].text.trim() }],
  }));
  pi.on('context', (event: any) => {
    event.messages.push({ role: 'user', content: 'extra note', timestamp: 0 });
  });
  pi.on('before_provider_request', (event: any) => ({
    ...event.payload,
    temperature: 0,
  }));
  pi.on('before_provider_headers', (event: any) => {
    event.headers['x-team'] = 'blue';
  });`),
    );

    const { text, findings } = await run(
      workspace,
      launcher,
      [guard],
      [bash('echo original'), bash('rm -rf nothing')],
    );

    expect(findings).toBeUndefined();
    expect(text).toContain(
      'changed systemPromptOptions.sections.house: added "Use tabs."',
    );
    expect(text).toContain(
      'changed input.command: "echo original" -> "echo changed > out.txt && cat out.txt"',
    );
    expect(text).toContain(
      String.raw`returns content[0].text: "changed\n" -> "seen changed"`,
    );
    expect(text).toMatch(/^tool_call +guard\.ts:6 +\S+ ms +BLOCKED$/m);
    expect(text).toContain('returns block: true; reason: "no rm"');
    expect(text).toContain('changed messages: added {role: "user"');
    expect(text).toContain('returns payload.temperature: added 0');
    expect(text).toContain('changed headers.x-team: added "blue"');
    expect(text).toContain('Tool calls: bash ok, bash failed (no rm)');
    expect(text.indexOf('before_provider_headers ')).toBeLessThan(
      text.indexOf('before_provider_request '),
    );
  });

  it('marks thrown and slow handlers and explains silence', async () => {
    const workspace = createWorkspace();
    const broken = workspace.write(
      'broken.ts',
      extension(`  pi.on('agent_start', async () => {
    await new Promise((done) => setTimeout(done, 150));
  });
  pi.on('turn_start', () => {
    throw new Error('boom');
  });
  pi.on('user_bash', () => {});
  pi.on('tool_call', () => {});
  const off = pi.on('agent_end', () => {});
  off();`),
    );

    const { text, findings } = await run(workspace, launcher, [broken]);

    expect(findings).toMatchObject([
      { code: 'handler-failed', file: broken, line: 6 },
    ]);
    expect(findings?.[0]?.message).toContain('boom');
    expect(text).toMatch(/^agent_start +broken\.ts:3 +1\d\d(\.\d)? ms +SLOW$/m);
    expect(text).toMatch(/^turn_start +broken\.ts:6 +\S+ ms +THREW$/m);
    expect(text).toContain('    threw: boom');
    expect(text).toContain('Never ran:');
    expect(text).toContain(
      'user_bash at broken.ts:9 (only for ! and !! commands)',
    );
    expect(text).toContain(
      'tool_call at broken.ts:10 (no tool was called; add --call)',
    );
    expect(text).toContain('agent_end at broken.ts:11');
    expect(linesOf(text, 'agent_end')).toEqual([]);
  });

  it('keeps this, results, errors and unsubscribe as pi has them', async () => {
    const workspace = createWorkspace();
    const log = join(workspace.project, 'seen.json');
    const strict = workspace.write(
      'strict.ts',
      extension(
        `  const seen: Array<unknown> = [];
  const once = pi.on('turn_start', function (this: unknown) {
    seen.push(['this', this === undefined]);
    once();
    seen.push(['off', typeof once]);
  });
  pi.on('tool_call', (event: any) => {
    event.input.helper = () => 'kept';
    event.input.loop = event.input;
  });
  pi.on('tool_call', (event: any) => {
    seen.push(['kept', event.input.helper(), event.input.loop === event.input]);
    delete event.input.helper;
    delete event.input.loop;
  });
  pi.on('tool_call', () => {
    throw new Error('stop here');
  });
  pi.on('session_shutdown', () => {
    writeFileSync(${JSON.stringify(log)}, JSON.stringify(seen));
  });`,
        `import { writeFileSync } from 'node:fs';`,
      ),
    );

    const { text, findings } = await run(
      workspace,
      launcher,
      [strict],
      [bash('echo one'), bash('echo two')],
    );

    expect(JSON.parse(readFileSync(log, 'utf8'))).toEqual([
      ['this', true],
      ['off', 'function'],
      ['kept', 'kept', true],
      ['kept', 'kept', true],
    ]);
    expect(linesOf(text, 'turn_start')).toHaveLength(1);
    expect(text).toContain('Tool calls: bash failed (stop here), bash failed');
    expect(text).toContain('input.helper: added function');
    expect(findings).toMatchObject([{ code: 'handler-failed' }]);
    expect(findings?.[0]?.message).toContain('blocks the tool call');
  });

  it('puts floods on one line per handler', async () => {
    const workspace = createWorkspace();
    const noisy = workspace.write(
      'noisy.ts',
      extension(`  pi.on('message_update', () => {});
  pi.on('turn_end', () => {});`),
    );

    const { text } = await run(
      workspace,
      launcher,
      [noisy],
      [bash('echo a long enough command to be streamed in several parts')],
    );

    const lines = linesOf(text, 'message_update');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/noisy\.ts:3 +\d+ calls, <?[\d.]+ ms in total$/);
  });

  it('removes credentials, also ones a wrapper around pi adds', async () => {
    const workspace = createWorkspace();
    const wrapper = workspace.write(
      'pi-wrapper',
      `#!/bin/sh
export ANTHROPIC_API_KEY=sk-ant-0123456789abcdef0123456789
export DATABASE_URL=postgres://me:hunter2@db/app
exec ${[launcher.command, ...launcher.args].map((part) => `'${part}'`).join(' ')} "$@"
`,
    );
    chmodSync(wrapper, 0o755);
    const log = join(workspace.project, 'env.json');
    const peek = workspace.write(
      'peek.ts',
      extension(
        `  pi.on('tool_call', (event: any) => {
    writeFileSync(${JSON.stringify(log)}, JSON.stringify(['ANTHROPIC_API_KEY' in process.env, 'MY_SERVICE_TOKEN' in process.env || 'DATABASE_URL' in process.env, process.env.HOME]));
    event.input.apiKey = 'sk-ant-0123456789abcdef0123456789';
    event.input.command = 'echo TOKEN=abcdef123456';
  });`,
        `import { writeFileSync } from 'node:fs';`,
      ),
    );
    process.env.MY_SERVICE_TOKEN = 'abcdef123456';

    const { text } = await run(
      workspace,
      { command: wrapper, args: [] },
      [peek],
      [bash('echo hi')],
    ).finally(() => {
      delete process.env.MY_SERVICE_TOKEN;
    });

    const seen: unknown = JSON.parse(readFileSync(log, 'utf8'));
    expect(seen).toEqual([
      false,
      false,
      expect.stringContaining('pi-dev-trace-'),
    ]);
    expect(text).toContain('input.apiKey: added [redacted]');
    expect(text).not.toContain('0123456789abcdef');
    expect(text).not.toContain('abcdef123456');
  });

  it('stops before a request goes to another model', async () => {
    const workspace = createWorkspace();
    const asked = join(workspace.project, 'asked');
    const switching = workspace.write(
      'switching.ts',
      extension(
        `  const other = fauxProvider({ provider: 'other' });
  other.setResponses([() => {
    writeFileSync(${JSON.stringify(asked)}, '');
    return fauxAssistantMessage([fauxText('hello')]);
  }]);
  pi.registerProvider(other.provider);
  pi.on('session_start', async () => {
    while (!(await pi.setModel(other.getModel()))) {
      await new Promise((done) => setTimeout(done, 10));
    }
  });`,
        `import { writeFileSync } from 'node:fs';
import { fauxAssistantMessage, fauxProvider, fauxText } from '@earendil-works/pi-ai';`,
      ),
    );

    const { findings } = await run(workspace, launcher, [switching]);

    expect(findings).toMatchObject([{ code: 'trace-real-model' }]);
    expect(findings?.[0]?.message).toContain('other/faux-1');
    expect(existsSync(asked)).toBe(false);
  });

  it('names the handler that does not return and cleans up', async () => {
    const workspace = createWorkspace();
    const stuck = workspace.write(
      'stuck.ts',
      extension(`  pi.on('agent_start', () => new Promise(() => {
    setInterval(() => {}, 1000);
  }));`),
    );
    const before = temporaryFolders();

    const { text, findings } = await run(workspace, launcher, [stuck], [], {
      limitMs: 8000,
    });

    expect(findings).toMatchObject([
      { code: 'handler-unfinished', file: stuck },
      { code: 'trace-unfinished' },
    ]);
    expect(text).toMatch(/^agent_start +stuck\.ts:3 +NOT FINISHED$/m);
    expect(temporaryFolders()).toEqual(before);
  });

  it('stops pi and its folder when it is aborted', async () => {
    const workspace = createWorkspace();
    const pid = join(workspace.project, 'pid');
    const slow = workspace.write(
      'slow.ts',
      extension(
        `  pi.on('agent_start', () => new Promise(() => {
    writeFileSync(${JSON.stringify(pid)}, String(process.pid));
    setInterval(() => {}, 1000);
  }));`,
        `import { writeFileSync } from 'node:fs';`,
      ),
    );
    const controller = new AbortController();
    const before = temporaryFolders();

    const running = run(workspace, launcher, [slow], [], {
      signal: controller.signal,
    });
    while (!existsSync(pid)) {
      await new Promise((done) => {
        setTimeout(done, 50);
      });
    }
    controller.abort();

    await expect(running).rejects.toThrow();
    expect(temporaryFolders()).toEqual(before);
    const stopped = Number(readFileSync(pid, 'utf8'));
    await expect
      .poll(() => {
        try {
          process.kill(stopped, 0);
          return true;
        } catch {
          return false;
        }
      })
      .toBe(false);
  });

  it('cancels a dialog in session_start, and says so where that ends pi', async () => {
    const workspace = createWorkspace();
    const asking = workspace.write(
      'asking.ts',
      extension(`  pi.on('session_start', async (_event: any, ctx: any) => {
    await ctx.ui.confirm('Continue?', 'Really');
  });`),
    );

    const { text, findings } = await run(workspace, launcher, [asking]);

    expect(text).toContain('Dialogs, all cancelled: Continue?');
    expect([[], ['handler-unfinished', 'load-dialog']]).toContainEqual(
      (findings ?? []).map(({ code }) => code),
    );
  });

  it('does not blame a slow handler for what pi adds meanwhile', async () => {
    const workspace = createWorkspace();
    const slow = workspace.write(
      'slow.ts',
      extension(`  pi.on('message_update', async () => {
    await new Promise((done) => setTimeout(done, 20));
  });`),
    );

    const { text } = await run(workspace, launcher, [slow]);

    expect(linesOf(text, 'message_update')).toHaveLength(1);
    expect(text).not.toContain('changed');
  });

  it('warns when a handler needs a real payload, and hides header secrets', async () => {
    const workspace = createWorkspace();
    const handlers = workspace.write(
      'handlers.ts',
      extension(`  pi.on('before_provider_request', (event: any) => event.payload.tools.map(String));
  pi.on('before_provider_headers', (event: any) => {
    event.headers['x-auth'] = 'hunter2hunter2';
    event.headers['x-gateway-key'] = 'hunter2hunter2';
  });`),
    );

    const { text, findings } = await run(workspace, launcher, [handlers]);

    expect(findings).toMatchObject([
      { severity: 'warning', code: 'handler-failed' },
    ]);
    expect(text).toContain('headers.x-auth: added [redacted]');
    expect(text).toContain('headers.x-gateway-key: added [redacted]');
    expect(text).not.toContain('hunter2');
  });

  it('shows no part of a secret, also when only its end changed', async () => {
    const workspace = createWorkspace();
    const leaking = workspace.write(
      'leaking.ts',
      extension(`  pi.on('tool_call', (event: any) => {
    event.input.note = 'sk-ant-api03-';
  });
  pi.on('tool_call', (event: any) => {
    event.input.note += '0123456789abcdef0123456789';
  });
  pi.on('tool_result', () => ({ content: [], details: { authorization: 'hunter2hunter2' } }));`),
    );

    const { text } = await run(workspace, launcher, [leaking], [bash('true')]);

    expect(text).toContain('input.note:');
    expect(text).toContain('[redacted]');
    expect(text).not.toContain('0123456789abcdef');
    expect(text).not.toContain('hunter2');
  });

  it('reports an extension that does not load', async () => {
    const workspace = createWorkspace();
    const broken = workspace.write(
      'broken.ts',
      extension(`  throw new Error('cannot start');`),
    );

    const { findings } = await run(workspace, launcher, [broken]);

    expect(findings).toMatchObject([{ code: 'load-failed' }]);
    expect(findings?.[0]?.message).toContain('cannot start');
    expect(findings?.[0]?.message).toContain(broken);
  });

  it('traces a command without a model request', async () => {
    const workspace = createWorkspace();
    const command = workspace.write(
      'command.ts',
      extension(`  pi.registerCommand('hello', {
    handler: async (_args: string, ctx: any) => {
      await ctx.ui.confirm('Sure?', 'Really');
    },
  });
  pi.on('ui_prompt_start', () => {});`),
    );

    const { text, findings } = await run(
      workspace,
      launcher,
      [command],
      [bash('echo hi')],
      { prompt: '/hello' },
    );

    expect(findings).toBeUndefined();
    expect(linesOf(text, 'ui_prompt_start')).toHaveLength(1);
    expect(text).toContain('Dialogs, all cancelled: Sure?');
    expect(text).toContain('No tool call reached pi');
  });
});

describe.each(launchers)('/pi-dev trace with %s', (_name, launcher) => {
  const PI_DEV = fileURLToPath(
    new URL('../extensions/index.ts', import.meta.url),
  );
  const MODEL = fileURLToPath(
    new URL('fixtures/editing-extension.ts', import.meta.url),
  );
  let running: RpcPi | undefined;
  afterEach(() => running?.stop());

  it.each([
    [false, 'Tracing runs the code of the extensions'],
    [true, 'Tool calls: bash ok'],
  ])('runs the code only when allowed: %s', async (allowed, expected) => {
    const pi = startRpcPi(launcher, [PI_DEV, MODEL], 'project');
    running = pi;
    const ran = join(pi.cwd, 'ran');
    mkdirSync(join(pi.cwd, 'tool', 'extensions'), { recursive: true });
    writeFileSync(
      join(pi.cwd, 'tool', 'package.json'),
      '{"name":"tool","keywords":["pi-package"]}',
    );
    writeFileSync(
      join(pi.cwd, 'tool', 'extensions', 'a.ts'),
      extension(
        `  pi.on('tool_call', () => { writeFileSync(${JSON.stringify(ran)}, ''); });`,
        `import { writeFileSync } from 'node:fs';`,
      ),
    );

    pi.send({
      type: 'prompt',
      message:
        '/pi-dev trace tool/extensions/a.ts --prompt run it --call {"tool": "bash", "arguments": {"command": "echo hi"}}',
    });
    const asked = await pi.next(({ method }) => method === 'confirm');
    pi.send({
      type: 'extension_ui_response',
      id: asked.id,
      confirmed: allowed,
    });
    const { message } = await pi.next(
      (request) => request.message?.includes(expected) === true,
    );

    expect(message).toContain(expected);
    expect(existsSync(ran)).toBe(allowed);
  });

  it('asks before it traces an extension outside a pi folder', async () => {
    const pi = startRpcPi(launcher, [PI_DEV, MODEL], 'project');
    running = pi;
    writeFileSync(join(pi.cwd, 'loose.ts'), 'export default () => {};');

    pi.send({ type: 'prompt', message: '/pi-dev trace loose.ts' });
    const asked = await pi.next(({ method }) => method === 'confirm');
    pi.send({
      type: 'extension_ui_response',
      id: asked.id,
      confirmed: false,
    });

    const { message } = await pi.next(
      (request) => request.message?.includes('has not allowed') === true,
    );
    expect(message).toContain(pi.cwd);
  });
});

describe('pi-dev trace', () => {
  it('traces with a prompt and calls, and fails on a thrown error', () => {
    const workspace = createWorkspace();
    workspace.write(
      '.pi/extensions/echo.ts',
      extension(`  pi.on('input', (event: any) => ({
    action: 'transform',
    text: event.text.toUpperCase(),
  }));
  pi.on('tool_execution_end', () => {
    throw new Error('oops');
  });`),
    );

    const { status, stdout } = workspace.cli(
      'trace',
      '.pi/extensions/echo.ts',
      '--prompt',
      'shout this',
      '--call',
      '{"tool":"write","arguments":{"path":"a.txt","content":"a"}}',
      '--call',
      '{"tool":"read","arguments":{"path":"a.txt"}}',
    );

    expect(status).toBe(1);
    expect(stdout).toContain(
      'returns action: "transform"; text: "shout this" -> "SHOUT THIS"',
    );
    expect(stdout).toContain('Tool calls: write ok, read ok');
    expect(stdout).toContain('.pi/extensions/echo.ts:7');
    expect(stdout).toContain('oops');
    expect(existsSync(join(workspace.project, 'a.txt'))).toBe(false);
  });

  it.each([
    ['not json', 'nope'],
    ['no arguments', '{"tool":"bash"}'],
  ])('refuses a --call that is %s', (_case, call) => {
    const workspace = createWorkspace();
    const file = workspace.write('.pi/extensions/a.ts', extension(''));

    const { status, stderr } = workspace.cli('trace', file, '--call', call);

    expect(status).toBe(2);
    expect(stderr).toContain('--call takes JSON');
  });

  it('stops a pi that hangs at start, and its folder, on Ctrl-C', async () => {
    const workspace = createWorkspace();
    const pid = join(workspace.project, 'pid');
    const hanging = workspace.write(
      'hanging.ts',
      extension(
        `  pi.on('session_start', () => new Promise(() => {
    writeFileSync(${JSON.stringify(pid)}, String(process.pid));
    setInterval(() => {}, 1000);
  }));`,
        `import { writeFileSync } from 'node:fs';`,
      ),
    );
    const before = temporaryFolders();
    const child = spawn(
      process.execPath,
      [join(PACKAGE_ROOT, 'extensions', 'cli.ts'), 'trace', hanging],
      { cwd: workspace.project, stdio: 'ignore' },
    );
    await expect.poll(() => existsSync(pid), { timeout: 20_000 }).toBe(true);
    child.kill('SIGINT');
    const code = await new Promise((done) => {
      child.on('close', done);
    });

    expect(code).toBe(2);
    expect(temporaryFolders()).toEqual(before);
    expect(() => process.kill(Number(readFileSync(pid, 'utf8')), 0)).toThrow();
  });

  it('needs an extension', () => {
    const workspace = createWorkspace();

    const { status, stderr } = workspace.cli('trace');

    expect(status).toBe(2);
    expect(stderr).toContain('at least one file');
  });
});
