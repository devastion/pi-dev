import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { warning } from '../findings.ts';
import type { Finding } from '../findings.ts';
import type { ListedPaths } from '../listed-paths.ts';
import { listPiFiles } from '../pi-files.ts';
import type { PiFile, PiRoot } from '../pi-files.ts';
import type { PiTypes } from '../runtime/pi-types.ts';
import { typeCheck } from '../runtime/type-check.ts';
import { checkAcrossFiles } from './across-files.ts';
import { checkAgent } from './agent.ts';
import type { AgentRunner } from './agent.ts';
import { checkConfig } from './config.ts';
import { checkExtension } from './extension.ts';
import { checkInstructions } from './instructions.ts';
import { checkPackage } from './package.ts';
import { checkPrompt } from './prompt.ts';
import { checkSkill } from './skill.ts';

export interface CheckContext {
  packageDir: string;
  types: PiTypes | undefined;
  runner: AgentRunner;
  listed: ListedPaths;
  signal?: AbortSignal | undefined;
}

export function checkFile(
  file: PiFile,
  { packageDir, types, runner, listed }: CheckContext,
): Array<Finding> {
  switch (file.kind) {
    case 'settings':
    case 'mcp':
    case 'models':
    case 'keybindings':
    case 'theme':
      return checkConfig(
        file,
        file.kind,
        packageDir,
        schemasDir(packageDir, types),
      );
    case 'skill':
      return checkSkill(file);
    case 'prompt':
      return checkPrompt(file, packageDir, listed);
    case 'agent':
      return checkAgent(file, runner);
    case 'extension':
      return checkExtension(
        file,
        packageDir,
        types !== undefined && file.path.endsWith('.ts'),
        listed,
      );
    case 'instructions':
      return checkInstructions(file);
    case 'package':
      return checkPackage(file);
  }
}

export async function checkTypes(
  files: Array<PiFile>,
  types: PiTypes | undefined,
  packageDir: string,
  signal?: AbortSignal,
): Promise<Array<Finding>> {
  const sources = files.flatMap(({ kind, path }) =>
    kind === 'extension' && path.endsWith('.ts') ? [path] : [],
  );
  if (sources.length === 0) {
    return [];
  }
  return types
    ? typeCheck(sources, types, packageDir, signal)
    : [
        warning(
          'types-unavailable',
          'types',
          "not checked: pi's type files for this version are not downloaded, and a project's own count only when the project is trusted. Run pi-dev with --download or --approve, or /pi-dev types in pi",
        ),
      ];
}

export async function checkFiles(
  files: Array<PiFile>,
  context: CheckContext,
): Promise<Array<Finding>> {
  return [
    ...files.flatMap((file) => checkFile(file, context)),
    ...(await checkTypes(
      files,
      context.types,
      context.packageDir,
      context.signal,
    )),
  ];
}

export async function checkRoots(
  roots: Array<PiRoot>,
  context: CheckContext,
  listed: Array<PiFile> = [],
): Promise<Array<Finding>> {
  const files = onePerFile([...roots.flatMap(listPiFiles), ...listed]);
  return [
    ...(await checkFiles(files, context)),
    ...checkAcrossFiles(roots, files, context.runner),
  ];
}

export function onePerFile(files: Array<PiFile>): Array<PiFile> {
  const byRealPath = new Map<string, PiFile>();
  for (const file of files) {
    const realPath = realpathSync(file.path);
    if (!byRealPath.has(realPath)) {
      byRealPath.set(realPath, file);
    }
  }
  return [...byRealPath.values()];
}

function schemasDir(
  packageDir: string,
  types: PiTypes | undefined,
): string | undefined {
  return [packageDir, types?.piDir]
    .flatMap((dir) => (dir ? [join(dir, 'schemas')] : []))
    .find((dir) => existsSync(dir));
}
