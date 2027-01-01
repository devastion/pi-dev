import { basename, relative } from 'node:path';
import { Value } from 'typebox/value';
import { UsageError } from './commands.ts';
import type { CommandResult } from './commands.ts';
import { error, warning } from './findings.ts';
import type { Finding } from './findings.ts';
import { asObject, parseJson } from './json.ts';
import { isWithin } from './paths.ts';
import { isArguments, redact, TraceRecord } from './runtime/trace-protocol.ts';
import type { ToolCall } from './runtime/trace-protocol.ts';

export const DEFAULT_PROMPT = 'This is a scripted trace run.';

const SLOW_MS = 100;
const FLOOD_EVENTS = new Set([
  'message_update',
  'tool_execution_update',
  'provider_stream_event',
]);
const SILENT_EVENTS = new Map([
  ['user_bash', 'only for ! and !! commands'],
  ['provider_stream_event', 'the fake model sends no raw events'],
]);
const TOOL_EVENTS = new Set([
  'tool_call',
  'tool_result',
  'tool_execution_start',
  'tool_execution_update',
  'tool_execution_end',
]);

export interface TraceScript {
  prompt: string;
  calls: Array<ToolCall>;
}

type Registration = Extract<TraceRecord, { type: 'registered' }>;
type Ending = Extract<TraceRecord, { type: 'end' }>;

interface Call {
  handler: Registration;
  ending?: Ending;
}

export interface TraceRun {
  cwd: string;
  entries: Array<string>;
  script: TraceScript;
  records: Array<TraceRecord>;
  tools: Array<{ tool: string; failure?: string }>;
  dialogs: Array<string>;
  errors: Array<{ file: string; event: string; message: string }>;
  findings: Array<Finding>;
}

export function parseToolCall(source: string): ToolCall {
  const call = toolCallFrom(source);
  if (!call) {
    throw new UsageError(
      `--call takes JSON such as {"tool": "bash", "arguments": {"command": "ls"}}, not ${redact(source)}`,
    );
  }
  return call;
}

function toolCallFrom(source: string): ToolCall | undefined {
  try {
    const { tool, arguments: given, ...rest } = asObject(parseJson(source));
    return typeof tool === 'string' &&
      tool !== '' &&
      isArguments(given) &&
      Object.keys(rest).length === 0
      ? { tool, arguments: given }
      : undefined;
  } catch {
    return undefined;
  }
}

export function parseTraceWords(words: Array<string>): {
  paths: Array<string>;
  script: TraceScript;
} {
  const paths: Array<string> = [];
  const options: Array<{ flag: string; words: Array<string> }> = [];
  for (const word of words) {
    if (word === '--prompt' || word === '--call') {
      options.push({ flag: word, words: [] });
    } else {
      (options.at(-1)?.words ?? paths).push(word);
    }
  }
  const valuesOf = (flag: string): Array<string> =>
    options.flatMap((option) =>
      option.flag === flag ? [option.words.join(' ')] : [],
    );
  return {
    paths,
    script: {
      prompt: valuesOf('--prompt').at(-1) || DEFAULT_PROMPT,
      calls: valuesOf('--call').map(parseToolCall),
    },
  };
}

export function parseTraceRecords(log: string): Array<TraceRecord> {
  return log.split('\n').flatMap((line) => {
    try {
      const record: unknown = JSON.parse(line);
      return Value.Check(TraceRecord, record) ? [record] : [];
    } catch {
      return [];
    }
  });
}

export function traceReport(run: TraceRun): CommandResult {
  const { handlers, calls } = callsOf(run.records);
  const findings = [
    ...handlerFindings(calls),
    ...otherErrorFindings(run, calls),
    ...stoppedFindings(run),
    ...run.findings,
  ];
  return {
    ...(findings.length > 0 ? { findings } : null),
    text: [
      ...headerLines(run),
      '',
      ...(calls.length > 0 ? eventLines(run.cwd, calls) : ['No handler ran.']),
      ...silentLines(run, handlers, calls),
      '',
      'Only handlers registered with pi.on are traced: not pi.events, tools, commands or renderers, and not what a handler does through pi or ctx.',
    ].join('\n'),
  };
}

