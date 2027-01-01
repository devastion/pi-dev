import { spawn } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { Type } from 'typebox';
import { Value } from 'typebox/value';
import type { EvalCheck, EvalTask } from '../eval-tasks.ts';
import { isWithin, resolveUserPath } from '../paths.ts';
import { onProcessExit, signalProcess } from './child-processes.ts';
import { createRunFolder, runLimitedPi } from './limited-run.ts';
import type { PiResponse, RunResult } from './limited-run.ts';
import type { PiLauncher } from './running-pi.ts';

const ReadArguments = Type.Object({ path: Type.String() });
const BashArguments = Type.Object({ command: Type.String() });

export interface EvalRunOptions {
  model: string;
  timeoutMs?: number;
  commandTimeoutMs?: number;
  signal?: AbortSignal;
}

export interface EvalRun {
  end: 'finished' | 'limit' | 'timeout' | 'failed' | 'stopped';
  requests: number;
  tokens: number;
  cost: number;
  opened: boolean;
  failures: Array<string>;
}

export async function evalRun(
  task: EvalTask,
  withSkill: boolean,
  launcher: PiLauncher,
  {
    model,
    timeoutMs = 600_000,
    commandTimeoutMs = 120_000,
    signal,
  }: EvalRunOptions,
): Promise<EvalRun> {
  const folder = createRunFolder();
  try {
    if (task.files !== undefined) {
      cpSync(task.files, folder.work, { recursive: true });
    }
    const skillCopy = withSkill
      ? join(folder.root, 'skill', basename(dirname(task.skill)))
      : undefined;
    if (skillCopy !== undefined) {
      copySkill(dirname(task.skill), skillCopy);
    }
    const result = await runLimitedPi(folder, launcher, {
      args: [
        '--no-context-files',
        '--system-prompt',
        '',
        '--append-system-prompt',
        '',
        '--tools',
        task.bash ? 'read,write,edit,bash' : 'read,write,edit',
        ...(skillCopy === undefined ? [] : ['--skill', skillCopy]),
      ],
      prompt: task.prompt,
      model,
      maxRequests: task.maxRequests,
      timeoutMs,
      signal,
    });
    const run: EvalRun = {
      ...endOf(result, task, timeoutMs),
      requests: result.requests,
      tokens: sum(result.responses.map(({ usage }) => usage.totalTokens)),
      cost: sum(result.responses.map(({ usage }) => usage.cost.total)),
      opened:
        skillCopy !== undefined &&
        opensSkill(result.responses, skillCopy, folder.work),
    };
    if (run.end !== 'finished') {
      return run;
    }
    const answer = textOf(result.responses.at(-1));
    for (const check of task.checks) {
      const failure = await failureOf(check, folder.work, answer, {
        limitMs: commandTimeoutMs,
        signal,
      });
      if (failure !== undefined) {
        run.failures.push(failure);
      }
    }
    return signal?.aborted ? { ...run, end: 'stopped' } : run;
  } finally {
    folder.remove();
  }
}

function endOf(
  { end, responses, diagnostics }: RunResult,
  { maxRequests }: EvalTask,
  timeoutMs: number,
): Pick<EvalRun, 'end' | 'failures'> {
  if (end === 'aborted') {
    return { end: 'stopped', failures: [] };
  }
  if (end === 'limit') {
    return {
      end,
      failures: [`limit of ${String(maxRequests)} requests reached`],
    };
  }
  if (end === 'timeout') {
    return {
      end,
      failures: [`not finished after ${String(timeoutMs / 1000)}s`],
    };
  }
  const last = responses.at(-1);
  if (!last) {
    return {
      end: 'failed',
      failures: [diagnostics.trim() || 'pi ended without a response'],
    };
  }
  if (last.stopReason === 'error' || last.stopReason === 'aborted') {
    return { end: 'failed', failures: [last.errorMessage ?? last.stopReason] };
  }
  return last.stopReason === 'toolUse'
    ? { end: 'failed', failures: ['pi ended before the model was done'] }
    : { end: 'finished', failures: [] };
}

