import { execFile } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ancestors } from '../paths.ts';
import { onProcessExit } from './child-processes.ts';
import { readVersion } from './read-version.ts';

const run = promisify(execFile);

const PI_PACKAGE = '@earendil-works/pi-coding-agent';
const TYPESCRIPT = 'typescript@7.0.2';
const NODE_TYPES = '@types/node@24.19.5';
const INSTALL_TIMEOUT_MS = 180_000;

export interface PiTypes {
  piDir: string;
  typescriptDir: string;
  typeRoot: string;
}

export function cacheDir(): string {
  return (
    process.env.PI_DEV_CACHE_DIR ??
    join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'pi-dev')
  );
}

export function findPiTypes(version: string, cwd: string): PiTypes | undefined {
  const nodeModules = (name: string): string | undefined =>
    ancestors(cwd)
      .map((dir) => join(dir, 'node_modules', name))
      .find((dir) => existsSync(dir));
  const piDir = nodeModules(PI_PACKAGE);
  const typescriptDir = nodeModules('typescript');
  const typeRoot = nodeModules('@types');
  if (
    piDir &&
    typescriptDir &&
    typeRoot &&
    existsSync(join(typeRoot, 'node')) &&
    readVersion(piDir) === version &&
    isSupportedTypeScript(typescriptDir)
  ) {
    return { piDir: realpathSync(piDir), typescriptDir, typeRoot };
  }
  return findDownload(version);
}

function isSupportedTypeScript(typescriptDir: string): boolean {
  return Number.parseInt(readVersion(typescriptDir) ?? '', 10) >= 5;
}

export async function downloadPiTypes(version: string): Promise<PiTypes> {
  const cache = cacheDir();
  mkdirSync(cache, { recursive: true });
  const partial = mkdtempSync(join(cache, 'download-'));
  const remove = (): void => {
    rmSync(partial, { recursive: true, force: true });
  };
  const forget = onProcessExit(remove);
  try {
    await run(
      'npm',
      [
        'install',
        '--prefix',
        partial,
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        `${PI_PACKAGE}@${version}`,
        TYPESCRIPT,
        NODE_TYPES,
      ],
      { cwd: partial, timeout: INSTALL_TIMEOUT_MS },
    );
    const target = downloadDir(version);
    rmSync(target, { recursive: true, force: true });
    renameSync(partial, target);
  } finally {
    forget();
    remove();
  }
  const types = findDownload(version);
  if (!types) {
    throw new Error(`npm installed no pi ${version} in ${cache}`);
  }
  return types;
}

const downloadDir = (version: string): string =>
  join(cacheDir(), `pi-${version}`);

export const downloadedPi = (version: string): string =>
  join(downloadDir(version), 'node_modules', '.bin', 'pi');

export async function newestPiVersion(): Promise<string> {
  const { stdout } = await run('npm', ['view', PI_PACKAGE, 'version'], {
    cwd: tmpdir(),
    timeout: 30_000,
  });
  return stdout.trim();
}

export function findDownload(version: string): PiTypes | undefined {
  const modules = join(downloadDir(version), 'node_modules');
  const piDir = join(modules, PI_PACKAGE);
  return existsSync(piDir)
    ? {
        piDir,
        typescriptDir: join(modules, 'typescript'),
        typeRoot: join(modules, '@types'),
      }
    : undefined;
}
