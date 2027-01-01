import { execFile } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { Type } from 'typebox';
import { Value } from 'typebox/value';
import { error, warning } from '../findings.ts';
import type { Finding } from '../findings.ts';
import { readHostSupport } from '../host-support.ts';
import { ancestors } from '../paths.ts';
import { onProcessExit } from './child-processes.ts';
import type { PiTypes } from './pi-types.ts';

const run = promisify(execFile);

const TIMEOUT_MS = 60_000;

const TscFailure = Type.Object({
  code: Type.Number(),
  stdout: Type.String(),
  stderr: Type.String(),
});

const MISSING_MEMBER =
  /^TS(?:2339|2551): Property '(?<member>\w+)' does not exist on type '(?<type>\w+)'\./;

type Compile = (files: Array<string>) => Promise<Array<Finding>>;

interface MissingMember {
  finding: Finding;
  member: string;
  type: string;
}

export async function typeCheck(
  files: Array<string>,
  types: PiTypes,
  packageDir: string,
  signal?: AbortSignal,
): Promise<Array<Finding>> {
  const configDir = realpathSync(mkdtempSync(join(tmpdir(), 'pi-dev-types-')));
  const remove = (): void => {
    rmSync(configDir, { recursive: true, force: true });
  };
  const forget = onProcessExit(remove);
  try {
    const compile: Compile = (sources) =>
      diagnose(sources, types, configDir, signal);
    const running = readHostSupport(packageDir);
    const typed = readHostSupport(types.piDir);
    const isNewer = ({ type, member }: MissingMember): boolean =>
      running.documents(type, member) && !typed.documents(type, member);
    return await acceptNewerMembers(files, compile, isNewer, configDir);
  } finally {
    forget();
    remove();
  }
}

async function diagnose(
  files: Array<string>,
  types: PiTypes,
  configDir: string,
  signal: AbortSignal | undefined,
): Promise<Array<Finding>> {
  const config = join(configDir, 'tsconfig.json');
  writeFileSync(
    config,
    JSON.stringify({
      compilerOptions: compilerOptions(types),
      files: files.map((file) => resolve(file)),
    }),
  );
  const [command, ...args] = compiler(types.typescriptDir);
  const output = await run(
    command,
    [...args, '-p', config, '--pretty', 'false'],
    {
      cwd: configDir,
      maxBuffer: 16 * 1024 * 1024,
      timeout: TIMEOUT_MS,
      signal,
    },
  ).then(
    () => '',
    (error_: unknown) => {
      if (Value.Check(TscFailure, error_)) {
        return error_.stdout || error_.stderr;
      }
      throw error_;
    },
  );
  return parseDiagnostics(output, configDir);
}

async function acceptNewerMembers(
  files: Array<string>,
  compile: Compile,
  isNewer: (missing: MissingMember) => boolean,
  configDir: string,
): Promise<Array<Finding>> {
  const findings = await compile(files);
  const documented = findings.flatMap(missingMember).filter(isNewer);
  if (documented.length === 0) {
    return findings;
  }
  const augmentation = join(configDir, 'documented.ts');
  writeFileSync(augmentation, declarations(documented));
  const remaining = await compile([...files, augmentation]);
  if (remaining.some(({ code }) => code === 'type-check-failed')) {
    return findings;
  }
  return findings.flatMap((finding) => {
    if (remaining.some((other) => isSame(other, finding))) {
      return [finding];
    }
    const newer = documented.find((candidate) => candidate.finding === finding);
    return newer
      ? [
          warning(
            'type-newer-than-types',
            finding.file,
            `${finding.message} The running pi documents .${newer.member}, but its type files do not declare it, so this use is not type-checked. Keep it, and allow for other pi versions that lack it`,
            { line: finding.line },
          ),
        ]
      : [];
  });
}

const isSame = (one: Finding, other: Finding): boolean =>
  one.file === other.file &&
  one.line === other.line &&
  one.message === other.message;

