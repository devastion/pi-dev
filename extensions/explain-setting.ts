import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { CREDENTIAL_NAME, hasKeyPrefix } from './checks/credentials.ts';
import { closest } from './checks/closest.ts';
import { asObject, isObject, parseJson } from './json.ts';
import type { JsonObject, JsonValue } from './json.ts';
import { agentDir } from './paths.ts';
import { withoutCredentials } from './setup-checks.ts';

interface DocumentedSetting {
  type: string;
  default: string;
  description: string;
}

export interface SettingsReference {
  documented: Map<string, DocumentedSetting>;
  keys: Set<string>;
}

export type SettingsFile = { scope: 'user' | 'project'; path: string } & (
  | { state: 'read'; value: JsonObject }
  | { state: 'missing' }
  | { state: 'invalid' }
);

export interface SettingContext {
  version: string;
  reference: SettingsReference;
  files: Array<SettingsFile>;
  isProjectTrusted: boolean;
}

const RESOURCE_LISTS = new Set([
  'packages',
  'extensions',
  'skills',
  'prompts',
  'themes',
]);

const KEYS_HOLDING_CREDENTIALS = new Set([
  'httpProxy',
  'npmCommand',
  'selfUpdateCommand',
  'shellCommandPrefix',
  'env',
  'headers',
  'trackingId',
  'deviceId',
]);

const HIDDEN = '(hidden)';

export function readSettingsReference(
  packageDir: string,
  typesDir: string | undefined,
): SettingsReference {
  const documented = documentedSettings(
    join(packageDir, 'docs', 'settings.md'),
  );
  const schema = [packageDir, typesDir]
    .flatMap((dir) =>
      dir ? [join(dir, 'schemas', 'settings.schema.json')] : [],
    )
    .find((path) => existsSync(path));
  const keys = [
    ...[...documented.keys()].flatMap(withParents),
    ...(schema
      ? schemaKeys(asObject(parseJson(readFileSync(schema, 'utf8'))), '')
      : []),
  ];
  return { documented, keys: new Set(keys) };
}

export function readSettingsFiles(cwd: string): Array<SettingsFile> {
  const project = join(cwd, '.pi');
  const user = readSettingsFile('user', join(agentDir(), 'settings.json'));
  return project === dirname(agentDir())
    ? [user]
    : [user, readSettingsFile('project', join(project, 'settings.json'))];
}

export function isSetting(
  key: string,
  { reference, files }: SettingContext,
): boolean {
  return (
    isDocumentedSetting(key, reference) ||
    files.some((file) => valueIn(file, key) !== undefined)
  );
}

