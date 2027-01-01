import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import {
  basename,
  dirname,
  join,
  matchesGlob,
  posix,
  relative,
  resolve,
  sep,
} from 'node:path';
import { checkRoots } from './checks/index.ts';
import { checkPackage } from './checks/package.ts';
import {
  checkContext,
  describeLoaded,
  entriesOf,
  UsageError,
} from './commands.ts';
import type { CommandResult, Workbench } from './commands.ts';
import { error, warning } from './findings.ts';
import type { Finding } from './findings.ts';
import { asObject, isObject, parseJson } from './json.ts';
import type { JsonValue } from './json.ts';
import { readManifest } from './manifest.ts';
import {
  lastLines,
  PackError,
  packPackage,
  runTool,
  skipsScripts,
  unpackArchive,
} from './package-archive.ts';
import { isWithin, resolveUserPath } from './paths.ts';
import { extensionEntries, listPiFiles } from './pi-files.ts';
import type { PiRoot } from './pi-files.ts';
import { onProcessExit } from './runtime/child-processes.ts';
import { loadCheck } from './runtime/load-check.ts';

const SECRET_FILE =
  /^(\.env(\.(?!.*(example|sample|template|dist)$).+)?|\.netrc|\.pypirc|auth\.json|credentials(\.json)?|id_(rsa|dsa|ecdsa|ed25519))$/;
const KEY_FILE = /\.(pem|key)$/;
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;
const TEST_FOLDERS = new Set(['test', 'tests', '__tests__']);
const LOCAL_FOLDERS = new Set(['.pi', '.claude', '.vscode', '.idea']);
const LOCAL_FILE = /\.local\.(json|md|toml|ya?ml)$/;
const PACK_SCRIPTS = ['prepack', 'prepare', 'prepublishOnly'];
const AUTHOR_ONLY_FIELDS = new Set([
  'devDependencies',
  'devEngines',
  'workspaces',
]);

interface ReleaseManifest {
  name: string;
  version: string | undefined;
  hasLicense: boolean;
  bins: Array<string>;
  isPrivate: boolean;
  changelogPath: string;
  exclusions: Array<string>;
  packScripts: Array<string>;
}

interface PackedCopy {
  dir: string;
  files: Array<string>;
}

export async function release(
  bench: Workbench,
  args: Array<string>,
): Promise<CommandResult> {
  const dir = packageFolder(bench.cwd, args);
  if (bench.askToRun && !(await bench.askToRun(dir))) {
    throw new UsageError(
      `A release check runs the package's prepack and prepare scripts and the code of its extensions, and the user has not allowed that for ${dir}. They can with /trust, or run pi-dev release in a terminal.`,
    );
  }
  const manifest = readReleaseManifest(dir);
  if (!manifest) {
    return {
      findings: checkPackage(packageFile(dir)),
      text: 'Nothing was packed.',
    };
  }
  const temporary = realpathSync(
    mkdtempSync(join(tmpdir(), 'pi-dev-release-')),
  );
  const remove = (): void => {
    rmSync(temporary, { recursive: true, force: true });
  };
  const forget = onProcessExit(remove);
  try {
    return await releaseIn(temporary, bench, dir, manifest);
  } finally {
    forget();
    remove();
  }
}

