import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { readSourceFacts } from './audit/access.ts';
import { readCodeTokens } from './audit/code.ts';
import { cloneRepository } from './audit/git.ts';
import { readInstall } from './audit/install.ts';
import {
  checkIntegrity,
  lookUpDependencies,
  packFromRegistry,
  viewPackage,
  weeklyDownloads,
} from './audit/registry.ts';
import { describeAudit } from './audit/report.ts';
import type { AuditReport, Fact, Published } from './audit/report.ts';
import {
  declaredResources,
  hasExtensionIndex,
  importTarget,
  outsideReason,
  piResources,
} from './audit/resources.ts';
import type { Resources } from './audit/resources.ts';
import { parseAuditSource } from './audit/source.ts';
import type { AuditSource } from './audit/source.ts';
import { checkPatterns, matches, PatternError } from './audit/patterns.ts';
import { clean } from './audit/text.ts';
import { readTree } from './audit/tree.ts';
import type { PackageTree } from './audit/tree.ts';
import type { CommandResult } from './commands.ts';
import { error, warning } from './findings.ts';
import type { Finding } from './findings.ts';
import { asObject, isObject, parseJson } from './json.ts';
import type { JsonObject, JsonValue } from './json.ts';
import { onProcessExit } from './runtime/child-processes.ts';
import { readManifest } from './manifest.ts';
import { unpackArchive } from './package-archive.ts';

const FILE_BYTES = 2 * 1024 * 1024;
const MOST_PLACES = 100_000;
const TOTAL_BYTES = 50 * 1024 * 1024;
const CODE_FILE = /\.([cm]?[jt]s|[jt]sx)$/;
const DECLARATION_FILE = /\.d\.[cm]?ts$/;
const DATA_FILE = /\.json$/;
const NATIVE_FILE = /\.(node|so|dylib|dll|wasm|exe)$/i;
const SCRIPT_FILE = /\.(sh|bash|zsh|fish|py|rb|pl|ps1|cmd|bat)$/i;

interface Fetched {
  directory: string;
  type: AuditSource['type'];
  origin: Array<string>;
  published?: Published;
}

const NOT_LISTED: Record<AuditSource['type'], (path: string) => boolean> = {
  folder: (path) => path === '.git' || posix.basename(path) === 'node_modules',
  git: (path) => path === '.git',
  archive: () => false,
  npm: () => false,
};

interface Refused {
  code: string;
  reason: string;
}

export const AUDIT_FROM_VARIABLE = 'PI_DEV_AUDIT_FROM';

export async function auditInThisProcess(
  cwd: string,
  given: string,
): Promise<CommandResult> {
  const source = parseAuditSource(cwd, given);
  const temporary = realpathSync(mkdtempSync(join(tmpdir(), 'pi-dev-audit-')));
  const remove = (): void => {
    rmSync(temporary, { recursive: true, force: true });
  };
  const forget = onProcessExit(remove);
  try {
    return await auditIn(temporary, source);
  } finally {
    forget();
    remove();
  }
}

async function auditIn(
  temporary: string,
  source: AuditSource,
): Promise<CommandResult> {
  const label = sourceLabel(source);
  const heading = `Audit of ${label}. Nothing from the package was installed or run.`;
  const at = (path: string): string =>
    source.type === 'folder' ? join(source.path, path) : `${label}/${path}`;
  const fetched = await fetchSource(source, temporary);
  if ('reason' in fetched) {
    return {
      heading,
      findings: [error(fetched.code, label, fetched.reason)],
      text: 'The package was not analyzed.',
    };
  }
  const analyzed = await analyze(fetched, temporary, at).catch(
    (error_: unknown) => {
      if (error_ instanceof PatternError) {
        return error_;
      }
      throw error_;
    },
  );
  if (analyzed instanceof PatternError) {
    return {
      heading,
      findings: [
        error(
          'audit-costly-patterns',
          at('package.json'),
          `${analyzed.message}; do not install it`,
        ),
      ],
      text: 'The package was not analyzed.',
    };
  }
  const { report, findings } = analyzed;
  return {
    heading,
    findings: findings.length > 0 ? findings : undefined,
    text: describeAudit(report),
  };
}

