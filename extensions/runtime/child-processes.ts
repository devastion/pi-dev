const EXIT_GRACE_MS = 1500;
const POLL_MS = 25;
const cleanups = new Set<() => void>();

const runCleanups = (): void => {
  for (const cleanup of [...cleanups].reverse()) {
    cleanup();
  }
};

export function onProcessExit(cleanup: () => void): () => void {
  if (cleanups.size === 0) {
    process.on('exit', runCleanups);
  }
  cleanups.add(cleanup);
  return () => {
    cleanups.delete(cleanup);
    if (cleanups.size === 0) {
      process.removeListener('exit', runCleanups);
    }
  };
}

export function signalProcess(
  pid: number | undefined,
  name: 'SIGTERM' | 'SIGKILL',
  target: 'process' | 'group',
): void {
  if (pid === undefined) {
    return;
  }
  try {
    process.kill(target === 'group' ? -pid : pid, name);
  } catch {
    return;
  }
}

export const endOnProcessExit = (pid: number | undefined): (() => void) =>
  onProcessExit(() => {
    endProcess(pid);
  });

export function endProcess(
  pid: number | undefined,
  graceMs = EXIT_GRACE_MS,
): void {
  signalProcess(pid, 'SIGTERM', 'process');
  const until = Date.now() + graceMs;
  while (isRunning(pid) && Date.now() < until) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, POLL_MS);
  }
  signalProcess(pid, 'SIGKILL', 'group');
}

function isRunning(pid: number | undefined): boolean {
  try {
    return pid !== undefined && process.kill(pid, 0);
  } catch {
    return false;
  }
}

const EXIT_CODES = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 } as const;
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
let interruptible = 0;

export function exitOnSignals(): void {
  for (const name of SIGNALS) {
    process.on(name, () => {
      if (interruptible === 0) {
        process.exit(EXIT_CODES[name]);
      }
    });
  }
}

export async function untilInterrupted<Result>(
  run: (signal: AbortSignal) => Promise<Result>,
): Promise<Result> {
  const controller = new AbortController();
  let isWaiting = true;
  const stopWaiting = (): void => {
    interruptible -= isWaiting ? 1 : 0;
    isWaiting = false;
  };
  const interrupt = (): void => {
    stopWaiting();
    controller.abort(new Error('Stopped by you.'));
  };
  interruptible += 1;
  for (const name of SIGNALS) {
    process.once(name, interrupt);
  }
  try {
    return await run(controller.signal);
  } finally {
    stopWaiting();
    for (const name of SIGNALS) {
      process.removeListener(name, interrupt);
    }
  }
}