async function releaseIn(
  temporary: string,
  bench: Workbench,
  dir: string,
  manifest: ReleaseManifest,
): Promise<CommandResult> {
  const { copy, findings: packFindings } =
    manifest.version === undefined
      ? { copy: undefined, findings: [] }
      : await pack(dir, temporary);
  const sourceFindings = await checkRoots([rootOf(dir)], checkContext(bench));
  const findings = [
    ...(bench.failedDownload ? [bench.failedDownload] : []),
    ...sourceFindings.filter(
      ({ code }) => !copy || code !== 'package-missing-path',
    ),
    ...manifestFindings(dir, manifest),
    ...packFindings,
  ];
  if (!copy) {
    return { findings, text: 'Nothing was packed.' };
  }
  findings.push(
    ...(await scriptFindings(dir, manifest)),
    ...archiveFindings(dir, copy, manifest),
    ...checkPackage(packageFile(copy.dir))
      .filter(({ code }) => code === 'package-missing-path')
      .map(inPackedCopy(dir, copy.dir)),
  );
  const loaded = await installAndLoad(bench, dir, copy.dir);
  return {
    findings: [...findings, ...loaded.findings],
    text: [
      `Packed ${manifest.name}@${String(manifest.version)}: ${String(copy.files.length)} files.`,
      loaded.text,
      'Nothing was published.',
    ]
      .filter(Boolean)
      .join('\n'),
  };
}

async function pack(
  dir: string,
  temporary: string,
): Promise<{ copy: PackedCopy | undefined; findings: Array<Finding> }> {
  const archive = join(temporary, 'archive');
  const unpacked = join(temporary, 'package');
  mkdirSync(archive);
  mkdirSync(unpacked);
  try {
    const { tarball, refusedDevEngines } = await packPackage(dir, archive);
    return {
      copy: { dir: unpacked, files: await unpackArchive(tarball, unpacked) },
      findings: refusedDevEngines
        ? [
            warning(
              'release-dev-engines',
              join(dir, 'package.json'),
              'npm refuses to pack or publish this package, because devEngines names another package manager; publish with that one, or set its "onFail" to "warn"',
            ),
          ]
        : [],
    };
  } catch (error_) {
    if (!(error_ instanceof PackError)) {
      throw error_;
    }
    return {
      copy: undefined,
      findings: [
        error(
          'release-pack-failed',
          join(dir, 'package.json'),
          `npm pack failed, so the package cannot be published; fix what npm reports:\n${error_.message}`,
        ),
      ],
    };
  }
}

async function installAndLoad(
  { pi, signal }: Workbench,
  dir: string,
  copy: string,
): Promise<{ findings: Array<Finding>; text?: string }> {
  const path = join(copy, 'package.json');
  const manifest = asObject(parseJson(readFileSync(path, 'utf8')));
  writeFileSync(
    path,
    JSON.stringify(
      Object.fromEntries(
        Object.entries(manifest).filter(
          ([key]) => !AUTHOR_ONLY_FIELDS.has(key),
        ),
      ),
    ),
  );
  const run = await runTool(
    'npm',
    [
      'install',
      '--omit=dev',
      '--legacy-peer-deps',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--no-update-notifier',
      '--dry-run=false',
    ],
    copy,
  );
  if (!run.ok) {
    return {
      findings: [
        error(
          'release-install-failed',
          join(dir, 'package.json'),
          `npm cannot install the packed package, so pi install would fail; fix the dependencies npm reports:\n${lastLines(run)}`,
        ),
      ],
    };
  }
  const entries = extensionsPiLoads(copy);
  if (entries.length === 0) {
    return { findings: [], text: 'No extensions to load.' };
  }
  const report = await loadCheck(entries, pi.launcher, { signal });
  return report.findings.length > 0
    ? { findings: report.findings.map(inPackedCopy(dir, copy)) }
    : { findings: [], text: describeLoaded(entries, report) };
}

async function scriptFindings(
  dir: string,
  { packScripts }: ReleaseManifest,
): Promise<Array<Finding>> {
  return packScripts.length > 0 && (await skipsScripts(dir))
    ? [
        warning(
          'release-scripts-off',
          join(dir, 'package.json'),
          `your npm configuration has ignore-scripts on, so npm pack and npm publish skip ${packScripts.join(', ')}; run them yourself before you publish`,
        ),
      ]
    : [];
}