function missingMember(finding: Finding): Array<MissingMember> {
  const { member, type } = MISSING_MEMBER.exec(finding.message)?.groups ?? {};
  return member && type ? [{ finding, member, type }] : [];
}

const NEWER_MEMBER = `type Loose = ((...args: any[]) => any) | { [key: string]: Loose } | string | number | boolean | null | undefined;
export interface NewerMember { (...args: Loose[]): any; (...args: any[]): any; [key: string]: any }
`;

function declarations(members: Array<MissingMember>): string {
  const lines = new Set(
    members.map(
      ({ member, type }) => `  interface ${type} { ${member}: NewerMember }`,
    ),
  );
  return `${NEWER_MEMBER}declare module '@earendil-works/pi-coding-agent' {\n${[...lines].join('\n')}\n}\n`;
}

function compiler(
  typescriptDir: string,
): [command: string, ...args: Array<string>] {
  const native = join(
    '@typescript',
    `typescript-${process.platform}-${process.arch}`,
    'lib',
    process.platform === 'win32' ? 'tsc.exe' : 'tsc',
  );
  const found = ancestors(realpathSync(typescriptDir))
    .map((dir) => join(dir, 'node_modules', native))
    .find((path) => existsSync(path));
  return found ? [found] : ['node', join(typescriptDir, 'bin', 'tsc')];
}

type PathMapping = [name: string, files: Array<string>];

function compilerOptions({ piDir, typeRoot }: PiTypes) {
  const dist = join(piDir, 'dist');
  const dependency = (name: string, file: string): string =>
    join(dependencyDir(piDir, name), file);
  const typebox = (file: string): string =>
    dependency('typebox', join('build', file));
  const scopes = ['@earendil-works', '@mariozechner'];
  const typeboxNames = ['typebox', '@sinclair/typebox'];
  return {
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    target: 'es2023',
    module: 'esnext',
    moduleResolution: 'bundler',
    allowImportingTsExtensions: true,
    resolveJsonModule: true,
    types: ['node'],
    typeRoots: [typeRoot],
    paths: Object.fromEntries<Array<string>>([
      ...scopes.flatMap((scope): Array<PathMapping> => [
        [`${scope}/pi-coding-agent`, [join(dist, 'index.d.ts')]],
        [
          `${scope}/pi-agent-core`,
          [dependency('@earendil-works/pi-agent-core', 'dist/index.d.ts')],
        ],
        [
          `${scope}/pi-tui`,
          [dependency('@earendil-works/pi-tui', 'dist/index.d.ts')],
        ],
        [
          `${scope}/pi-ai`,
          [join(dist, 'core', 'extensions', 'pi-ai-extension-view.d.ts')],
        ],
        [
          `${scope}/pi-ai/*`,
          [dependency('@earendil-works/pi-ai', 'dist/*.d.ts')],
        ],
      ]),
      ...typeboxNames.flatMap((name): Array<PathMapping> => [
        [name, [typebox('index.d.mts')]],
        [`${name}/compile`, [typebox('compile/index.d.mts')]],
        [`${name}/value`, [typebox('value/index.d.mts')]],
      ]),
    ]),
  };
}

function dependencyDir(from: string, name: string): string {
  const found = ancestors(from)
    .map((dir) => join(dir, 'node_modules', name))
    .find((dir) => existsSync(dir));
  if (!found) {
    throw new Error(`${from} has no dependency ${name}`);
  }
  return found;
}

function parseDiagnostics(output: string, configDir: string): Array<Finding> {
  const diagnostics = [
    ...output.matchAll(
      /^(?<file>\S.*?)\((?<line>\d+),\d+\): error (?<message>TS\d+: .*(?:\n\s+.*)*)/gm,
    ),
  ].map(({ groups: { file = '', line = '', message = '' } = {} }) =>
    error('type-error', resolve(configDir, file), message, {
      line: Number(line),
    }),
  );
  if (diagnostics.length === 0 && output.trim()) {
    return [error('type-check-failed', 'tsc', output.trim().slice(0, 1000))];
  }
  return diagnostics.filter(({ file }) => !file.includes('/node_modules/'));
}
