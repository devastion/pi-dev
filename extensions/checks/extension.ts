import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { error } from '../findings.ts';
import type { Finding } from '../findings.ts';
import { importersOfHelper } from '../import-graph.ts';
import { loadedEntries } from '../listed-paths.ts';
import type { ListedPaths } from '../listed-paths.ts';
import { readManifest } from '../manifest.ts';
import { ancestors, isWithin } from '../paths.ts';
import type { PiFile } from '../pi-files.ts';
import { checkEventNames } from './events.ts';

const PI_SCHEMA = '@earendil-works/pi-schema';

export function checkExtension(
  file: PiFile,
  packageDir: string,
  isTypeChecked: boolean,
  listed: ListedPaths,
): Array<Finding> {
  const { path, root } = file;
  const findings: Array<Finding> = isTypeChecked
    ? []
    : checkEventNames(path, packageDir);
  const entries = loadedEntries(file, listed);
  if (
    entries.length === 0 &&
    importersOfHelper(path, [root], listed).length === 0
  ) {
    findings.push(
      error(
        'extension-no-entry',
        path,
        'pi does not find this extension; its folder needs index.ts or package.json with pi.extensions',
      ),
    );
  }
  if (/\.test\.[jt]s$/.test(path) && entries.includes(path)) {
    findings.push(
      error(
        'extension-test-loaded',
        path,
        "pi loads this test as an extension; move it into the extension's own folder, next to index.ts",
      ),
    );
  }
  if (
    /from\s+["']@earendil-works\/pi-schema/.test(readFileSync(path, 'utf8')) &&
    !dependsOn(path, root.dir, PI_SCHEMA)
  ) {
    findings.push(
      error(
        'extension-missing-dependency',
        path,
        `pi does not supply ${PI_SCHEMA}; add it to dependencies or use typebox`,
      ),
    );
  }
  return findings;
}

function dependsOn(file: string, rootDir: string, name: string): boolean {
  return ancestors(dirname(file))
    .filter((dir) => isWithin(rootDir, dir))
    .some((dir) => readManifest(dir)?.dependencies.includes(name));
}