function manifestFindings(
  dir: string,
  { version, bins, isPrivate, changelogPath }: ReleaseManifest,
): Array<Finding> {
  const path = join(dir, 'package.json');
  return [
    ...(version === undefined
      ? [
          error(
            'release-no-version',
            path,
            'no "version", so npm cannot pack it and pi cannot tell releases apart; add one such as "0.1.0"',
          ),
        ]
      : changelogFindings(dir, version, changelogPath)),
    ...bins
      .filter((bin) => /\.([cm]?ts|tsx)$/.test(bin))
      .map((bin) =>
        error(
          'release-typescript-bin',
          path,
          `"bin" points to ${bin}, and Node.js does not run TypeScript from node_modules; point it at built JavaScript`,
        ),
      ),
    ...(isPrivate
      ? [
          warning(
            'release-private',
            path,
            '"private": true, so npm refuses to publish it; remove it to publish to npm, or share the package through git',
          ),
        ]
      : []),
  ];
}

function changelogFindings(
  dir: string,
  version: string,
  changelogPath: string,
): Array<Finding> {
  const path = resolve(dir, changelogPath);
  if (!changelogPath || !existsSync(path)) {
    return [];
  }
  const released = /^\d+\.\d+\.\d+/.exec(version)?.[0];
  const headings = readFileSync(path, 'utf8').matchAll(
    /^## +\[?(\d+\.\d+\.\d+)/gm,
  );
  return [...headings].some(([, heading]) => heading === released)
    ? []
    : [
        warning(
          'release-no-changelog-entry',
          path,
          `no heading for ${version}, so pi has nothing to show users after the update; add "## [${version}]"`,
        ),
      ];
}

function archiveFindings(
  dir: string,
  copy: PackedCopy,
  { hasLicense, exclusions, bins }: ReleaseManifest,
): Array<Finding> {
  const packed = new Set(copy.files);
  const resources = resourcesPiLoads(dir, exclusions);
  const skills = copy.files
    .filter((file) => basename(file) === 'SKILL.md')
    .map((file) => dirname(file));
  const isContent = (file: string) =>
    resources.includes(file) ||
    skills.some((skill) => skill === '.' || file.startsWith(`${skill}/`));
  const inRoot = (name: RegExp) => copy.files.some((file) => name.test(file));
  const packageJson = join(dir, 'package.json');
  return [
    ...bins
      .filter((bin) => !packed.has(posix.normalize(bin)))
      .map((bin) =>
        error(
          'release-missing-bin',
          packageJson,
          `"bin" points to ${bin}, which is not in the npm archive, so the command does not work once installed; build it first and add it to "files"`,
        ),
      ),
    ...resources
      .filter((resource) => !packed.has(resource))
      .map((resource) =>
        error(
          'release-missing-resource',
          join(dir, resource),
          'pi loads it from this folder, but it is not in the npm archive, so installed users do not get it; add it to "files" or take it out of .npmignore',
        ),
      ),
    ...copy.files
      .filter((file) => !file.split('/').includes('node_modules'))
      .flatMap((file) => unwantedFile(dir, copy.dir, file, isContent(file))),
    ...(inRoot(/^readme(\.[^/]*)?$/i)
      ? []
      : [
          warning(
            'release-no-readme',
            packageJson,
            'no README, so users of the pi gallery and npm cannot tell what the package does; add README.md',
          ),
        ]),
    ...(hasLicense || inRoot(/^(licen[cs]e|copying)(\.[^/]*)?$/i)
      ? []
      : [
          warning(
            'release-no-license',
            packageJson,
            'no license, so others may not use it; add "license" to package.json or a LICENSE file',
          ),
        ]),
  ];
}

