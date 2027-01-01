import { existsSync, realpathSync } from 'node:fs';
import type { ToolResultEvent } from '@earendil-works/pi-coding-agent';
import { readListedPaths } from '../listed-paths.ts';
import { resolveUserPath } from '../paths.ts';
import { classifyPiFile } from '../pi-files.ts';
import type { PiFile } from '../pi-files.ts';

export function writtenPath(
  { toolName, input, isError }: ToolResultEvent,
  cwd: string,
): string | undefined {
  if (isError || (toolName !== 'write' && toolName !== 'edit')) {
    return undefined;
  }
  if (typeof input.path !== 'string') {
    return undefined;
  }
  const path = resolveUserPath(cwd, input.path);
  return existsSync(path) ? path : undefined;
}

export function changedPiFile(
  event: ToolResultEvent,
  cwd: string,
): PiFile | undefined {
  const path = writtenPath(event, cwd);
  if (!path) {
    return undefined;
  }
  const file =
    classifyPiFile(path) ?? readListedPaths(cwd).files.get(realpathSync(path));
  return file?.root.scope === 'shared' ? undefined : file;
}
