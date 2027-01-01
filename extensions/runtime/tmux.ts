import { execFile, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { UsageError } from '../commands.ts';
import { endProcess, onProcessExit } from './child-processes.ts';

const LIMIT_MS = 10_000;
const EXIT_GRACE_MS = 4000;
const SESSION = 'ui';
const BUFFER = 'pi-dev';

export interface PaneEnd {
  status: number | undefined;
}

export interface Pane {
  screen: string;
  ended?: PaneEnd;
}

export interface TerminalOptions {
  folder: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  argv: Array<string>;
  columns: number;
  rows: number;
}

export interface Terminal {
  read: () => Promise<Pane>;
  history: () => Promise<string>;
  paste: (text: string) => Promise<void>;
  press: (key: string) => Promise<void>;
  close: () => void;
}

export function requireTmux(): void {
  if (spawnSync('tmux', ['-V'], { timeout: LIMIT_MS }).error) {
    throw new UsageError(
      'tui needs tmux on PATH, and it could not be started. Install tmux, then run it again.',
    );
  }
}

const literal = (argument: string): string =>
  argument.endsWith(';') ? `${argument.slice(0, -1)}\\;` : argument;

export async function startTerminal({
  folder,
  cwd,
  env,
  argv,
  columns,
  rows,
}: TerminalOptions): Promise<Terminal> {
  const server = ['-u', '-S', join(folder, 's'), '-f', '/dev/null'];
  const options = { cwd, env, timeout: LIMIT_MS };
  const tmux = (...args: Array<string>): Promise<string> =>
    new Promise((done, fail) => {
      execFile(
        'tmux',
        [...server, ...args],
        options,
        (error, stdout, stderr) => {
          if (error) {
            fail(new Error(`tmux failed: ${stderr.trim() || error.message}`));
          } else {
            done(stdout);
          }
        },
      );
    });
  const close = (): void => {
    forget();
    const { stdout } = spawnSync(
      'tmux',
      [...server, 'display-message', '-p', '-t', SESSION, '#{pane_pid}'],
      { ...options, encoding: 'utf8' },
    );
    endProcess(Number(stdout) || undefined, EXIT_GRACE_MS);
    spawnSync('tmux', [...server, 'kill-server'], options);
  };

  const forget = onProcessExit(close);
  try {
    await tmux(
      'new-session',
      '-d',
      '-s',
      SESSION,
      '-x',
      String(columns),
      '-y',
      String(rows),
      '--',
      ...argv.map(literal),
      ';',
      'set-option',
      '-wg',
      'remain-on-exit',
      'on',
      ';',
      'set-option',
      '-s',
      'extended-keys',
      'on',
      ';',
      'set-option',
      '-wg',
      'remain-on-exit-format',
      '',
      ';',
      'set-option',
      '-s',
      'extended-keys-format',
      'csi-u',
    ).catch(async (error: unknown) => {
      await tmux('has-session', '-t', SESSION).catch(() => {
        throw error;
      });
    });
  } catch (error) {
    close();
    throw error;
  }

  return {
    read: async () => {
      const output = await tmux(
        'display-message',
        '-p',
        '-t',
        SESSION,
        '#{pane_dead} #{pane_dead_status}',
        ';',
        'capture-pane',
        '-p',
        '-t',
        SESSION,
      );
      const [state = '', ...lines] = output.split('\n');
      const [dead, status] = state.split(' ');
      const screen = lines.join('\n').trimEnd();
      return dead === '1'
        ? { screen, ended: { status: status ? Number(status) : undefined } }
        : { screen };
    },
    history: () => tmux('capture-pane', '-p', '-J', '-S', '-', '-t', SESSION),
    paste: async (text) => {
      await tmux(
        'set-buffer',
        '-b',
        BUFFER,
        '--',
        literal(text),
        ';',
        'paste-buffer',
        '-p',
        '-d',
        '-b',
        BUFFER,
        '-t',
        SESSION,
      );
    },
    press: async (key) => {
      await tmux('send-keys', '-t', SESSION, '--', literal(key));
    },
    close,
  };
}
