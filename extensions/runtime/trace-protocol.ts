import type { JsonObject as PiJsonObject } from '@earendil-works/pi-ai';
import { Type } from 'typebox';
import type { Static } from 'typebox';
import { clean, redactCredentials } from '../audit/text.ts';
import { CREDENTIAL_NAME, hasKeyPrefix } from '../checks/credentials.ts';
import { asObject, parseJson } from '../json.ts';

export const TRACE_VARIABLE = 'PI_DEV_TRACE';

export interface ToolCall {
  tool: string;
  arguments: PiJsonObject;
}

export interface TraceSetup {
  log: string;
  calls: Array<ToolCall>;
}

export const TraceRecord = Type.Union([
  Type.Object({
    type: Type.Literal('registered'),
    id: Type.String(),
    event: Type.String(),
    extension: Type.String(),
    file: Type.String(),
    line: Type.Optional(Type.Number()),
  }),
  Type.Object({
    type: Type.Literal('start'),
    id: Type.String(),
    call: Type.Number(),
  }),
  Type.Object({
    type: Type.Literal('end'),
    id: Type.String(),
    call: Type.Number(),
    ms: Type.Number(),
    threw: Type.Optional(Type.String()),
    mark: Type.Optional(
      Type.Union([
        Type.Literal('BLOCKED'),
        Type.Literal('CANCELLED'),
        Type.Literal('HANDLED'),
      ]),
    ),
    changed: Type.Array(Type.String()),
    returned: Type.Array(Type.String()),
  }),
  Type.Object({ type: Type.Literal('stopped'), reason: Type.String() }),
]);
export type TraceRecord = Static<typeof TraceRecord>;

export function withoutSecrets(text: string): string {
  if (hasKeyPrefix(text)) {
    return '[redacted]';
  }
  return redactCredentials(text)
    .replaceAll(/\b(bearer|basic)\s+[\w.~+/=-]{8,}/gi, '$1 [redacted]')
    .replaceAll(
      /((?:token|secret|password|(?:api|access)[-_]?key)["']?\s*[:=]\s*["']?)[^\s"',;&}]+/gi,
      '$1[redacted]',
    );
}

export const redact = (text: string, most?: number): string =>
  clean(withoutSecrets(text), most);

export const isSecretName = (name: string): boolean =>
  CREDENTIAL_NAME.test(name) || /cookie|credential/i.test(name);

export const isArguments = (value: unknown): value is ToolCall['arguments'] =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isToolCall = (value: unknown): value is ToolCall =>
  isArguments(value) &&
  typeof value.tool === 'string' &&
  isArguments(value.arguments);

export function parseTraceSetup(source: string): TraceSetup {
  const { log, calls } = asObject(parseJson(source));
  if (typeof log !== 'string' || !Array.isArray(calls)) {
    throw new TypeError('the trace setup needs log and calls');
  }
  return {
    log,
    calls: calls.flatMap((call) => (isToolCall(call) ? [call] : [])),
  };
}
