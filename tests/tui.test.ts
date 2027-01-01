import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test, vi } from 'vite-plus/test';
import type { JsonReport } from '../extensions/render.ts';
import { parseTuiRequest, tuiSnapshot } from '../extensions/tui-snapshot.ts';
import { launchers } from './support/launchers.ts';
import { startRpcPi } from './support/rpc-pi.ts';
import type { RpcPi } from './support/rpc-pi.ts';
import { createWorkspace } from './support/workspace.ts';

const CLI = fileURLToPath(new URL('../extensions/cli.ts', import.meta.url));

const hasTmux = spawnSync('tmux', ['-V']).error === undefined;
const needsTmux = hasTmux ? '' : ' (skipped: tmux is not on PATH)';

const MENU = `export default (pi) => {
  pi.registerCommand("menu", { description: "menu", handler: async (args, ctx) => {
    ctx.ui.notify("picked " + await ctx.ui.select("Pick " + args, ["alpha", "beta"]));
  } });
};`;
const WIDE = `export default (pi) => {
  pi.registerCommand("wide", { description: "wide", handler: async (_args, ctx) => {
    await ctx.ui.custom(() => ({ render: () => ["x".repeat(100)], invalidate() {} }));
  } });
};`;
const BUSY = `import { writeFileSync } from "node:fs";
export default (pi) => {
  pi.registerCommand("busy", { description: "busy", handler: async (args, ctx) => {
    let ticks = 0;
    setInterval(() => ctx.ui.setStatus("busy", "tick " + ticks++), 50);
    if (args) writeFileSync(args, JSON.stringify({ pi: process.pid, server: Number(process.env.TMUX.split(",")[1]), home: process.env.HOME }));
  } });
};`;
const REACHABLE = `export default (pi) => {
  pi.registerCommand("reachable", { description: "reachable", handler: async (_args, ctx) => {
    const providers = [...new Set(ctx.modelRegistry.getAvailable().map((model) => model.provider))];
    const keys = Object.keys(process.env).filter((name) => /KEY|TOKEN|SECRET/.test(name));
    ctx.ui.notify("providers=" + providers + " model=" + ctx.model.id + " keys=" + keys.length);
  } });
};`;

const STARTS_AGENT = `export default (pi) => {
  pi.on("before_provider_request", (_event, ctx) => { ctx.ui.notify("a request was made"); });
  pi.registerCommand("ask", { description: "ask", handler: async () => {
    pi.sendUserMessage("hello model");
  } });
};`;

interface Marker {
  pi: number;
  server: number;
  home: string;
}

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function expectAllGone(marker: string): Promise<void> {
  const { pi, server, home }: Marker = JSON.parse(readFileSync(marker, 'utf8'));
  await vi.waitFor(
    () => {
      expect([isAlive(pi), isAlive(server), existsSync(home)]).toEqual([
        false,
        false,
        false,
      ]);
    },
    { timeout: 10_000, interval: 100 },
  );
}

const waitForMarker = (marker: string): Promise<void> =>
  vi.waitFor(
    () => {
      expect(readFileSync(marker, 'utf8')).toContain('}');
    },
    { timeout: 30_000, interval: 100 },
  );

function extensionFile(source: string): string {
  const file = join(mkdtempSync(join(tmpdir(), 'pi-dev-tui-ext-')), 'ext.ts');
  writeFileSync(file, source);
  return realpathSync(file);
}

