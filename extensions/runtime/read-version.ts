import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { asObject, parseJson } from '../json.ts';

export function readVersion(packageDir: string): string | undefined {
  const path = join(packageDir, 'package.json');
  if (!existsSync(path)) {
    return undefined;
  }
  const { version } = asObject(parseJson(readFileSync(path, 'utf8')));
  return typeof version === 'string' ? version : undefined;
}
