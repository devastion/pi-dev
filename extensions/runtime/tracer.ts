import { appendFileSync, realpathSync } from 'node:fs';
import { redact } from './trace-protocol.ts';
import type { TraceRecord } from './trace-protocol.ts';
import { describe, describeChanges, takeSnapshot } from './trace-snapshot.ts';
import type { Snapshot } from './trace-snapshot.ts';

const ERROR_CHARACTERS = 300;
const CHANGED_BY_PI_MEANWHILE = new Set([
  'message_start',
  'message_update',
  'provider_stream_event',
  'tool_execution_update',
]);

type Returned =
  | object
  | string
  | number
  | boolean
  | bigint
  | symbol
  | null
  | undefined;
type Handler = (...args: Array<Returned>) => Returned;
type Subscribe = (event: string, handler: Handler) => () => void;
type Factory<Api> = (pi: Api) => Returned;
type Ending = Extract<TraceRecord, { type: 'end' }>;

export interface TracedExtension {
  extension: string;
  log: string;
  index: number;
}

export function writeRecord(log: string, record: TraceRecord): void {
  try {
    appendFileSync(log, `${JSON.stringify(record)}\n`);
  } catch {
    return;
  }
}

export function traced<Api extends { on: Subscribe }>(
  factory: Factory<Api>,
  extension: TracedExtension,
): Factory<Api> {
  if (typeof factory !== 'function') {
    return factory;
  }
  return (pi) => factory({ ...pi, on: tracedSubscribe(pi.on, extension) });
}

function tracedSubscribe(
  subscribe: Subscribe,
  { extension, log, index }: TracedExtension,
): Subscribe {
  let handlers = 0;
  const on: Subscribe = (event, handler) => {
    if (typeof handler !== 'function') {
      return subscribe(event, handler);
    }
    handlers += 1;
    const id = `${String(index)}:${String(handlers)}`;
    const unsubscribe = subscribe(event, timed(handler, event, id, log));
    writeRecord(log, {
      type: 'registered',
      id,
      event,
      extension,
      ...callerOf(on, extension),
    });
    return unsubscribe;
  };
  return on;
}

function timed(
  handler: Handler,
  event: string,
  id: string,
  log: string,
): Handler {
  let calls = 0;
  return function (this: Returned, ...args: Array<Returned>): Returned {
    calls += 1;
    const call = calls;
    const before = snapshotOf(args[0]);
    writeRecord(log, { type: 'start', id, call });
    const started = performance.now();
    let changed: Array<string> | undefined;
    const end = (outcome: Partial<Ending>): void => {
      const ms = performance.now() - started;
      writeRecord(log, {
        type: 'end',
        id,
        call,
        ms,
        changed: changed ?? changesOf(before, args[0]),
        returned: [],
        ...outcome,
      });
    };
    const returned = (result: Returned): Returned => {
      end(outcomeOf(event, before, result));
      return result;
    };
    const threw = (error: unknown): never => {
      end({
        threw: redact(
          error instanceof Error ? error.message : String(error),
          ERROR_CHARACTERS,
        ),
      });
      throw error;
    };
    let result: Returned;
    try {
      result = handler.apply(this, args);
    } catch (error) {
      return threw(error);
    }
    if (isThenable(result) && CHANGED_BY_PI_MEANWHILE.has(event)) {
      changed = changesOf(before, args[0]);
    }
    return isThenable(result) ? result.then(returned, threw) : returned(result);
  };
}

const isThenable = (value: Returned): value is PromiseLike<Returned> =>
  typeof value === 'object' &&
  value !== null &&
  'then' in value &&
  typeof value.then === 'function';

function snapshotOf(value: unknown): Snapshot | undefined {
  try {
    return takeSnapshot(value);
  } catch {
    return undefined;
  }
}

function changesOf(
  before: Snapshot | undefined,
  event: unknown,
): Array<string> {
  const after = before && snapshotOf(event);
  return before && after ? describeChanges(before, after) : [];
}

function outcomeOf(
  event: string,
  before: Snapshot | undefined,
  result: Returned,
): Partial<Ending> {
  if (result === undefined) {
    return {};
  }
  try {
    const mark = markOf(event, result);
    return {
      ...(mark && { mark }),
      returned: returnedBy(event, before, takeSnapshot(result)),
    };
  } catch {
    return {};
  }
}

function markOf(event: string, result: Returned): Ending['mark'] {
  if (typeof result !== 'object' || result === null) {
    return undefined;
  }
  if (event === 'tool_call' && 'block' in result && result.block) {
    return 'BLOCKED';
  }
  if (
    event.startsWith('session_before_') &&
    'cancel' in result &&
    result.cancel
  ) {
    return 'CANCELLED';
  }
  return event === 'input' && 'action' in result && result.action === 'handled'
    ? 'HANDLED'
    : undefined;
}

function returnedBy(
  event: string,
  before: Snapshot | undefined,
  result: Snapshot,
): Array<string> {
  const fields = before?.kind === 'record' ? before.entries : undefined;
  const compared = (key: string, value: Snapshot): Array<string> => {
    const old = fields?.get(key);
    const isReplacement =
      old !== undefined &&
      old.kind === value.kind &&
      (old.kind !== 'value' || typeof old.value === 'string');
    if (!isReplacement) {
      return [`${key}: ${describe(value, key)}`];
    }
    const changes = describeChanges(old, value, key);
    return changes.length > 0 ? changes : [`${key} unchanged`];
  };
  if (event === 'before_provider_request') {
    return compared('payload', result);
  }
  return result.kind === 'record'
    ? [...result.entries].flatMap(([key, value]) => compared(key, value))
    : [describe(result)];
}

function callerOf(
  boundary: Subscribe,
  extension: string,
): { file: string; line?: number } {
  const trace: { stack?: string } = {};
  Error.captureStackTrace(trace, boundary);
  const [, file, line] =
    /^\s*at (?:.*? \()?(.+?):(\d+):\d+\)?$/m.exec(trace.stack ?? '') ?? [];
  const path = file?.startsWith('/') ? realPath(file) : undefined;
  if (path === undefined) {
    return { file: extension };
  }
  return {
    file: path === realPath(extension) ? extension : path,
    line: Number(line),
  };
}

function realPath(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}
