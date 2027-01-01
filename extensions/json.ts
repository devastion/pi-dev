export type JsonValue =
  | string
  | number
  | boolean
  | null
  | Array<JsonValue>
  | JsonObject;

export interface JsonObject {
  [key: string]: JsonValue | undefined;
}

export function parseJson(source: string): JsonValue {
  const value: unknown = JSON.parse(source.replace(/^\uFEFF/, ''));
  return toJson(value);
}

export function toJson(value: unknown): JsonValue {
  if (!isJson(value)) {
    throw new TypeError('contains a value that is not valid in JSON');
  }
  return value;
}

function isJson(value: unknown): value is JsonValue {
  if (Array.isArray(value)) {
    return value.every(isJson);
  }
  if (typeof value === 'object' && value !== null) {
    return (
      Object.getPrototypeOf(value) === Object.prototype &&
      Object.values(value).every(isJson)
    );
  }
  return (
    value === null || ['string', 'number', 'boolean'].includes(typeof value)
  );
}

export function withoutComments(source: string): string {
  return source
    .replaceAll(/"(?:\\.|[^"\\])*"|\/\/[^\n]*/g, (match) =>
      match.startsWith('"') ? match : '',
    )
    .replaceAll(
      /"(?:\\.|[^"\\])*"|,(\s*[}\]])/g,
      (match, closing?: string) => closing ?? match,
    );
}

export function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function asObject(value: JsonValue | undefined): JsonObject {
  return isObject(value) ? value : {};
}

export function isStringList(
  value: JsonValue | undefined,
): value is Array<string> {
  return (
    Array.isArray(value) && value.every((item) => typeof item === 'string')
  );
}
