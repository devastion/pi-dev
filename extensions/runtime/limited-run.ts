import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Type } from 'typebox';
import type { Static } from 'typebox';
import { Value } from 'typebox/value';
import { PACKAGE_ROOT } from '../package-root.ts';
import { ChildGroup } from './child-group.ts';
import type { GroupEnd } from './child-group.ts';
import { onProcessExit } from './child-processes.ts';
import {
  REQUEST_LIMIT_VARIABLE,
  REQUEST_REFUSED,
  REQUEST_SENT,
} from './request-limit.ts';
import type { PiLauncher } from './running-pi.ts';

const REQUEST_LIMIT = join(
  PACKAGE_ROOT,
  'extensions',
  'runtime',
  'request-limit.ts',
);
const GRACE_MS = 3000;
const DIAGNOSTIC_CHARACTERS = 20_000;

const NO_RETRIES = {
  retry: { enabled: false, provider: { maxRetries: 0 } },
  compaction: { enabled: false },
};

const ResponseEnd = Type.Object({
  type: Type.Literal('message_end'),
  message: Type.Object({
    role: Type.Literal('assistant'),
    stopReason: Type.String(),
    errorMessage: Type.Optional(Type.String()),
    content: Type.Array(
      Type.Object({
        type: Type.String(),
        text: Type.Optional(Type.String()),
        name: Type.Optional(Type.String()),
        arguments: Type.Optional(Type.Unknown()),
      }),
    ),
    usage: Type.Object({
      totalTokens: Type.Number(),
      cost: Type.Object({ total: Type.Number() }),
    }),
  }),
});
export type PiResponse = Static<typeof ResponseEnd>['message'];

export interface RunFolder {
  root: string;
  work: string;
  remove: () => void;
}

export interface LimitedRun {
  args: Array<string>;
  prompt: string;
  model: string;
  maxRequests: number;
  timeoutMs: number;
  signal?: AbortSignal | undefined;
}

export type RunEnd = 'finished' | 'limit' | 'timeout' | 'aborted';

export interface RunResult {
  end: RunEnd;
  requests: number;
  responses: Array<PiResponse>;
  diagnostics: string;
}

export function createRunFolder(): RunFolder {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pi-dev-run-')));
  const deleteRoot = (): void => {
    rmSync(root, { recursive: true, force: true });
  };
  const forget = onProcessExit(deleteRoot);
  const work = join(root, 'work');
  mkdirSync(join(work, '.pi'), { recursive: true });
  writeFileSync(join(work, '.pi', 'settings.json'), JSON.stringify(NO_RETRIES));
  return {
    root,
    work,
    remove: () => {
      forget();
      deleteRoot();
    },
  };
}

const ENDS = {
  exited: 'finished',
  failed: 'finished',
  stopped: 'limit',
  timeout: 'timeout',
  aborted: 'aborted',
} as const satisfies Record<GroupEnd['kind'], RunEnd>;

export async function runLimitedPi(
  { work }: RunFolder,
  launcher: PiLauncher,
  { args, prompt, model, maxRequests, timeoutMs, signal }: LimitedRun,
): Promise<RunResult> {
  const responses: Array<PiResponse> = [];
  let requests = 0;
  let diagnostics = '';
  if (signal?.aborted) {
    return { end: 'aborted', requests, responses, diagnostics };
  }
  const pi = new ChildGroup(
    launcher,
    [
      '--mode',
      'json',
      '--no-session',
      '--no-extensions',
      '--no-skills',
      '--no-prompt-templates',
      '--no-themes',
      '--approve',
      '-e',
      REQUEST_LIMIT,
      ...args,
      '--model',
      model,
    ],
    {
      cwd: work,
      env: {
        ...process.env,
        [REQUEST_LIMIT_VARIABLE]: String(maxRequests),
      },
      limitMs: timeoutMs,
      graceMs: GRACE_MS,
      signal,
    },
  );
  pi.onLine('stdout', (line) => {
    const response = parseResponse(line);
    if (response) {
      responses.push(response);
    }
  });
  pi.onLine('stderr', (line) => {
    if (line === REQUEST_SENT) {
      requests += 1;
    } else if (line === REQUEST_REFUSED) {
      pi.stop();
    } else if (line && diagnostics.length < DIAGNOSTIC_CHARACTERS) {
      diagnostics += `${line}\n`;
    }
  });
  pi.closeInput(prompt);

  const end = await pi.ended;
  if (end.kind === 'failed') {
    diagnostics += end.message;
  }
  return { end: ENDS[end.kind], requests, responses, diagnostics };
}

function parseResponse(line: string): PiResponse | undefined {
  try {
    const event: unknown = JSON.parse(line);
    return Value.Check(ResponseEnd, event) ? event.message : undefined;
  } catch {
    return undefined;
  }
}