describe.each(launchers)(
  `tui snapshots with %s${needsTmux}`,
  (name, launcher) => {
    const viaCli = name.includes('/') ? ['--pi', name] : [];
    const report = (
      source: string,
      ...args: Array<string>
    ): JsonReport & { status: number | null } => {
      const { write, cli } = createWorkspace();
      write('ext.ts', source);
      const { status, stdout } = cli(
        'tui',
        'ext.ts',
        '--json',
        ...viaCli,
        ...args,
      );
      const document: JsonReport = JSON.parse(stdout);
      return { status, ...document };
    };

    test.skipIf(!hasTmux)(
      'lets no model be reached, whatever the environment and the launcher add',
      async () => {
        vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-canary');
        vi.stubEnv('OPENAI_API_KEY', 'sk-canary');
        const { findings, text } = await tuiSnapshot(
          async () => launcher,
          tmpdir(),
          parseTuiRequest([extensionFile(REACHABLE)], {
            run: '/reachable',
            widths: '120',
          }),
        );
        vi.unstubAllEnvs();

        expect(findings).toEqual([]);
        expect(text).toContain('providers=pi-dev model=no-model keys=0');
      },
    );

    test.skipIf(!hasTmux)(
      'runs the command, sends the keys and prints the screen at each width',
      () => {
        const { status, findings, text } = report(
          MENU,
          '--run',
          '/menu one',
          '--keys',
          'Down Enter',
          '--widths',
          '40,60',
        );

        expect(findings).toEqual([]);
        expect(status).toBe(0);
        const [, narrow = '', wide = ''] = (text ?? '').split(/=== .* ===/);
        for (const screen of [narrow, wide]) {
          expect(screen).toContain('picked beta');
          expect(screen).toContain('~/project');
        }
        expect(narrow).toContain('─'.repeat(40));
        expect(narrow).not.toContain('─'.repeat(41));
        expect(wide).toContain('─'.repeat(60));
      },
    );

    test.skipIf(!hasTmux)(
      'reports the crash of a line that is wider than the terminal',
      () => {
        const { status, findings, text } = report(
          WIDE,
          '--run',
          '/wide',
          '--widths',
          '40,120',
        );

        expect(status).toBe(1);
        expect(findings).toEqual([
          expect.objectContaining({
            code: 'tui-crashed',
            message: expect.stringMatching(
              /at 40 columns.*Rendered line \d+ exceeds terminal width \(100 > 40\)/,
            ),
          }),
        ]);
        expect(findings[0]?.message).not.toContain('pi-dev-tui-');
        expect(text).toContain('x'.repeat(100));
      },
    );

    test.skipIf(!hasTmux).each([
      [
        'an extension that does not load',
        'export default () => { throw new Error("no config"); };',
        [],
        'tui-load-failed',
        'no config',
      ],
      [
        'an unknown command, without sending it to a model',
        MENU,
        ['--run', '/nothing'],
        'tui-unknown-command',
        '/nothing is not a command',
      ],
      [
        'an unknown command that keys type',
        MENU,
        ['--keys', '/nope Escape Enter'],
        'tui-unknown-command',
        '/nope is not a command',
      ],
      [
        'a screen that never settles',
        BUSY,
        ['--run', '/busy'],
        'tui-unsettled',
        'never settled at 60 columns',
      ],
      [
        'a command that ends pi',
        'export default (pi) => pi.registerCommand("bye", { description: "x", handler: async (_a, ctx) => ctx.shutdown() });',
        ['--run', '/bye'],
        'tui-ended',
        'pi ended at 60 columns',
      ],
    ])('reports %s', (_case, source, args, code, message) => {
      const { findings } = report(source, '--widths', '60', ...args);

      expect(findings).toEqual([
        expect.objectContaining({
          code,
          message: expect.stringContaining(message),
        }),
      ]);
    });

    test.skipIf(!hasTmux)(
      'holds back the request of a command that starts the agent',
      () => {
        const { findings, text } = report(
          STARTS_AGENT,
          '--run',
          '/ask',
          '--widths',
          '60',
        );

        expect(findings).toEqual([
          expect.objectContaining({ code: 'tui-unsettled' }),
        ]);
        expect(text).toContain('hello model');
        expect(text).not.toContain('a request was made');
        expect(text).not.toContain('Connection error');
      },
    );

    test.skipIf(!hasTmux)(
      'writes one file per width that stays the same, and leaves other files alone',
      () => {
        const { project, write, cli } = createWorkspace();
        write('ext.ts', MENU);
        const run = (out: string) =>
          cli(
            'tui',
            'ext.ts',
            '--run',
            '/menu',
            '--widths',
            '40,80',
            '--out',
            out,
            ...viaCli,
          );
        const read = () =>
          ['tui-40.txt', 'tui-80.txt'].map((file) =>
            readFileSync(join(project, 'shots', file), 'utf8'),
          );

        expect(run('shots').status).toBe(0);
        const first = read();
        expect(run('shots').status).toBe(0);

        expect(read()).toEqual(first);
        expect(readdirSync(join(project, 'shots'))).toHaveLength(2);
        expect(first[0]).toMatch(/^--- pi-dev tui 40x24 ---\n/);
        expect(first[0]).toContain('→ alpha');
        expect(first.join('')).not.toContain('pi-dev-tui');
        expect(first.join('')).not.toContain(project);

        const own = write('mine/tui-80.txt', 'my notes\n');
        const refused = run('mine');

        expect(refused.status).toBe(2);
        expect(refused.stderr).toContain('was not written by pi-dev tui');
        expect(readFileSync(own, 'utf8')).toBe('my notes\n');
        expect(readdirSync(join(project, 'mine'))).toEqual(['tui-80.txt']);
      },
    );

    test.skipIf(!hasTmux)(
      'writes the load failure to the file of every width',
      () => {
        const { project, write, cli } = createWorkspace();
        write(
          'ext.ts',
          'export default () => { throw new Error("no config"); };',
        );

        const { status } = cli(
          'tui',
          'ext.ts',
          '--widths',
          '40,80',
          '--out',
          'shots',
          ...viaCli,
        );

        expect(status).toBe(1);
        for (const file of ['tui-40.txt', 'tui-80.txt']) {
          expect(readFileSync(join(project, 'shots', file), 'utf8')).toContain(
            'no config',
          );
        }
      },
    );

    test.skipIf(!hasTmux)(
      'takes paths with spaces, quotes, $, newlines and a final semicolon',
      () => {
        const { project, write, cli } = createWorkspace();
        const odd = 'a b \'c\' "d" $HOME #{pid}\ne;';
        write(`${odd}/index.ts`, MENU);

        const { status, stdout, stderr } = cli(
          'tui',
          odd,
          '--run',
          "/menu 'q' $HOME ;",
          '--widths',
          '60',
          '--out',
          `${odd}/out;`,
          ...viaCli,
        );

        expect(stderr).toBe('');
        expect(stdout).toContain("Pick 'q' $HOME ;");
        expect(status).toBe(0);
        expect(existsSync(join(project, odd, 'out;', 'tui-60.txt'))).toBe(true);
      },
    );
  },
);