function unwantedFile(
  dir: string,
  copy: string,
  file: string,
  isContent: boolean,
): Array<Finding> {
  const name = basename(file);
  const folders = file.split('/').slice(0, -1);
  const source = join(dir, file);
  if (
    SECRET_FILE.test(name) ||
    (KEY_FILE.test(name) &&
      PRIVATE_KEY.test(readFileSync(join(copy, file), 'utf8')))
  ) {
    return [
      error(
        'release-secret',
        source,
        'a secret or credentials file is in the npm archive, and publishing makes it public; leave it out with "files" or .npmignore',
      ),
    ];
  }
  if (isContent) {
    return [];
  }
  if (
    folders.some((folder) => LOCAL_FOLDERS.has(folder)) ||
    LOCAL_FILE.test(name)
  ) {
    return [
      warning(
        'release-local-config',
        source,
        'local config is in the npm archive, and pi users do not need it; leave it out with "files" or .npmignore',
      ),
    ];
  }
  return TEST_FILE.test(name) ||
    folders.some((folder) => TEST_FOLDERS.has(folder))
    ? [
        warning(
          'release-test-file',
          source,
          'a test is in the npm archive, and pi users do not need it; leave it out with "files" or .npmignore',
        ),
      ]
    : [];
}

function resourcesPiLoads(
  dir: string,
  exclusions: Array<string>,
): Array<string> {
  const others = listPiFiles(rootOf(dir)).flatMap(({ kind, path }) =>
    kind === 'extension' || kind === 'package' ? [] : [path],
  );
  return [...extensionsPiLoads(dir), ...others].flatMap((resource) => {
    const path = relative(dir, resource).split(sep).join('/');
    const isLeftOut =
      TEST_FILE.test(path) ||
      exclusions.some(
        (pattern) =>
          matchesGlob(path, pattern) || matchesGlob(basename(path), pattern),
      );
    return isLeftOut ? [] : [path];
  });
}

function extensionsPiLoads(dir: string): Array<string> {
  const root = rootOf(dir);
  return readManifest(dir)?.resources.extensions
    ? extensionEntries({ ...packageFile(dir), kind: 'extension' })
    : entriesOf(listPiFiles(root).filter(({ kind }) => kind === 'extension'));
}

const rootOf = (dir: string): PiRoot => ({ scope: 'package', dir });

const packageFile = (dir: string) => ({
  kind: 'package' as const,
  path: join(dir, 'package.json'),
  root: rootOf(dir),
});

const inPackedCopy =
  (dir: string, copy: string) =>
  (finding: Finding): Finding => ({
    ...finding,
    file: isWithin(copy, finding.file)
      ? join(dir, relative(copy, finding.file))
      : join(dir, 'package.json'),
    message: `in the packed copy: ${finding.message.replaceAll(copy, dir)}`,
  });

function packageFolder(cwd: string, args: Array<string>): string {
  const [given = '.', ...rest] = args;
  if (rest.length > 0) {
    throw new UsageError('release takes one folder');
  }
  const dir = resolveUserPath(cwd, given);
  if (!existsSync(join(dir, 'package.json'))) {
    throw new UsageError(`${given} has no package.json`);
  }
  return realpathSync(dir);
}

function readReleaseManifest(dir: string): ReleaseManifest | undefined {
  const manifest = readManifest(dir);
  if (!manifest) {
    return undefined;
  }
  const { name, version, license, bin, pi, scripts } = asObject(
    parseJson(readFileSync(join(dir, 'package.json'), 'utf8')),
  );
  const { changelogPath } = asObject(pi);
  return {
    name: text(name) ?? basename(dir),
    version: text(version),
    hasLicense: text(license) !== undefined,
    bins: (isObject(bin) ? Object.values(bin) : [bin]).flatMap(
      (path) => text(path) ?? [],
    ),
    isPrivate: manifest.isPrivate,
    changelogPath: text(changelogPath) ?? 'CHANGELOG.md',
    exclusions: Object.values(manifest.resources)
      .flat()
      .filter((entry) => /^[!-]/.test(entry))
      .map((entry) => entry.slice(1).replace(/^\.\//, '')),
    packScripts: PACK_SCRIPTS.filter((script) => script in asObject(scripts)),
  };
}

const text = (value: JsonValue | undefined): string | undefined =>
  typeof value === 'string' ? value : undefined;
