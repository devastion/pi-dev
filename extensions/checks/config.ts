import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { compile } from '@earendil-works/pi-schema';
import { closest } from './closest.ts';
import { error, warning } from '../findings.ts';
import type { Finding, Fix } from '../findings.ts';
import { asObject, isObject, parseJson, withoutComments } from '../json.ts';
import type { JsonValue } from '../json.ts';
import { isBrokenFileUrl } from '../paths.ts';
import type { ConfigKind, PiFile } from '../pi-files.ts';
import { literalCredentials } from './credentials.ts';
import { findMember, jsonPositions } from './json-positions.ts';
import { unknownKeys } from './schema.ts';
import type { UnknownKey } from './schema.ts';

const PATH_SETTINGS = [
  'extensions',
  'skills',
  'prompts',
  'themes',
  'packages',
] as const;

export function checkConfig(
  { path, root }: PiFile,
  kind: ConfigKind | 'theme',
  packageDir: string,
  schemasDir: string | undefined,
): Array<Finding> {
  const source = readFileSync(path, 'utf8');
  let value: JsonValue;
  try {
    value = parseJson(kind === 'models' ? withoutComments(source) : source);
  } catch (error_) {
    const reason = error_ instanceof Error ? error_.message : String(error_);
    return [
      error('invalid-json', path, `invalid JSON: ${withoutContent(reason)}`),
    ];
  }
  return [
    ...checkSchema({ path, source }, value, kind, packageDir, schemasDir),
    ...(kind === 'theme' ? checkThemeName(path, value) : []),
    ...(kind === 'settings' ? checkFileUrls(path, value) : []),
    ...(kind === 'mcp' && root.scope === 'project'
      ? checkSharedMcp(path, value)
      : []),
  ];
}

function checkSchema(
  { path, source }: { path: string; source: string },
  value: JsonValue,
  kind: ConfigKind | 'theme',
  packageDir: string,
  schemasDir: string | undefined,
): Array<Finding> {
  const file = schemasDir && join(schemasDir, `${kind}.schema.json`);
  if (!file || !existsSync(file)) {
    return [
      warning(
        'schema-unavailable',
        path,
        'only the JSON syntax was checked: this pi ships no schemas, and its npm package was not downloaded',
      ),
    ];
  }
  const schema = asObject(parseJson(readFileSync(file, 'utf8')));
  const rename = keyRenamer(source);
  return [
    ...compile(schema)
      .errors(value)
      .filter(
        (problem) =>
          kind !== 'theme' || !isDocumentedColor(problem, packageDir),
      )
      .map((problem) =>
        error('schema', path, `${problem.path || '/'}: ${problem.message}`),
      ),
    ...unknownKeys(schema, value)
      .filter(
        (unknown) =>
          kind !== 'settings' ||
          !(isExtensionConfig(unknown) || isDocumented(unknown, packageDir)),
      )
      .map(({ at, suggestion }) =>
        warning(
          'unknown-key',
          path,
          `${at}: pi ignores this unknown key${suggestion ? `; did you mean "${suggestion}"?` : ''}`,
          suggestion ? rename(at, suggestion) : {},
        ),
      ),
  ];
}

function keyRenamer(
  source: string,
): (at: string, name: string) => Pick<Finding, 'fix'> {
  const taken = new Set<string>();
  return (at, name) => {
    const target = `${at.slice(0, at.lastIndexOf('/'))}/${name}`;
    const found = findMember(jsonPositions(source), at);
    if (
      !found ||
      addsUnit(at, target) ||
      taken.has(target) ||
      found.siblings.some((sibling) => sibling.name === name)
    ) {
      return {};
    }
    taken.add(target);
    const { keyStart: start, keyEnd: end } = found.member;
    const fix: Fix = {
      description: `rename to "${name}"`,
      edits: [{ start, end, text: JSON.stringify(name) }],
    };
    return { fix };
  };
}

function addsUnit(written: string, suggested: string): boolean {
  const unitless = suggested.replace(/(?:Ms|Seconds|Bytes|Tokens)$/, '');
  return (
    unitless !== suggested &&
    closest(written, [suggested, unitless]) === unitless
  );
}

function isDocumented({ at }: UnknownKey, packageDir: string): boolean {
  const page = readFileSync(join(packageDir, 'docs', 'settings.md'), 'utf8');
  return page.includes(`\`${at.slice(1).replaceAll('/', '.')}\``);
}

function isDocumentedColor(
  { path, message }: { path: string; message: string },
  packageDir: string,
): boolean {
  const [, name] = /^\/colors\/(\w+)$/.exec(path) ?? [];
  const page = join(packageDir, 'docs', 'themes.md');
  return (
    name !== undefined &&
    message === 'unknown field' &&
    existsSync(page) &&
    readFileSync(page, 'utf8').includes(`\`${name}\``)
  );
}

function isExtensionConfig({ at, suggestion }: UnknownKey): boolean {
  return suggestion === undefined && /^\/[^/]+$/.test(at);
}

function checkThemeName(path: string, value: JsonValue): Array<Finding> {
  const { name } = asObject(value);
  if (typeof name !== 'string') {
    return [];
  }
  if (name === 'system' || name.includes('/')) {
    return [
      error(
        'theme-name',
        path,
        `theme name "${name}" is reserved or contains "/"`,
      ),
    ];
  }
  return `${name}.json` === basename(path)
    ? []
    : [
        warning(
          'theme-file-name',
          path,
          `rename to ${name}.json; pi hot-reloads a theme only from <name>.json`,
        ),
      ];
}

function checkFileUrls(path: string, value: JsonValue): Array<Finding> {
  const settings = asObject(value);
  return PATH_SETTINGS.flatMap((setting) => {
    const entries = settings[setting];
    return (Array.isArray(entries) ? entries : []).flatMap((entry) => {
      const source = isObject(entry) ? entry.source : entry;
      return typeof source === 'string' && isBrokenFileUrl(source.trim())
        ? [
            error(
              'invalid-file-url',
              path,
              `${setting} lists "${source}", which is not a valid file URL; write a path such as ./name, or file:/// and an absolute path`,
            ),
          ]
        : [];
    });
  });
}

function checkSharedMcp(path: string, value: JsonValue): Array<Finding> {
  const servers = asObject(asObject(value).mcpServers);
  return Object.entries(servers).flatMap(([name, server]) => {
    if (!isObject(server)) {
      return [];
    }
    return [
      ...(server.auth
        ? [
            error(
              'mcp-auth-scope',
              path,
              `server "${name}": "auth" is only allowed in the user-level mcp.json`,
            ),
          ]
        : []),
      ...literalCredentials(server).map((problem) =>
        error('literal-credential', path, `server "${name}": ${problem}`),
      ),
    ];
  });
}

const withoutContent = (reason: string): string =>
  reason.replace(
    /,?\s*(?:\.{3})?"[\s\S]*"(?:\.{3})?(?: is not valid JSON)?/,
    '',
  );