function sourceLabel(source: AuditSource): string {
  if (source.type === 'npm') {
    const version = source.version === undefined ? '' : `@${source.version}`;
    return clean(`npm:${source.name}${version}`);
  }
  if (source.type === 'git') {
    const ref = source.ref === undefined ? '' : `@${source.ref}`;
    return clean(`${source.url.replace(/\?.*/, '')}${ref}`, 300);
  }
  return clean(source.path, 300);
}

async function fetchSource(
  source: AuditSource,
  temporary: string,
): Promise<Fetched | Refused> {
  const checkout = join(temporary, 'package');
  const { type } = source;
  switch (source.type) {
    case 'folder':
      return { type, directory: source.path, origin: [] };
    case 'git': {
      const commit = await cloneRepository(source, checkout);
      return { type, directory: checkout, origin: [`Commit: ${commit}`] };
    }
    case 'archive':
      return unpacked(type, source.path, checkout, []);
    case 'npm': {
      const version = await viewPackage(source, temporary);
      const archive = join(temporary, 'archive');
      mkdirSync(archive);
      const tarball = await packFromRegistry(version, archive);
      const integrity = tarball ? checkIntegrity(tarball, version) : 'mismatch';
      if (!tarball || integrity === 'mismatch') {
        return {
          code: 'audit-integrity-mismatch',
          reason:
            'the downloaded archive does not match the integrity the registry states for it, so it may have been changed on the way; do not install it',
        };
      }
      const published = {
        version,
        weeklyDownloads: await weeklyDownloads(version),
      };
      const origin = [
        integrity === 'match'
          ? 'Integrity: the archive matches the registry'
          : 'Integrity: the registry states no checksum, so the archive was not verified',
      ];
      const result = await unpacked(type, tarball, checkout, origin);
      return 'reason' in result ? result : { ...result, published };
    }
  }
}

async function unpacked(
  type: AuditSource['type'],
  tarball: string,
  destination: string,
  origin: Array<string>,
): Promise<Fetched | Refused> {
  mkdirSync(destination);
  try {
    await unpackArchive(tarball, destination);
  } catch (error_) {
    if (!(error_ instanceof Error)) {
      throw error_;
    }
    return {
      code: 'audit-unreadable-archive',
      reason: `the archive cannot be unpacked safely, so do not install it: ${clean(error_.message, 400)}`,
    };
  }
  return { type, directory: destination, origin };
}