function callsOf(records: Array<TraceRecord>): {
  handlers: Array<Registration>;
  calls: Array<Call>;
} {
  const handlers = new Map<string, Registration>();
  const calls = new Map<string, Call>();
  for (const record of records) {
    if (record.type === 'registered') {
      handlers.set(record.id, record);
    } else if (record.type === 'start') {
      const handler = handlers.get(record.id);
      if (handler) {
        calls.set(`${record.id} ${String(record.call)}`, { handler });
      }
    } else if (record.type === 'end') {
      const call = calls.get(`${record.id} ${String(record.call)}`);
      if (call) {
        call.ending = record;
      }
    }
  }
  return { handlers: [...handlers.values()], calls: [...calls.values()] };
}

function headerLines({
  cwd,
  entries,
  script,
  tools,
  dialogs,
}: TraceRun): Array<string> {
  const outcomes = tools.map(({ tool, failure }) =>
    failure === undefined ? `${tool} ok` : `${tool} failed (${failure})`,
  );
  return [
    `Trace of ${entries.map((entry) => shown(cwd, entry)).join(', ')} with pi's fake model and the prompt "${redact(script.prompt)}".`,
    ...(outcomes.length > 0 ? [`Tool calls: ${outcomes.join(', ')}`] : []),
    ...(outcomes.length === 0 && script.calls.length > 0
      ? ['No tool call reached pi, so none of --call ran.']
      : []),
    ...(dialogs.length > 0
      ? [`Dialogs, all cancelled: ${dialogs.join(', ')}`]
      : []),
  ];
}

function eventLines(cwd: string, calls: Array<Call>): Array<string> {
  const lines: Array<string> = [];
  let flood = new Map<string, Array<Call>>();
  const flush = () => {
    for (const group of flood.values()) {
      lines.push(...floodLines(cwd, group));
    }
    flood = new Map();
  };
  for (const call of calls) {
    const { event, id } = call.handler;
    if (FLOOD_EVENTS.has(event)) {
      flood.set(id, [...(flood.get(id) ?? []), call]);
    } else {
      flush();
      lines.push(...callLines(cwd, call));
    }
  }
  flush();
  return lines;
}

function callLines(cwd: string, { handler, ending }: Call): Array<string> {
  const marks = ending
    ? [
        ...(ending.threw === undefined ? [] : ['THREW']),
        ...(ending.mark ? [ending.mark] : []),
        ...(ending.ms >= SLOW_MS ? ['SLOW'] : []),
      ]
    : ['NOT FINISHED'];
  return [
    [
      handler.event,
      location(cwd, handler),
      ...(ending ? [duration(ending.ms)] : []),
      ...marks,
    ].join('  '),
    ...(ending ? details(ending) : []),
  ];
}

function floodLines(cwd: string, group: Array<Call>): Array<string> {
  const [first] = group;
  if (!first) {
    return [];
  }
  const endings = group.flatMap(({ ending }) => ending ?? []);
  const count = (matches: (ending: Ending) => boolean, what: string) => {
    const found = endings.filter(matches).length;
    return found > 0 ? [`${String(found)} ${what}`] : [];
  };
  const example = endings.find((ending) => details(ending).length > 0);
  return [
    [
      first.handler.event,
      location(cwd, first.handler),
      [
        `${String(group.length)} calls`,
        `${duration(endings.reduce((total, { ms }) => total + ms, 0))} in total`,
        ...count(({ threw }) => threw !== undefined, 'threw'),
        ...count(({ ms }) => ms >= SLOW_MS, 'slow'),
        ...count(({ changed }) => changed.length > 0, 'changed the event'),
        ...(endings.length < group.length
          ? [`${String(group.length - endings.length)} not finished`]
          : []),
      ].join(', '),
    ].join('  '),
    ...(example ? details(example) : []),
  ];
}