export function explainSetting(key: string, context: SettingContext): string {
  const { reference, files, isProjectTrusted, version } = context;
  const documented = reference.documented.get(key);
  const isUserOnly = /only be set in agent-directory|Global setting only/i.test(
    documented?.description ?? '',
  );
  const countsProject =
    !isUserOnly && (isProjectTrusted || key === 'sessionDir');
  const show = (value: JsonValue): string =>
    JSON.stringify(masked(value, key.split('.'), reference));
  const valueOf = (scope: SettingsFile['scope']) => {
    const file = files.find((candidate) => candidate.scope === scope);
    return file && valueIn(file, key);
  };
  const applied = appliedValue(
    key,
    valueOf('user'),
    countsProject ? valueOf('project') : undefined,
  );
  return [
    `setting ${key}`,
    ...describeKey(key, documented, reference, version),
    ...files.map((file) => {
      const ignored =
        file.scope === 'project' &&
        !countsProject &&
        valueIn(file, key) !== undefined
          ? isUserOnly
            ? ' (ignored: pi reads it only from the user file)'
            : ' (ignored: this project is not trusted; run /trust in pi, or pass --approve to pi-dev)'
          : '';
      return `  ${file.scope} file ${file.path}: ${describeValue(file, key, show)}${ignored}`;
    }),
    ...(isUserOnly ? ['  Only the user file counts for this setting.'] : []),
    applied
      ? `  Applies: ${show(applied.value)}, from ${applied.from}.`
      : `  Applies: ${documented?.default.replaceAll('`', '') ?? 'nothing'}, pi's default.`,
    '  A command-line flag or environment variable that pi has for this setting overrides the files for that run.',
    `  Change: edit it in ${isUserOnly ? 'the user file' : 'the file that applies'}, then run /reload or restart pi.`,
  ].join('\n');
}

function isDocumentedSetting(
  key: string,
  { documented, keys }: SettingsReference,
): boolean {
  return (
    keys.has(key) ||
    withParents(key).some((parent) =>
      documented.get(parent)?.type.startsWith('object'),
    )
  );
}

function describeKey(
  key: string,
  documented: DocumentedSetting | undefined,
  reference: SettingsReference,
  version: string,
): Array<string> {
  if (documented) {
    return [
      `  type ${documented.type.replaceAll('`', '').replaceAll(String.raw`\|`, '|')}. ${documented.description.replaceAll('**', '')}`,
    ];
  }
  if (isDocumentedSetting(key, reference)) {
    return [];
  }
  const suggestion = closest(key, reference.keys);
  return [
    `  pi ${version} does not document this setting${suggestion ? `. Did you mean "${suggestion}"?` : ', so only an extension would read it.'}`,
  ];
}

function describeValue(
  file: SettingsFile,
  key: string,
  show: (value: JsonValue) => string,
): string {
  if (file.state === 'invalid') {
    return 'not valid JSON, so pi ignores the whole file';
  }
  const value = valueIn(file, key);
  return value === undefined ? 'not set' : show(value);
}

function appliedValue(
  key: string,
  user: JsonValue | undefined,
  project: JsonValue | undefined,
): { value: JsonValue; from: string } | undefined {
  if (project === undefined) {
    return user === undefined
      ? undefined
      : { value: user, from: 'the user file' };
  }
  if (user !== undefined) {
    const isAdded =
      RESOURCE_LISTS.has(key) ||
      (key === 'defaultTools' && isToolChanges(project));
    if (isAdded && Array.isArray(user) && Array.isArray(project)) {
      return { value: [...user, ...project], from: 'both files' };
    }
    if (isObject(user) && isObject(project)) {
      return { value: merged(user, project), from: 'both files' };
    }
  }
  return { value: project, from: 'the project file' };
}

const isToolChanges = (value: JsonValue): boolean =>
  Array.isArray(value) &&
  value.every((entry) => typeof entry === 'string' && /^[+-]/.test(entry));

function merged(base: JsonObject, overrides: JsonObject): JsonObject {
  const result = { ...base };
  for (const [key, value] of Object.entries(overrides)) {
    const inherited = result[key];
    result[key] =
      isObject(inherited) && isObject(value) ? merged(inherited, value) : value;
  }
  return result;
}

function masked(
  value: JsonValue,
  path: Array<string>,
  reference: SettingsReference,
): JsonValue {
  const holdsCredential = path.some(
    (name) => KEYS_HOLDING_CREDENTIALS.has(name) || CREDENTIAL_NAME.test(name),
  );
  if (holdsCredential) {
    return HIDDEN;
  }
  if (Array.isArray(value)) {
    return value.map((item) => masked(item, path, reference));
  }
  if (isObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([name, item]) => [
        name,
        masked(item ?? null, [...path, name], reference),
      ]),
    );
  }
  if (typeof value !== 'string') {
    return value;
  }
  const isPiSetting = reference.keys.has(path[0] ?? '');
  return !isPiSetting || hasKeyPrefix(value)
    ? HIDDEN
    : withoutCredentials(value).replace(/(:\/\/[^?]*\?).+/, `$1${HIDDEN}`);
}

function valueIn(file: SettingsFile, key: string): JsonValue | undefined {
  if (file.state !== 'read') {
    return undefined;
  }
  return key
    .split('.')
    .reduce<JsonValue | undefined>(
      (value, name) =>
        isObject(value) && Object.hasOwn(value, name) ? value[name] : undefined,
      file.value,
    );
}

function readSettingsFile(
  scope: SettingsFile['scope'],
  path: string,
): SettingsFile {
  if (!existsSync(path)) {
    return { scope, path, state: 'missing' };
  }
  try {
    const value = parseJson(readFileSync(path, 'utf8'));
    return { scope, path, state: 'read', value: asObject(value) };
  } catch {
    return { scope, path, state: 'invalid' };
  }
}

function documentedSettings(path: string): Map<string, DocumentedSetting> {
  const page = existsSync(path) ? readFileSync(path, 'utf8') : '';
  return new Map(
    page.split('\n').flatMap((line): Array<[string, DocumentedSetting]> => {
      const [, name = '', type = '', fallback = '', description = ''] = line
        .split(/(?<!\\)\|/)
        .map((cell) => cell.trim());
      const key = /^`([\w.]+)`$/.exec(name)?.[1];
      return key ? [[key, { type, default: fallback, description }]] : [];
    }),
  );
}

function schemaKeys(schema: JsonObject, prefix: string): Array<string> {
  return Object.entries(asObject(schema.properties)).flatMap(
    ([name, child]) => [
      `${prefix}${name}`,
      ...schemaKeys(asObject(child), `${prefix}${name}.`),
    ],
  );
}

function withParents(key: string): Array<string> {
  const names = key.split('.');
  return names.map((_name, index) => names.slice(0, index + 1).join('.'));
}
