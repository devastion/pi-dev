import {
  CREDENTIAL_NAME,
  hasKeyPrefix,
  literalCredentials,
  looksSecret,
} from '../checks/credentials.ts';

export const VARIABLE = /\$\{([A-Za-z_]\w*)(?::-([^}]*))?\}/g;

export const SECRET_NAME =
  /token|secret|passw|pwd|pass$|credential|cookie|auth(?!or)|key|dsn|webhook|session|private|cert|(?:^|[_-])pat$/i;

export const USER_OPTION = /\s(?:-u|--user)[ =]?["']?[^\s:]+:(?!\$)([^\s"']+)/;

const ASSIGNMENT =
  /(?<![\w-])([\w-]+)(?:\\*["'])?[ \t]*[=:][ \t]*(?:\\*["'])?([^\s"'\\;&),}\]]*)/g;

const SCHEME = /\b(?:Bearer|Basic|Token|ApiKey)\b(?![ \t]*[=:]|\\*["'])/gi;

export function isSecretValue(name: string, value: string): boolean {
  if (
    hasKeyPrefix(value) ||
    literalCredentials({ env: { [name]: value } }).length > 0
  ) {
    return true;
  }
  const literal = value.replaceAll(VARIABLE, '').replaceAll(SCHEME, '').trim();
  if (isHarmless(literal)) {
    return false;
  }
  return SECRET_NAME.test(name) || isSecretText(value);
}

export function isSecretText(text: string): boolean {
  const literal = text.replaceAll(VARIABLE, '');
  return (
    hasKeyPrefix(text) ||
    /\b(?:Bearer|Basic)\s+[\w.+/=~-]{8,}/i.test(literal) ||
    [...literal.matchAll(/(?<![\w+.-])[a-z][\w+.-]*:\/\/[^\s"']+/gi)].some(
      ([url]) => isSecretUrl(url),
    ) ||
    [...literal.replaceAll(SCHEME, '').matchAll(ASSIGNMENT)].some(
      ([, name = '', value = '']) =>
        SECRET_NAME.test(name) && !isHarmless(value) && !value.startsWith('//'),
    ) ||
    isTokenRun(literal)
  );
}

export function secretLine(text: string): number | undefined {
  const index = text.split('\n').findIndex(holdsCredential);
  return index === -1 ? undefined : index + 1;
}

function holdsCredential(line: string): boolean {
  const literal = line.replaceAll(VARIABLE, '');
  return (
    hasKeyPrefix(line) ||
    looksSecret(USER_OPTION.exec(literal)?.[1] ?? '') ||
    [...literal.matchAll(/\b(?:Bearer|Basic)\s+([\w.+/=~-]{8,})/gi)].some(
      ([, value = '']) => looksSecret(value),
    ) ||
    /(?<![\w+.-])[a-z][\w+.-]*:\/\/[^\s/:@"'<$]*:[^\s/@"'<$]+@/i.test(
      literal,
    ) ||
    [...literal.replaceAll(SCHEME, '').matchAll(ASSIGNMENT)].some(
      ([, name = '', value = '']) =>
        (CREDENTIAL_NAME.test(name) || /passwd$|pwd$|pass$/i.test(name)) &&
        looksSecret(value),
    ) ||
    [...literal.matchAll(/(?<![\w-])--?(\w[\w-]*)[ \t]+["']?([^\s"']+)/g)].some(
      ([, name = '', value = '']) =>
        CREDENTIAL_NAME.test(name) && looksSecret(value),
    )
  );
}

export function isSecretUrl(url: string): boolean {
  const literal = url.replaceAll(VARIABLE, 'x');
  if (!URL.canParse(literal)) {
    return hasKeyPrefix(literal);
  }
  const { username, password, pathname, searchParams } = new URL(literal);
  return (
    hasKeyPrefix(literal) ||
    (password !== '' && !url.includes(':${')) ||
    hasTokenRun(username) ||
    hasTokenRun(pathname) ||
    [...searchParams].some(
      ([name, value]) =>
        value !== 'x' &&
        (SECRET_NAME.test(name) ? !isHarmless(value) : hasTokenRun(value)),
    )
  );
}

const isHarmless = (value: string): boolean =>
  value === '' ||
  /^(?:\*|true|false|yes|no|on|off|\d{1,8})$/i.test(value) ||
  (/^(?:~|\.{1,2})?\/[\w ./@-]*$/.test(value) && !hasTokenRun(value));

const hasTokenRun = (text: string): boolean =>
  (text.match(/[\w+=-]{16,}/g) ?? []).some(
    (run) => (run.match(/\d/g)?.length ?? 0) >= 3 && /[a-z]/i.test(run),
  );

const isTokenRun = (text: string): boolean =>
  /^[\w+=-]{24,}$/.test(text) && hasTokenRun(text);