const details = ({ threw, changed, returned }: Ending): Array<string> => [
  ...(threw === undefined ? [] : [`    threw: ${threw}`]),
  ...changed.map((change) => `    changed ${change}`),
  ...(returned.length > 0 ? [`    returns ${returned.join('; ')}`] : []),
];

function silentLines(
  { cwd, script }: TraceRun,
  handlers: Array<Registration>,
  calls: Array<Call>,
): Array<string> {
  const ran = new Set(calls.map(({ handler }) => handler.id));
  const silent = handlers.filter(({ id }) => !ran.has(id));
  if (silent.length === 0) {
    return [];
  }
  return [
    '',
    'Never ran:',
    ...silent.map((handler) => {
      const reason =
        SILENT_EVENTS.get(handler.event) ??
        (script.calls.length === 0 && TOOL_EVENTS.has(handler.event)
          ? 'no tool was called; add --call'
          : undefined);
      return `  ${handler.event} at ${location(cwd, handler)}${reason ? ` (${reason})` : ''}`;
    }),
  ];
}

function handlerFindings(calls: Array<Call>): Array<Finding> {
  const findings = new Map<string, Finding>();
  for (const { handler, ending } of calls) {
    const { event, file, line, id } = handler;
    const at = line === undefined ? {} : { line };
    if (!ending) {
      findings.set(
        id,
        error(
          'handler-unfinished',
          file,
          `the ${event} handler did not return before the trace ended, so pi hangs or ends there. Give what it waits for a time limit, and do not exit pi in a handler`,
          at,
        ),
      );
    } else if (
      ending.threw !== undefined &&
      event === 'before_provider_request'
    ) {
      findings.set(
        `${id} ${ending.threw}`,
        warning(
          'handler-failed',
          file,
          `the ${event} handler threw: ${ending.threw}. The payload of the fake model holds only model and messages, so this can work with a real provider. Check that the handler accepts payloads without the fields it uses`,
          at,
        ),
      );
    } else if (ending.threw !== undefined) {
      findings.set(
        `${id} ${ending.threw}`,
        error(
          'handler-failed',
          file,
          `the ${event} handler threw: ${ending.threw}. ${
            event === 'tool_call'
              ? 'pi then blocks the tool call; return { block: true, reason } when that is meant'
              : 'pi goes on without what it should have done; catch the error in the handler'
          }`,
          at,
        ),
      );
    }
  }
  return [...findings.values()];
}

function otherErrorFindings(
  { errors }: TraceRun,
  calls: Array<Call>,
): Array<Finding> {
  const traced = new Set(
    calls.flatMap(({ handler, ending }) =>
      ending?.threw === undefined ? [] : [handler.event],
    ),
  );
  return errors
    .filter(({ event }) => !traced.has(event))
    .map(({ file, event, message }) =>
      error(
        'handler-failed',
        file,
        `pi reports an error in ${event}: ${message}. pi goes on without what it should have done; fix the extension`,
      ),
    );
}

function stoppedFindings({ records, entries }: TraceRun): Array<Finding> {
  const subject =
    entries.length === 1 ? (entries[0] ?? '') : entries.join(', ');
  return records.flatMap((record) =>
    record.type === 'stopped'
      ? [error('trace-real-model', subject, record.reason)]
      : [],
  );
}

function location(
  cwd: string,
  { extension, file, line }: Registration,
): string {
  const at = line === undefined ? '' : `:${String(line)}`;
  return file === extension
    ? `${shown(cwd, file)}${at}`
    : `${shown(cwd, file)}${at} (of ${basename(extension)})`;
}

const shown = (cwd: string, path: string): string =>
  isWithin(cwd, path) ? relative(cwd, path) : path;

const duration = (ms: number): string =>
  ms < 0.1 ? '<0.1 ms' : `${String(Math.round(ms * 10) / 10)} ms`;
