import { asObject } from '../json.ts';
import type { JsonObject, JsonValue } from '../json.ts';

export const CREDENTIAL_NAME =
  /(?:token|secret|password|(?:api|access)[-_]?key)$|authorization/i;

const KEY_PREFIX =
  /(?<![\w-])(?:sk-[\w-]{16,}|[sr]k_(?:live|test)_[a-z0-9]{16,}|gh[pousr]_[a-z0-9]{16,}|github_pat_\w{20,}|glpat-[\w-]{16,}|xox[abprs]-[\w-]{10,}|xapp-[\w-]{10,}|AKIA[0-9A-Z]{16}|AIza[\w-]{30,}|(?:npm|hf)_[a-z0-9]{30,})/i;

export function literalCredentials(server: JsonObject): Array<string> {
  const { clientSecret } = asObject(server.oauth);
  const values = [
    ...Object.entries(asObject(server.headers)),
    ...Object.entries(asObject(server.env)),
    ...Object.entries({ clientSecret }),
  ];
  return [
    ...values.flatMap(([key, value]) =>
      isLiteralValue(key, value)
        ? [`${key} holds a literal credential; use \${ENV_VAR}`]
        : [],
    ),
    ...argumentCredentials(server.args),
    ...queryCredentials(server.url),
  ];
}

function isLiteralValue(key: string, value: JsonValue | undefined): boolean {
  return (
    typeof value === 'string' &&
    value.trim() !== '' &&
    (hasKeyPrefix(value) ||
      (CREDENTIAL_NAME.test(key) && !/\$\{\w+\}|^!/.test(value)))
  );
}

function argumentCredentials(args: JsonValue | undefined): Array<string> {
  const list = Array.isArray(args) ? args.map(String) : [];
  return list.flatMap((argument, index) => {
    const [, flag, joined] = /^(--?[\w-]+)(?:=(.*))?$/s.exec(argument) ?? [];
    const previous = list[index - 1] ?? '';
    const named = joined === undefined ? previous : (flag ?? '');
    const value = joined ?? argument;
    const isNamed =
      /^--?[\w-]+$/.test(named) &&
      CREDENTIAL_NAME.test(named) &&
      looksSecret(value);
    if (!isNamed && !hasKeyPrefix(value)) {
      return [];
    }
    const where = isNamed ? `after ${named}` : `in args[${String(index)}]`;
    return [
      `the value ${where} is a literal credential; pi fills variables only in env and headers, so pass it in env`,
    ];
  });
}

function queryCredentials(url: JsonValue | undefined): Array<string> {
  const query =
    typeof url === 'string' ? (/\?([^#]*)/.exec(url)?.[1] ?? '') : '';
  return [...new URLSearchParams(query)].flatMap(([name, value]) =>
    hasKeyPrefix(value) || (CREDENTIAL_NAME.test(name) && looksSecret(value))
      ? [
          `url query parameter "${name}" holds a literal credential; pi does not fill variables in url, so send it in headers`,
        ]
      : [],
  );
}

export function looksSecret(value: string): boolean {
  return (
    value.length >= 8 &&
    /\d/.test(value) &&
    !/[\s$<>]|:\/\/|^[-!/.~]|^[A-Z][A-Z0-9_]*$|^\d+$/.test(value)
  );
}

export function hasKeyPrefix(value: string): boolean {
  return /\d/.test(KEY_PREFIX.exec(value)?.[0] ?? '');
}
