import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { asObject, parseJson } from './json.ts';
import type { JsonObject } from './json.ts';
import { agentDir } from './paths.ts';

export function readSettings(dir: string): JsonObject {
  const path = join(dir, 'settings.json');
  if (!existsSync(path)) {
    return {};
  }
  try {
    return asObject(parseJson(readFileSync(path, 'utf8')));
  } catch {
    return {};
  }
}

export interface PiDevSettings {
  checkEdits: boolean;
  checkBeforeFinish: boolean;
  offerReload: boolean;
}

export function readPiDevSettings(
  cwd: string,
  isProjectTrusted: boolean,
): PiDevSettings {
  const { checkEdits, checkBeforeFinish, offerReload } = {
    ...asObject(readSettings(agentDir()).piDev),
    ...(isProjectTrusted
      ? asObject(readSettings(join(cwd, '.pi')).piDev)
      : null),
  };
  return {
    checkEdits: checkEdits !== false,
    checkBeforeFinish: checkBeforeFinish !== false,
    offerReload: offerReload !== false,
  };
}