async function analyze(
  { directory, type, origin, published }: Fetched,
  temporary: string,
  at: (path: string) => string,
): Promise<{ report: AuditReport; findings: Array<Finding> }> {
  const isSkipped = NOT_LISTED[type];
  const own = readTree(directory, isSkipped);
  const manifest = own.files.includes('package.json')
    ? readManifest(own.root)
    : undefined;
  checkPatterns(Object.values(declaredResources(manifest)).flat());
  const linked = Object.values(declaredResources(manifest))
    .flat()
    .map((entry) => posix.normalize(entry))
    .filter((entry) => {
      const parts = entry.split('/');
      return (
        parts[0] !== '..' &&
        parts.some((part) => ['node_modules', '.git'].includes(part))
      );
    })
    .map((entry) => entry.split(/\/[^/]*[*?{[]/)[0] ?? entry);
  const tree =
    type === 'folder' && linked.length > 0
      ? readTree(directory, isSkipped, linked)
      : own;
  const packageJson = readPackageJson(tree);
  const json = packageJson.value;
  const install = readInstall({
    type,
    files: tree.files,
    leavingLinks: tree.leavingLinks,
    manifest: json,
    read: (path) => readSmallFile(join(tree.root, path)),
  });
  const { resources, missing, missingNested } = piResources(
    manifest,
    tree.files,
    (folder) => nestedExtensions(tree, folder),
  );
  const whyNotRead = (entry: string): string | undefined =>
    whyEntryIsNotRead(entry, {
      tree,
      type,
      hasInstallScripts: install.scripts.length > 0,
    });
  const unread = [...missing, ...missingNested].flatMap((entry) => {
    const why = whyNotRead(entry);
    return why === undefined ? [] : [{ entry, why }];
  });
  const packaged = new Map(
    stringEntries({
      ...asObject(json.dependencies),
      ...asObject(json.optionalDependencies),
    }),
  );
  const partlyRead = Object.values(declaredResources(manifest))
    .flat()
    .filter(
      (entry) =>
        packaged.size > 0 &&
        reachesDependencies(entry) &&
        !unread.some((other) => other.entry === entry),
    );
  if (
    type === 'folder' &&
    Object.keys(declaredResources(manifest)).length === 0 &&
    Object.values(resources).flat().length === 0 &&
    hasExtensionIndex(tree.files)
  ) {
    resources.extensions.push(
      tree.files.includes('index.ts') ? 'index.ts' : 'index.js',
    );
  }
  const code = readCode(tree, resources, whyNotRead);
  const onlyListed = (published?.version.dependencies ?? []).filter(
    ([name, range]) => packaged.get(name) !== range,
  );
  const dependencies = await lookUpDependencies(
    [...new Map([...packaged, ...onlyListed])],
    temporary,
    install.answers,
  );
  return {
    report: {
      name: text(json.name),
      version: text(json.version),
      license: published?.version.license ?? text(json.license),
      origin: [
        ...origin,
        ...(onlyListed.length > 0
          ? [
              `The registry lists dependencies that package.json does not, and npm installs what the registry lists: ${onlyListed.map(([name, range]) => `${name} ${range}`).join(', ')}`,
            ]
          : []),
      ],
      published,
      installScripts: install.scripts,
      installDoubts: [
        ...install.doubts,
        ...(tree.isCut ? ['not all files were read'] : []),
      ],
      dependencies,
      resources,
      unread: unread.map(({ entry }) => entry),
      ...code,
      notes: [
        ...(tree.isCut
          ? ['The package has too many files, so not all of them were read.']
          : []),
        ...(type === 'folder' && existsSync(join(directory, 'node_modules'))
          ? [
              'node_modules was not read, apart from paths in it that the "pi" field spells out: it holds installed dependencies.',
            ]
          : []),
      ],
    },
    findings: [
      ...(packageJson.isInvalid
        ? [
            error(
              'audit-invalid-package-json',
              at('package.json'),
              'package.json is not a JSON object, so npm cannot install the package and pi cannot load it; the author has to fix it',
            ),
          ]
        : []),
      ...missing
        .filter((entry) => whyNotRead(entry) === undefined)
        .map((entry) =>
          warning(
            'audit-missing-resource',
            at('package.json'),
            `the "pi" field names ${clean(entry)}, which is not in the package, so pi skips it`,
          ),
        ),
      ...unread.map(({ entry, why }) =>
        warning(
          'audit-unread-resource',
          at('package.json'),
          `package.json names ${clean(entry)}, which ${why}; it was not read, so this report does not cover it`,
        ),
      ),
      ...partlyRead.map((entry) =>
        warning(
          'audit-unread-resource',
          at('package.json'),
          `the "pi" field names ${clean(entry)}, which may also match a dependency; those files were not read, so this report does not cover them`,
        ),
      ),
      ...(Object.values(resources).flat().length === 0 && unread.length === 0
        ? [
            error(
              'audit-nothing-to-load',
              at('package.json'),
              'pi finds no extension, skill, prompt or theme in it, so installing it adds nothing; it needs those folders or a "pi" field that names its files',
            ),
          ]
        : []),
    ],
  };
}

function readSmallFile(path: string): string | undefined {
  return statSync(path).size > FILE_BYTES
    ? undefined
    : readFileSync(path, 'utf8');
}

function readPackageJson({ root, files }: PackageTree): {
  value: JsonObject;
  isInvalid: boolean;
} {
  if (!files.includes('package.json')) {
    return { value: {}, isInvalid: false };
  }
  try {
    const value = parseJson(readFileSync(join(root, 'package.json'), 'utf8'));
    return { value: asObject(value), isInvalid: !isObject(value) };
  } catch {
    return { value: {}, isInvalid: true };
  }
}

function nestedExtensions(
  { root, files }: PackageTree,
  folder: string,
): Array<string> {
  if (!files.includes(posix.join(folder, 'package.json'))) {
    return [];
  }
  const manifest = readManifest(join(root, folder));
  return declaredResources(manifest).extensions ?? [];
}

function whyEntryIsNotRead(
  entry: string,
  {
    tree,
    type,
    hasInstallScripts,
  }: {
    tree: PackageTree;
    type: AuditSource['type'];
    hasInstallScripts: boolean;
  },
): string | undefined {
  const path = posix.normalize(entry);
  const segments = path.split('/');
  const outside = outsideReason(path);
  if (outside !== undefined) {
    return outside;
  }
  if (type === 'git' && segments[0] === '.git') {
    return 'is in the folder that git writes itself';
  }
  if (reachesDependencies(path)) {
    return 'may match a dependency';
  }
  const stats = statsOf(join(tree.root, path));
  if (
    (stats && !stats.isDirectory()) ||
    tree.leavingLinks.some((link) => link.startsWith(`${path}/`))
  ) {
    return 'is there under another spelling or behind a link';
  }
  return hasInstallScripts
    ? 'is not in the package, but an install script may create it'
    : undefined;
}

const reachesDependencies = (entry: string): boolean =>
  !/^[!+-]/.test(entry) &&
  entry
    .split('/')
    .some((part) => /[*?]/.test(part) && matches('node_modules', part));

function statsOf(path: string) {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
}

type CodeReport = Pick<AuditReport, 'tools' | 'commands' | 'facts' | 'hosts'>;

function readCode(
  { root, files, leavingLinks }: PackageTree,
  { extensions }: Resources,
  whyNotRead: (path: string) => string | undefined,
): CodeReport {
  const found: CodeReport = {
    tools: [],
    commands: [],
    hosts: [],
    facts: [
      ...leavingLinks.map((file): Fact => ({
        group: 'hard to read',
        file,
        what: 'is a symlink that leaves the package; it was not read',
      })),
      ...files.flatMap(fileFacts),
    ],
  };
  const loaded = new Set(extensions);
  const known = new Set(files);
  const toRead = new Set(
    files.filter(
      (file) =>
        loaded.has(file) ||
        (CODE_FILE.test(file) && !DECLARATION_FILE.test(file)),
    ),
  );
  let total = 0;
  for (const file of toRead) {
    const { size } = statSync(join(root, file));
    total += size;
    if (size > FILE_BYTES || total > TOTAL_BYTES) {
      found.facts.push({
        group: 'hard to read',
        file,
        what: 'is too big and was not read',
      });
      continue;
    }
    if (found.facts.length + found.hosts.length > MOST_PLACES) {
      found.facts.push({
        group: 'hard to read',
        file,
        what: 'and the files after it were not read, because the ones before have too many places to list',
      });
      break;
    }
    const source = readFileSync(join(root, file), 'utf8');
    const facts = readSourceFacts(source);
    for (const tool of facts.tools) {
      found.tools.push(tool);
    }
    for (const command of facts.commands) {
      found.commands.push(command);
    }
    for (const access of facts.access) {
      found.facts.push({ ...access, file });
    }
    for (const host of facts.hosts) {
      found.hosts.push({ ...host, file });
    }
    for (const { module, line } of readCodeTokens(source).imports()) {
      const target = importTarget(file, module, known);
      if (!target) {
        continue;
      }
      for (const path of target.files) {
        if (!DATA_FILE.test(path) && !NATIVE_FILE.test(path)) {
          toRead.add(path);
        }
      }
      if (target.files.length > 0) {
        continue;
      }
      const why = known.has(posix.join(target.path, 'package.json'))
        ? 'a folder whose package.json chooses the file; it was not followed'
        : whyNotRead(target.path) && 'which was not read';
      if (why !== undefined) {
        found.facts.push({
          group: 'hard to read',
          file,
          line,
          what: `imports ${module}, ${why}`,
        });
      }
    }
  }
  return found;
}

function fileFacts(file: string): Array<Fact> {
  if (NATIVE_FILE.test(file)) {
    return [{ group: 'can run programs', file, what: 'is compiled code' }];
  }
  return SCRIPT_FILE.test(file)
    ? [{ group: 'can run programs', file, what: 'is a script that can be run' }]
    : [];
}

const stringEntries = (object: JsonObject): Array<[string, string]> =>
  Object.entries(object).flatMap(([name, value]) =>
    typeof value === 'string' ? [[name, value] satisfies [string, string]] : [],
  );

const text = (value: JsonValue | undefined): string | undefined =>
  typeof value === 'string' ? value : undefined;
