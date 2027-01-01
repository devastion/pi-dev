import { posix } from 'node:path';
import { asObject, isObject, parseJson } from '../json.ts';
import type { JsonObject, JsonValue } from '../json.ts';
import type { DependencyAnswer } from './registry.ts';
import { registrySpec } from './source.ts';
import type { AuditSource } from './source.ts';

const INSTALL_SCRIPTS = ['preinstall', 'install', 'postinstall'];
const CHECKOUT_SCRIPTS = [
  ...INSTALL_SCRIPTS,
  'prepublish',
  'preprepare',
  'prepare',
  'postprepare',
];
const BUNDLED_FILE =
  /^((?:.*\/)?node_modules\/(?:@[^/]+\/)?[^/]+)\/(?:package\.json|binding\.gyp)$/;
const PUBLIC_REGISTRY = 'https://registry.npmjs.org/';
const NAMED = 10;

export interface InstallInput {
  type: AuditSource['type'];
  files: Array<string>;
  leavingLinks: Array<string>;
  manifest: JsonObject;
  read: (path: string) => string | undefined;
}

export interface Install {
  scripts: Array<[string, string]>;
  doubts: Array<string>;
  answers: Map<string, DependencyAnswer>;
}

interface LockedPackage {
  key: string;
  isTop: boolean;
  name: string;
  version: string | undefined;
  resolved: string | undefined;
  isLink: boolean;
}

export function readInstall(input: InstallInput): Install {
  const { type, files, manifest } = input;
  const own = installScripts(
    asObject(manifest.scripts),
    type === 'git' || type === 'folder' ? CHECKOUT_SCRIPTS : INSTALL_SCRIPTS,
    files.includes('binding.gyp'),
  );
  if (type === 'folder') {
    return { scripts: own, doubts: [], answers: new Map() };
  }
  const bundled = readBundled(input);
  const locked = readLockfile(input);
  const project = type === 'git' ? readProjectSettings(input) : undefined;
  const answers = new Map(locked.answers);
  for (const name of project?.changesDependencies
    ? dependencyNames(manifest)
    : []) {
    answers.set(name, { installScript: 'unknown' });
  }
  for (const [name, installScript] of bundled.marks) {
    if (type !== 'git' || installScript === 'yes') {
      answers.set(name, { installScript });
    }
  }
  return {
    scripts: [...own, ...bundled.scripts],
    doubts: [...(project?.doubts ?? []), ...locked.doubts, ...bundled.doubts],
    answers,
  };
}

function installScripts(
  scripts: JsonObject,
  names: Array<string>,
  hasBindingGyp: boolean,
): Array<[string, string]> {
  const declared = Object.entries(scripts).flatMap(
    ([name, command]): Array<[string, string]> =>
      names.includes(name) && typeof command === 'string'
        ? [[name, command]]
        : [],
  );
  const buildsByDefault =
    hasBindingGyp && !('install' in scripts) && !('preinstall' in scripts);
  return buildsByDefault
    ? [...declared, ['install', 'node-gyp rebuild (because of binding.gyp)']]
    : declared;
}

function readBundled({ files, read }: InstallInput) {
  const known = new Set(files);
  const folders = new Set(
    files.flatMap((file) => BUNDLED_FILE.exec(file)?.[1] ?? []),
  );
  const scripts: Array<[string, string]> = [];
  const doubts: Array<string> = [];
  const marks = new Map<string, 'yes' | 'no' | 'unknown'>(
    files.flatMap((file) => {
      const name = /^node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(file)?.[1];
      return name === undefined ? [] : [[name, 'unknown' as const]];
    }),
  );
  for (const folder of folders) {
    const path = posix.join(folder, 'package.json');
    const manifest = known.has(path) ? readObject(read(path)) : undefined;
    if (known.has(path) && !manifest) {
      doubts.push(`${path} could not be read`);
      continue;
    }
    const found = installScripts(
      asObject(manifest?.scripts),
      INSTALL_SCRIPTS,
      known.has(posix.join(folder, 'binding.gyp')),
    );
    scripts.push(
      ...found.map(([name, command]): [string, string] => [
        `${name} of the bundled ${folder}`,
        command,
      ]),
    );
    const direct = folder.slice('node_modules/'.length);
    if (manifest && folder === `node_modules/${direct}`) {
      marks.set(direct, found.length > 0 ? 'yes' : 'no');
    }
  }
  return { scripts, doubts, marks };
}

function readProjectSettings({
  files,
  leavingLinks,
  manifest,
  read,
}: InstallInput) {
  const doubts: Array<string> = [];
  let changesDependencies = false;
  if (files.includes('.npmrc') || leavingLinks.includes('.npmrc')) {
    const source = files.includes('.npmrc') ? read('.npmrc') : undefined;
    const keys = source === undefined ? undefined : settingNames(source);
    if (keys?.length !== 0) {
      changesDependencies = true;
      doubts.push(
        `npm obeys the .npmrc of the repository when pi installs it. It ${keys ? `sets ${named(keys)}` : 'could not be read'}, which can change what is downloaded and which programs run`,
      );
    }
  }
  const otherManagerFiles = OTHER_MANAGER_FILES.filter(
    (name) => files.includes(name) || leavingLinks.includes(name),
  );
  if (otherManagerFiles.length > 0) {
    doubts.push(
      `${otherManagerFiles.join(', ')} can change what is installed and run code, if "npmCommand" in pi's settings is pnpm, bun or yarn. pi-dev did not read it`,
    );
  }
  if (Object.keys(asObject(manifest.overrides)).length > 0) {
    changesDependencies = true;
    doubts.push(
      'package.json has "overrides", which change what npm installs for the dependencies',
    );
  }
  if (manifest.workspaces !== undefined) {
    doubts.push(
      'package.json has "workspaces", whose install scripts and dependencies were not read',
    );
  }
  return { doubts, changesDependencies };
}