function opensSkill(
  responses: Array<PiResponse>,
  skillCopy: string,
  cwd: string,
): boolean {
  const skillFile = join(skillCopy, 'SKILL.md');
  return responses
    .flatMap(({ content }) => content)
    .some(({ name, arguments: given }) => {
      if (name === 'read' && Value.Check(ReadArguments, given)) {
        return resolveUserPath(cwd, given.path) === skillFile;
      }
      return (
        name === 'bash' &&
        Value.Check(BashArguments, given) &&
        given.command.includes(skillCopy) &&
        /SKILL\.md|\*/.test(given.command)
      );
    });
}

function copySkill(source: string, target: string): void {
  const evals = join(source, 'evals');
  const hidden = existsSync(evals) ? realpathSync(evals) : undefined;
  const copy = (from: string, to: string, above: Set<string>): void => {
    if (!existsSync(from)) {
      return;
    }
    const real = realpathSync(from);
    if (hidden !== undefined && isWithin(hidden, real)) {
      return;
    }
    const stats = statSync(real);
    if (stats.isDirectory() && !above.has(real)) {
      mkdirSync(to, { recursive: true });
      for (const name of readdirSync(real)) {
        copy(join(from, name), join(to, name), new Set([...above, real]));
      }
    } else if (stats.isFile()) {
      copyFileSync(real, to);
    }
  };
  copy(source, target, new Set());
}

const textOf = (response: PiResponse | undefined): string =>
  response?.content
    .flatMap(({ type, text }) => (type === 'text' ? [text ?? ''] : []))
    .join('') ?? '';

async function failureOf(
  check: EvalCheck,
  work: string,
  answer: string,
  limits: { limitMs: number; signal: AbortSignal | undefined },
): Promise<string | undefined> {
  if (check.kind === 'answer') {
    return answer.includes(check.answer)
      ? undefined
      : `the answer does not contain ${JSON.stringify(check.answer)}`;
  }
  if (check.kind === 'command') {
    const why = await runCommand(check.command, work, limits);
    return why === undefined
      ? undefined
      : `command ${JSON.stringify(check.command)} ${why}`;
  }
  return fileFailure(check, work);
}

function fileFailure(
  { file, contains }: Extract<EvalCheck, { kind: 'file' }>,
  work: string,
): string | undefined {
  const path = join(work, file);
  if (!existsSync(path)) {
    return `${file} does not exist`;
  }
  const real = realpathSync(path);
  if (!isWithin(work, real)) {
    return `${file} leaves the working folder through a link`;
  }
  if (!statSync(real).isFile()) {
    return `${file} is not a file`;
  }
  return contains === undefined || readFileSync(real, 'utf8').includes(contains)
    ? undefined
    : `${file} does not contain ${JSON.stringify(contains)}`;
}

function runCommand(
  [program, ...args]: [string, ...Array<string>],
  cwd: string,
  { limitMs, signal }: { limitMs: number; signal: AbortSignal | undefined },
): Promise<string | undefined> {
  if (signal?.aborted) {
    return Promise.resolve('was stopped');
  }
  const child = spawn(program, args, { cwd, detached: true, stdio: 'ignore' });
  return new Promise((done) => {
    const kill = (): void => {
      signalProcess(child.pid, 'SIGKILL', 'group');
    };
    const finish = (why?: string): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      forget();
      kill();
      done(why);
    };
    const abort = (): void => {
      finish('was stopped');
    };
    const timer = setTimeout(() => {
      finish(`took more than ${String(limitMs / 1000)}s`);
    }, limitMs);
    const forget = onProcessExit(kill);
    signal?.addEventListener('abort', abort, { once: true });
    child.on('error', ({ message }) => {
      finish(`could not start: ${message}`);
    });
    child.on('exit', (code, killedBy) => {
      finish(
        code === 0 ? undefined : `exited with ${String(code ?? killedBy)}`,
      );
    });
  });
}

const sum = (values: Array<number>): number =>
  values.reduce((total, value) => total + value, 0);
