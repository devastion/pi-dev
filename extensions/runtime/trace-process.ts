import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { Type } from 'typebox';
import type { Static } from 'typebox';
import { Value } from 'typebox/value';
import type { CommandResult } from '../commands.ts';
import { error, warning } from '../findings.ts';
import { PACKAGE_ROOT } from '../package-root.ts';
import { parseTraceRecords, traceReport } from '../trace.ts';
import type { TraceRun, TraceScript } from '../trace.ts';
import { ChildGroup } from './child-group.ts';
import type { GroupEnd } from './child-group.ts';
import { onProcessExit } from './child-processes.ts';
import { withGivenNames } from './given-variables.ts';
import type { PiLauncher } from './running-pi.ts';
import { redact, TRACE_VARIABLE } from './trace-protocol.ts';
import type { TraceSetup } from './trace-protocol.ts';

const LIMIT_MS = 60_000;
const IDLE_MS = 200;
const STDERR_LINES = 8;
const ERROR_CHARACTERS = 1500;
const MODEL = join(PACKAGE_ROOT, 'extensions', 'runtime', 'trace-model.ts');
const TRACER = join(PACKAGE_ROOT, 'extensions', 'runtime', 'tracer.ts');
const PASSED_VARIABLES = ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'TZ'];

export interface TraceRequest {
  cwd: string;
  entries: Array<string>;
  launcher: PiLauncher;
  script: TraceScript;
  limitMs?: number;
  signal?: AbortSignal | undefined;
}

const RpcRecord = Type.Union([
  Type.Object({
    type: Type.Literal('response'),
    command: Type.Literal('prompt'),
    success: Type.Boolean(),
    error: Type.Optional(Type.String()),
    data: Type.Optional(Type.Object({ disposition: Type.String() })),
  }),
  Type.Object({
    type: Type.Literal('response'),
    command: Type.Literal('get_state'),
    data: Type.Object({
      isStreaming: Type.Boolean(),
      isCompacting: Type.Boolean(),
    }),
  }),
  Type.Object({ type: Type.Literal('agent_settled') }),
  Type.Object({
    type: Type.Literal('tool_execution_end'),
    toolName: Type.String(),
    isError: Type.Boolean(),
    result: Type.Object({
      content: Type.Array(
        Type.Object({
          type: Type.String(),
          text: Type.Optional(Type.String()),
        }),
      ),
    }),
  }),
  Type.Object({
    type: Type.Literal('extension_error'),
    extensionPath: Type.String(),
    event: Type.String(),
    error: Type.String(),
  }),
  Type.Object({
    type: Type.Literal('extension_ui_request'),
    id: Type.String(),
    method: Type.String(),
    title: Type.Optional(Type.String()),
  }),
]);
type RpcRecord = Static<typeof RpcRecord>;

interface Conversation {
  tools: TraceRun['tools'];
  dialogs: Array<string>;
  errors: TraceRun['errors'];
  answered: boolean;
  finished: boolean;
  rejected?: string;
  stderr: string;
  end: GroupEnd;
}

export async function trace(request: TraceRequest): Promise<CommandResult> {
  const { cwd, entries, launcher, script, signal } = request;
  const limitMs = request.limitMs ?? LIMIT_MS;
  const sandbox = realpathSync(mkdtempSync(join(tmpdir(), 'pi-dev-trace-')));
  const remove = (): void => {
    rmSync(sandbox, { recursive: true, force: true });
  };
  const forget = onProcessExit(remove);
  try {
    const log = join(sandbox, 'trace.jsonl');
    const shims = writeShims(sandbox, entries, log);
    const conversation = await converse(
      startPi(
        sandbox,
        launcher,
        shims,
        { log, calls: script.calls },
        { limitMs, signal },
      ),
      script.prompt,
    );
    signal?.throwIfAborted();
    const records = existsSync(log)
      ? parseTraceRecords(readFileSync(log, 'utf8'))
      : [];
    const entryOf = (text: string): string =>
      shims.reduce(
        (result, shim, index) =>
          result.replaceAll(shim, entries[index] ?? shim),
        text,
      );
    const { tools, dialogs, errors } = conversation;
    return traceReport({
      cwd,
      entries,
      script,
      records,
      tools,
      dialogs,
      errors: errors.map(({ file, event, message }) => ({
        file: entryOf(file),
        event,
        message: entryOf(message),
      })),
      findings: records.some(({ type }) => type === 'stopped')
        ? []
        : endFindings(entries, conversation, limitMs, entryOf),
    });
  } finally {
    forget();
    remove();
  }
}

function writeShims(
  sandbox: string,
  entries: Array<string>,
  log: string,
): Array<string> {
  const folder = join(sandbox, 'shims');
  mkdirSync(folder);
  return entries.map((entry, index) => {
    const shim = join(folder, `${String(index)}-${basename(entry)}.ts`);
    writeFileSync(
      shim,
      [
        `import factory from ${JSON.stringify(realpathSync(entry))};`,
        `import { traced } from ${JSON.stringify(TRACER)};`,
        `export default traced(factory, ${JSON.stringify({ extension: entry, log, index })});`,
        '',
      ].join('\n'),
    );
    return shim;
  });
}

