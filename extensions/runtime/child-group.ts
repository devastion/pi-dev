import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { endOnProcessExit, signalProcess } from './child-processes.ts';
import type { PiLauncher } from './running-pi.ts';

const GRACE_MS = 1000;
const LEFTOVER_MS = 500;

type StopReason = 'timeout' | 'aborted' | 'stopped';

export type GroupEnd =
  | { kind: 'exited'; code: number | null; leftProcess: boolean }
  | { kind: 'failed'; message: string }
  | { kind: StopReason };

export interface GroupOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  limitMs: number;
  graceMs?: number;
  signal?: AbortSignal | undefined;
}

export class ChildGroup {
  readonly ended: Promise<GroupEnd>;
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #graceMs: number;
  readonly #release: () => void;
  readonly #settle: (end: GroupEnd) => void;
  #stopReason: StopReason | undefined;
  #graceTimer: NodeJS.Timeout | undefined;
  #hasEnded = false;

  constructor(
    { command, args: launcherArgs }: PiLauncher,
    args: Array<string>,
    { cwd, env, limitMs, graceMs = GRACE_MS, signal }: GroupOptions,
  ) {
    const child = spawn(command, [...launcherArgs, ...args], {
      cwd,
      env,
      detached: true,
    });
    this.#child = child;
    this.#graceMs = graceMs;
    const { promise, resolve } = Promise.withResolvers<GroupEnd>();
    this.ended = promise;
    this.#settle = resolve;

    const abort = (): void => {
      this.#stop('aborted');
    };
    const limit = setTimeout(() => {
      this.#stop('timeout');
    }, limitMs);
    const forget = endOnProcessExit(child.pid);
    this.#release = () => {
      clearTimeout(limit);
      clearTimeout(this.#graceTimer);
      signal?.removeEventListener('abort', abort);
      forget();
    };

    child.stdin.on('error', () => {});
    child.stdout.resume();
    child.stderr.resume();
    child.on('error', ({ message }) => {
      this.#end({ kind: 'failed', message });
    });
    child.on('close', (code) => {
      this.#end({ kind: 'exited', code, leftProcess: false });
    });
    child.on('exit', (code) => {
      clearTimeout(limit);
      setTimeout(() => {
        this.#end({ kind: 'exited', code, leftProcess: true });
      }, LEFTOVER_MS).unref();
    });
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) {
      abort();
    }
  }

  send(record: object): void {
    this.#child.stdin.write(`${JSON.stringify(record)}\n`);
  }

  closeInput(text = ''): void {
    this.#child.stdin.end(text);
  }

  onText(stream: 'stdout' | 'stderr', receive: (text: string) => void): void {
    this.#child[stream].setEncoding('utf8').on('data', receive);
  }

  onLine(stream: 'stdout' | 'stderr', receive: (line: string) => void): void {
    let rest = '';
    this.onText(stream, (text) => {
      const lines = (rest + text).split('\n');
      rest = lines.pop() ?? '';
      lines.forEach(receive);
    });
    this.#child[stream].on('end', () => {
      if (rest !== '') {
        receive(rest);
      }
    });
  }

  stop(): void {
    this.#stop('stopped');
  }

  #stop(reason: StopReason): void {
    if (this.#hasEnded || this.#stopReason) {
      return;
    }
    this.#stopReason = reason;
    if (this.#graceMs === 0) {
      this.#end({ kind: reason });
      return;
    }
    signalProcess(this.#child.pid, 'SIGTERM', 'process');
    this.#graceTimer = setTimeout(() => {
      this.#end({ kind: reason });
    }, this.#graceMs);
  }

  #end(end: GroupEnd): void {
    if (this.#hasEnded) {
      return;
    }
    this.#hasEnded = true;
    this.#release();
    signalProcess(this.#child.pid, 'SIGKILL', 'group');
    this.#child.stdout.destroy();
    this.#child.stderr.destroy();
    this.#settle(this.#stopReason ? { kind: this.#stopReason } : end);
  }
}
