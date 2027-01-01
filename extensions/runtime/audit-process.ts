import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Type } from 'typebox';
import type { Static } from 'typebox';
import { Value } from 'typebox/value';
import { AUDIT_FROM_VARIABLE } from '../audit.ts';
import { clean } from '../audit/text.ts';
import { UsageError } from '../commands.ts';
import type { CommandResult } from '../commands.ts';
import { error } from '../findings.ts';
import { PACKAGE_ROOT } from '../package-root.ts';
import { readIfReadable } from '../pi-files.ts';
import {
  AUDIT_COMMAND,
  AUDIT_REPORT,
  AUDIT_REQUEST_VARIABLE,
} from './audit-request.ts';
import type { AuditRequest } from './audit-request.ts';
import { ChildGroup } from './child-group.ts';
import type { GroupEnd } from './child-group.ts';
import type { PiLauncher } from './running-pi.ts';

const AUDIT_EXTENSION = join(
  PACKAGE_ROOT,
  'extensions',
  'runtime',
  'audit-in-pi.ts',
);

const LIMIT_MS = 180_000;
const MEMORY_MB = 2048;
const OUTPUT_BYTES = 20 * 1024 * 1024;

const Answer = Type.Object({
  findings: Type.Optional(
    Type.Array(
      Type.Object({
        severity: Type.Union([Type.Literal('error'), Type.Literal('warning')]),
        code: Type.String(),
        file: Type.String(),
        line: Type.Optional(Type.Number()),
        message: Type.String(),
      }),
    ),
  ),
  heading: Type.Optional(Type.String()),
  text: Type.Optional(Type.String()),
  error: Type.Optional(Type.String()),
});

export interface AuditOptions {
  launcher?: PiLauncher | undefined;
  signal?: AbortSignal | undefined;
  limitMs?: number;
}

interface AuditChild {
  group: ChildGroup;
  answer: (output: string) => string | undefined;
}

interface ChildEnd {
  output: string;
  why?: string;
}

interface Limits {
  limitMs: number;
  graceMs: number;
  signal: AbortSignal | undefined;
}

export async function audit(
  cwd: string,
  args: Array<string>,
  { launcher, signal, limitMs = LIMIT_MS }: AuditOptions = {},
): Promise<CommandResult> {
  const [given, ...rest] = args;
  if (!given || rest.length > 0) {
    throw new UsageError(
      'audit takes one package: npm:<name>[@version], a git URL, a folder or a .tgz',
    );
  }
  const temporary = realpathSync(mkdtempSync(join(tmpdir(), 'pi-dev-audit-')));
  try {
    const request = { cwd, source: given };
    const limits = { limitMs, graceMs: 0, signal };
    const { output, why } = await runChild(
      launcher
        ? startInPi(launcher, request, temporary, limits)
        : startCli(request, temporary, limits),
      limitMs,
    );
    signal?.throwIfAborted();
    const answer = why === undefined ? parseAnswer(output) : undefined;
    if (answer?.error !== undefined) {
      throw new Error(answer.error);
    }
    return answer ?? unfinished(given, why ?? 'ended without a report');
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

function startInPi(
  launcher: PiLauncher,
  request: AuditRequest,
  temporary: string,
  limits: Limits,
): AuditChild {
  const group = new ChildGroup(
    launcher,
    ['--mode', 'rpc', '--no-session', '-ne', '-e', AUDIT_EXTENSION],
    {
      ...limits,
      cwd: temporary,
      env: {
        ...childEnvironment(temporary),
        PI_CODING_AGENT_DIR: join(temporary, 'agent'),
        PI_OFFLINE: '1',
        [AUDIT_REQUEST_VARIABLE]: JSON.stringify(request),
      },
    },
  );
  group.send({ type: 'prompt', message: `/${AUDIT_COMMAND}` });
  return {
    group,
    answer: () => readIfReadable(join(temporary, AUDIT_REPORT))?.toString(),
  };
}

function startCli(
  { cwd, source }: AuditRequest,
  temporary: string,
  limits: Limits,
): AuditChild {
  const group = new ChildGroup(
    { command: process.execPath, args: [cliEntry()] },
    ['audit', '--json', '--', source],
    {
      ...limits,
      cwd: temporary,
      env: { ...childEnvironment(temporary), [AUDIT_FROM_VARIABLE]: cwd },
    },
  );
  group.closeInput();
  return { group, answer: (output) => output };
}

const childEnvironment = (temporary: string): NodeJS.ProcessEnv => ({
  ...process.env,
  NODE_OPTIONS: `--max-old-space-size=${String(MEMORY_MB)}`,
  TMPDIR: temporary,
  TMP: temporary,
  TEMP: temporary,
});

async function runChild(
  { group, answer }: AuditChild,
  limitMs: number,
): Promise<ChildEnd> {
  let output = '';
  group.onText('stdout', (text) => {
    output += text;
    if (output.length > OUTPUT_BYTES) {
      group.stop();
    }
  });
  const end = await group.ended;
  const why = whyUnfinished(end, limitMs);
  return {
    output: answer(output) ?? '',
    ...(why === undefined ? null : { why }),
  };
}

function whyUnfinished(end: GroupEnd, limitMs: number): string | undefined {
  switch (end.kind) {
    case 'exited':
      return undefined;
    case 'failed':
      return `could not start: ${end.message}`;
    case 'timeout':
      return `took more than ${String(limitMs / 1000)} seconds`;
    case 'aborted':
      return 'was stopped';
    case 'stopped':
      return 'wrote a report that is too long';
  }
}

function parseAnswer(output: string): Static<typeof Answer> | undefined {
  try {
    const answer: unknown = JSON.parse(output);
    return Value.Check(Answer, answer) ? answer : undefined;
  } catch {
    return undefined;
  }
}

const unfinished = (given: string, why: string): CommandResult => ({
  heading: `Audit of ${clean(given, 300)}. Nothing from the package was installed or run.`,
  findings: [
    error(
      'audit-unfinished',
      clean(given, 300),
      `the audit ${why}, so nothing is known about this package. Ordinary packages do not cause that: do not install it before you know why`,
    ),
  ],
  text: 'The package was not analyzed.',
});

function cliEntry(): string {
  if (import.meta.filename.endsWith('.mjs')) {
    return import.meta.filename;
  }
  return join(PACKAGE_ROOT, 'extensions', 'cli.ts');
}
