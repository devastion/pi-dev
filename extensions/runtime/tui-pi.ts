import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { PACKAGE_ROOT } from '../package-root.ts';
import type { PiLauncher } from './running-pi.ts';
import { startTerminal } from './tmux.ts';
import type { Pane, Terminal } from './tmux.ts';
import { onProcessExit } from './child-processes.ts';
import { withGivenNames } from './given-variables.ts';
import { TUI_FOLDER_VARIABLE, TUI_OWNER_VARIABLE } from './tui-guard.ts';
import { READY_FILE, UNKNOWN_COMMANDS_FILE } from './tui-ready.ts';

const GUARD = join(PACKAGE_ROOT, 'extensions', 'runtime', 'tui-guard.ts');
const READY = join(PACKAGE_ROOT, 'extensions', 'runtime', 'tui-ready.ts');

export const READY_LIMIT_MS = 30_000;
export const STEP_LIMIT_MS = 10_000;
const QUIET_MS = 1000;
const UNCHANGED_MS = 2000;
const POLL_MS = 50;

const KEPT_VARIABLES = ['PATH', 'SHELL', 'USER', 'LOGNAME'];

const SETTINGS = {
  quietStartup: true,
  defaultProvider: 'pi-dev',
  defaultModel: 'no-model',
};

const MODELS = {
  providers: {
    'pi-dev': {
      baseUrl: 'http://127.0.0.1:9',
      api: 'openai-completions',
      apiKey: 'none',
      models: [{ id: 'no-model' }],
    },
  },
};

export interface TuiRun {
  extensions: Array<string>;
  run: string | undefined;
  keys: Array<string>;
  columns: number;
  rows: number;
}

export interface TuiScreen {
  screen: string;
  isReady: boolean;
  isSettled: boolean;
  unknownCommands: Array<string>;
  ended?: { status: number | undefined; output: string };
}

interface Settled {
  pane: Pane;
  isSettled: boolean;
}

export async function runInTerminal(
  launcher: PiLauncher,
  request: TuiRun,
  signal: AbortSignal | undefined,
): Promise<TuiScreen> {
  signal?.throwIfAborted();
  const folder = realpathSync(mkdtempSync('/tmp/pi-dev-tui-'));
  const remove = (): void => {
    rmSync(folder, { recursive: true, force: true });
  };
  const forget = onProcessExit(remove);
  try {
    const { home, cwd, env } = prepare(folder);
    const terminal = await startTerminal({
      folder,
      cwd,
      env,
      argv: [
        launcher.command,
        ...launcher.args,
        '--no-approve',
        '--no-session',
        '-ne',
        '--tui-mode',
        'regular',
        ...[GUARD, ...request.extensions, READY].flatMap((entry) => [
          '-e',
          entry,
        ]),
      ],
      columns: request.columns,
      rows: request.rows,
    });
    try {
      const screen = await drive(terminal, folder, request, signal);
      const stable = (text: string): string =>
        text.replaceAll(home, '~').replaceAll(folder, '<tmp>');
      return {
        ...screen,
        screen: stable(screen.screen),
        ...(screen.ended && {
          ended: { ...screen.ended, output: stable(screen.ended.output) },
        }),
      };
    } finally {
      terminal.close();
    }
  } finally {
    forget();
    remove();
  }
}

async function drive(
  terminal: Terminal,
  folder: string,
  { run, keys }: TuiRun,
  signal: AbortSignal | undefined,
): Promise<TuiScreen> {
  const isReady = (): boolean => existsSync(join(folder, READY_FILE));
  let last = await settle(terminal, {
    limitMs: READY_LIMIT_MS,
    isReady,
    signal,
  });
  const wasReady = isReady();
  const act = async (action: () => Promise<void>): Promise<void> => {
    if (!last.pane.ended) {
      const before = last.pane.screen;
      await action();
      last = await settle(terminal, {
        before,
        limitMs: STEP_LIMIT_MS,
        signal,
      });
    }
  };
  if (run !== undefined && wasReady) {
    await act(() => terminal.paste(run));
    await act(() => terminal.press('Enter'));
  }
  for (const key of keys) {
    await act(() => terminal.press(key));
  }
  const { pane, isSettled } = last;
  return {
    screen: pane.screen,
    isReady: wasReady,
    isSettled,
    unknownCommands: linesOf(join(folder, UNKNOWN_COMMANDS_FILE)),
    ...(pane.ended && {
      ended: {
        status: pane.ended.status,
        output: await terminal.history(),
      },
    }),
  };
}

function prepare(folder: string): {
  home: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
} {
  const home = join(folder, 'home');
  const cwd = join(home, 'project');
  const agent = join(home, '.pi', 'agent');
  const temporary = join(folder, 'tmp');
  for (const dir of [cwd, agent, temporary]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(join(agent, 'settings.json'), JSON.stringify(SETTINGS));
  writeFileSync(join(agent, 'models.json'), JSON.stringify(MODELS));
  const env = withGivenNames({
    ...Object.fromEntries(
      KEPT_VARIABLES.map((name) => [name, process.env[name]]),
    ),
    HOME: home,
    TMPDIR: temporary,
    LANG: 'en_US.UTF-8',
    PI_CODING_AGENT_DIR: agent,
    PI_OFFLINE: '1',
    [TUI_FOLDER_VARIABLE]: folder,
    [TUI_OWNER_VARIABLE]: String(process.pid),
  });
  return { home, cwd, env };
}

async function settle(
  terminal: Terminal,
  {
    before,
    limitMs,
    isReady = () => true,
    signal,
  }: {
    before?: string;
    limitMs: number;
    isReady?: () => boolean;
    signal: AbortSignal | undefined;
  },
): Promise<Settled> {
  const start = Date.now();
  let changedAt = start;
  let screen: string | undefined;
  let wasReady = false;
  for (;;) {
    const ready = isReady();
    const pane = await terminal.read();
    signal?.throwIfAborted();
    const now = Date.now();
    if (pane.screen !== screen || ready !== wasReady) {
      screen = pane.screen;
      wasReady = ready;
      changedAt = now;
    }
    const isQuiet =
      now - changedAt >= (pane.screen === before ? UNCHANGED_MS : QUIET_MS);
    if (pane.ended || (ready && isQuiet) || now - start >= limitMs) {
      return { pane, isSettled: pane.ended !== undefined || isQuiet };
    }
    await sleep(POLL_MS);
  }
}

function linesOf(file: string): Array<string> {
  return existsSync(file)
    ? readFileSync(file, 'utf8').split('\n').filter(Boolean)
    : [];
}