const OTHER_MANAGER_FILES = [
  '.pnpmfile.cjs',
  '.pnpmfile.mjs',
  'pnpm-workspace.yaml',
  'pnpm-lock.yaml',
  'bunfig.toml',
  'bun.lock',
  'bun.lockb',
  '.yarnrc.yml',
  'yarn.lock',
];

const settingNames = (source: string): Array<string> =>
  source
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !/^[#;[]/.test(line))
    .map((line) => (line.split('=')[0] ?? line).trim());

function readLockfile({
  type,
  files,
  leavingLinks,
  manifest,
  read,
}: InstallInput) {
  const answers = new Map<string, DependencyAnswer>();
  const names =
    type === 'git'
      ? ['npm-shrinkwrap.json', 'package-lock.json']
      : ['npm-shrinkwrap.json'];
  const path = names.find(
    (name) => files.includes(name) || leavingLinks.includes(name),
  );
  if (path === undefined) {
    return { doubts: [], answers };
  }
  const lock = files.includes(path) ? readObject(read(path)) : undefined;
  const direct = new Set(dependencyNames(manifest));
  if (!lock) {
    for (const name of direct) {
      answers.set(name, { installScript: 'unknown' });
    }
    return {
      doubts: [`${path} could not be read, and npm follows it`],
      answers,
    };
  }
  const outside: Array<string> = [];
  for (const locked of lockedPackages(lock)) {
    const isKnown = isFromRegistry(locked);
    if (!isKnown) {
      outside.push(locked.key);
    }
    if (locked.isTop && direct.has(locked.key)) {
      const { key, name, version } = locked;
      if (!isKnown) {
        answers.set(key, { installScript: 'unknown' });
      } else if (version !== undefined) {
        answers.set(key, {
          locked: name === key ? version : `npm:${name}@${version}`,
        });
      }
    }
  }
  return {
    doubts:
      outside.length > 0
        ? [
            `${path} takes ${named(outside)} from somewhere other than the public npm registry, so what that code runs is not known`,
          ]
        : [],
    answers,
  };
}

function lockedPackages(lock: JsonObject): Array<LockedPackage> {
  if (isObject(lock.packages)) {
    return Object.entries(lock.packages).flatMap(([path, value]) => {
      const key = path.split(/(?:^|\/)node_modules\//).at(-1);
      const entry = asObject(value);
      if (!path.includes('node_modules/') || !key || entry.inBundle === true) {
        return [];
      }
      return [
        {
          key,
          isTop: path === `node_modules/${key}`,
          name: text(entry.name) ?? key,
          version: text(entry.version),
          resolved: text(entry.resolved),
          isLink: entry.link === true,
        },
      ];
    });
  }
  return lockedTree(asObject(lock.dependencies), true);
}

function lockedTree(
  dependencies: JsonObject,
  isTop: boolean,
): Array<LockedPackage> {
  return Object.entries(dependencies).flatMap(([key, value]) => {
    const entry = asObject(value);
    const stated = text(entry.version);
    const alias = /^npm:(.+)@([^@]+)$/.exec(stated ?? '');
    const own: Array<LockedPackage> =
      entry.bundled === true
        ? []
        : [
            {
              key,
              isTop,
              name: alias?.[1] ?? key,
              version: alias?.[2] ?? stated,
              resolved: text(entry.resolved),
              isLink: false,
            },
          ];
    return [...own, ...lockedTree(asObject(entry.dependencies), false)];
  });
}

function isFromRegistry({
  name,
  version,
  resolved,
  isLink,
}: LockedPackage): boolean {
  if (isLink || !registrySpec({ name, version })) {
    return false;
  }
  const file = `${posix.basename(name)}-${version ?? ''}.tgz`;
  return (
    resolved === undefined || resolved === `${PUBLIC_REGISTRY}${name}/-/${file}`
  );
}

const dependencyNames = (manifest: JsonObject): Array<string> =>
  Object.keys({
    ...asObject(manifest.dependencies),
    ...asObject(manifest.optionalDependencies),
  });

function readObject(source: string | undefined): JsonObject | undefined {
  if (source === undefined) {
    return undefined;
  }
  try {
    const value = parseJson(source);
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

const named = (names: Array<string>): string => {
  const rest = names.length - NAMED;
  return `${names.slice(0, NAMED).join(', ')}${rest > 0 ? ` and ${String(rest)} more` : ''}`;
};

const text = (value: JsonValue | undefined): string | undefined =>
  typeof value === 'string' ? value : undefined;