describe(`tui command${needsTmux}`, () => {
  test.each([
    [['--run', 'hello'], '--run takes one slash command'],
    [['--run', '/a\nb'], '--run takes one slash command'],
    [['--widths', '40,x'], '--widths takes whole numbers'],
    [['--height', '1'], '--height takes whole numbers'],
  ])('refuses %j', (args, message) => {
    const { write, cli } = createWorkspace();
    write('ext.ts', MENU);

    const { status, stderr } = cli('tui', 'ext.ts', ...args);

    expect(status).toBe(2);
    expect(stderr).toContain(message);
  });

  test('says that it needs tmux', () => {
    const { write, cli } = createWorkspace({ PATH: '/nonexistent' });
    write('ext.ts', MENU);

    const { status, stderr } = cli('tui', 'ext.ts');

    expect(status).toBe(2);
    expect(stderr).toContain('tui needs tmux on PATH');
  });

  test.skipIf(!hasTmux)('stops pi and tmux when aborted', async () => {
    const marker = join(mkdtempSync(join(tmpdir(), 'pi-dev-tui-')), 'marker');
    const stop = new AbortController();
    const running = tuiSnapshot(
      async () => launchers[0][1],
      tmpdir(),
      parseTuiRequest([extensionFile(BUSY)], { run: `/busy ${marker}` }),
      { signal: stop.signal },
    );

    const stopped = expect(running).rejects.toThrow('stop now');
    await waitForMarker(marker);
    stop.abort(new Error('stop now'));

    await stopped;
    await expectAllGone(marker);
  });

  test.skipIf(!hasTmux)('lets pi end what an extension started', () => {
    const { project, write, cli } = createWorkspace();
    const pid = join(project, 'pid');
    write(
      'ext.ts',
      `import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
export default () => {
  const child = spawn('sleep', ['300'], { detached: true, stdio: 'ignore' });
  writeFileSync(${JSON.stringify(pid)}, String(child.pid));
  process.once('exit', () => child.kill('SIGKILL'));
};
`,
    );

    expect(cli('tui', 'ext.ts', '--widths', '60').status).toBe(0);

    expect(() => process.kill(Number(readFileSync(pid, 'utf8')), 0)).toThrow();
  });

  test.skipIf(!hasTmux).each(['SIGINT', 'SIGTERM', 'SIGKILL'] as const)(
    'leaves no pi or tmux behind when it gets %s',
    async (signal) => {
      const { project, write } = createWorkspace();
      write('ext.ts', BUSY);
      mkdirSync(join(project, 'markers'));
      const marker = join(project, 'markers', 'marker');
      const child = spawn(
        process.execPath,
        [CLI, 'tui', 'ext.ts', '--run', `/busy ${marker}`],
        { cwd: project, stdio: 'ignore' },
      );

      await waitForMarker(marker);
      child.kill(signal);

      await expectAllGone(marker);
    },
  );
});

describe.each(launchers)(
  `/pi-dev tui with %s${needsTmux}`,
  (_name, launcher) => {
    let pi: RpcPi | undefined;
    afterEach(() => pi?.stop());

    test.skipIf(!hasTmux)(
      'asks before it runs code from an undecided folder',
      async () => {
        const extensions = [
          '../extensions/index.ts',
          'fixtures/editing-extension.ts',
        ].map((path) => fileURLToPath(new URL(path, import.meta.url)));
        const running = startRpcPi(launcher, extensions, 'other');
        pi = running;
        const answer = async (confirmed: boolean) => {
          running.send({
            type: 'prompt',
            message: `/pi-dev tui ${extensionFile(MENU)} --run /menu now --keys Down Enter --widths 50`,
          });
          const { id } = await running.next(
            ({ method }) => method === 'confirm',
          );
          running.send({ type: 'extension_ui_response', id, confirmed });
          return running.next(({ message }) =>
            /=== |allowed/.test(message ?? ''),
          );
        };

        expect((await answer(false)).message).toContain('have not allowed');
        expect((await answer(true)).message).toContain('picked beta');
      },
    );
  },
);