function startPi(
  sandbox: string,
  launcher: PiLauncher,
  shims: Array<string>,
  setup: TraceSetup,
  limits: { limitMs: number; signal: AbortSignal | undefined },
): ChildGroup {
  const folder = (name: string): string => {
    const dir = join(sandbox, name);
    mkdirSync(dir);
    return dir;
  };
  return new ChildGroup(
    launcher,
    [
      '--mode',
      'rpc',
      '--no-session',
      '-ne',
      ...[MODEL, ...shims].flatMap((entry) => ['-e', entry]),
      '--model',
      'faux/faux-1',
    ],
    {
      ...limits,
      cwd: folder('project'),
      env: withGivenNames({
        ...Object.fromEntries(
          PASSED_VARIABLES.map((name) => [name, process.env[name]]),
        ),
        HOME: folder('home'),
        TMPDIR: folder('tmp'),
        PI_CODING_AGENT_DIR: join(sandbox, 'agent'),
        PI_OFFLINE: '1',
        [TRACE_VARIABLE]: JSON.stringify(setup),
      }),
    },
  );
}

async function converse(pi: ChildGroup, prompt: string): Promise<Conversation> {
  const conversation: Omit<Conversation, 'end'> = {
    tools: [],
    dialogs: [],
    errors: [],
    answered: false,
    finished: false,
    stderr: '',
  };
  let idle: NodeJS.Timeout | undefined;
  const checkIdle = () => {
    clearTimeout(idle);
    idle = setTimeout(() => {
      pi.send({ type: 'get_state' });
    }, IDLE_MS);
  };
  const finish = () => {
    conversation.finished = true;
    pi.closeInput();
  };

  const receive = (record: RpcRecord) => {
    if (record.type === 'response' && record.command === 'prompt') {
      conversation.answered = true;
      if (!record.success) {
        conversation.rejected = record.error ?? 'unknown error';
        finish();
      } else if (record.data?.disposition !== 'started') {
        checkIdle();
      }
    } else if (record.type === 'response') {
      if (!record.data.isStreaming && !record.data.isCompacting) {
        finish();
      }
    } else if (record.type === 'agent_settled') {
      checkIdle();
    } else if (record.type === 'tool_execution_end') {
      const text = record.result.content
        .map(({ text: part }) => part ?? '')
        .join(' ');
      conversation.tools.push({
        tool: record.toolName,
        ...(record.isError ? { failure: redact(text.trim(), 120) } : null),
      });
    } else if (record.type === 'extension_error') {
      conversation.errors.push({
        file: record.extensionPath,
        event: record.event,
        message: redact(record.error, 300),
      });
    } else if (
      ['select', 'confirm', 'input', 'editor'].includes(record.method)
    ) {
      conversation.dialogs.push(redact(record.title ?? record.method));
      pi.send({
        type: 'extension_ui_response',
        id: record.id,
        cancelled: true,
      });
    }
  };

  pi.onText('stderr', (text) => {
    conversation.stderr += text;
  });
  pi.onLine('stdout', (line) => {
    parseRpcRecord(line).forEach(receive);
  });
  pi.send({ type: 'prompt', message: prompt });

  const end = await pi.ended;
  clearTimeout(idle);
  return { ...conversation, end };
}

function endFindings(
  entries: Array<string>,
  { answered, dialogs, finished, rejected, stderr, end }: Conversation,
  limitMs: number,
  entryOf: (text: string) => string,
): TraceRun['findings'] {
  const subject =
    entries.length === 1 ? (entries[0] ?? '') : entries.join(', ');
  const seconds = String(limitMs / 1000);
  const output = redact(
    entryOf(stderr.trim().split('\n').slice(0, STDERR_LINES).join(' ')),
    ERROR_CHARACTERS,
  );
  const unfinished = (why: string) => [
    error('trace-unfinished', subject, `${why}, so the trace is not complete`),
  ];
  if (rejected !== undefined) {
    return unfinished(`pi refused the prompt: ${redact(rejected, 300)}`);
  }
  if (end.kind === 'timeout') {
    return unfinished(
      finished
        ? `pi did not exit within ${seconds}s; close timers, watchers and servers in session_shutdown`
        : `the run did not end within ${seconds}s`,
    );
  }
  if (finished) {
    return [];
  }
  const [dialog] = dialogs;
  if (!answered && dialog !== undefined) {
    return [
      warning(
        'load-dialog',
        subject,
        `waits for the dialog "${dialog}" in session_start, which ends pi in RPC mode; guard it with ctx.mode === "tui". Nothing after it was traced`,
      ),
    ];
  }
  const ended =
    output ||
    (end.kind === 'failed'
      ? end.message
      : `pi exited with code ${String(end.kind === 'exited' ? end.code : null)}`);
  return answered
    ? unfinished(`pi ended in the middle of the run: ${ended}`)
    : [
        error(
          'load-failed',
          subject,
          `pi did not get as far as the prompt: ${ended}`,
        ),
      ];
}

function parseRpcRecord(line: string): Array<RpcRecord> {
  try {
    const record: unknown = JSON.parse(line);
    return Value.Check(RpcRecord, record) ? [record] : [];
  } catch {
    return [];
  }
}
