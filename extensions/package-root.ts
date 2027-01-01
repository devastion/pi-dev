import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const PACKAGE_ROOT = findPackageRoot(import.meta.dirname);

function findPackageRoot(dir: string): string {
  return existsSync(join(dir, 'package.json'))
    ? dir
    : findPackageRoot(dirname(dir));
}
