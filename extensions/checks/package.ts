import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { error, warning } from '../findings.ts';
import type { Finding } from '../findings.ts';
import { readManifest } from '../manifest.ts';
import type { PiFile } from '../pi-files.ts';
import { moveToPeerDependencies } from './package-fix.ts';

const HOST_PACKAGES = new Set([
  '@earendil-works/pi-coding-agent',
  '@earendil-works/pi-agent-core',
  '@earendil-works/pi-ai',
  '@earendil-works/pi-tui',
  'typebox',
]);

export function checkPackage({ path }: PiFile): Array<Finding> {
  const dir = dirname(path);
  const manifest = readManifest(dir);
  if (!manifest) {
    return [error('invalid-json', path, 'invalid JSON')];
  }
  const listed = [
    ...Object.values(manifest.resources).flat(),
    ...manifest.agents,
  ];
  return [
    ...hostDependencies(path, manifest.dependencies),
    ...listed.flatMap((entry) =>
      /[*?{[]|^[!+-]/.test(entry) || existsSync(join(dir, entry))
        ? []
        : [
            error(
              'package-missing-path',
              path,
              `the manifest lists missing path ${entry}`,
            ),
          ],
    ),
    ...manifest.invalidLists.map((list) =>
      warning(
        'package-invalid-list',
        path,
        `pi.${list} must be a list of paths; pi ignores it`,
      ),
    ),
    ...(manifest.isPrivate || manifest.keywords.includes('pi-package')
      ? []
      : [
          warning(
            'package-no-keyword',
            path,
            'no "pi-package" keyword, so the pi gallery will not list it',
          ),
        ]),
  ];
}

function hostDependencies(
  path: string,
  dependencies: Array<string>,
): Array<Finding> {
  const names = dependencies.filter((name) => HOST_PACKAGES.has(name));
  const fix =
    names.length > 0
      ? moveToPeerDependencies(readFileSync(path, 'utf8'), names)
      : undefined;
  return names.map((name, index) =>
    error(
      'package-host-dependency',
      path,
      `pi supplies ${name}; move it from dependencies to peerDependencies with "*"`,
      index === 0 && fix ? { fix } : {},
    ),
  );
}
