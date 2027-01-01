import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { asObject, parseJson } from './json.ts';
import type { JsonObject } from './json.ts';
import { agentDir, ancestors } from './paths.ts';
import { listPiFiles } from './pi-files.ts';
import type { PiRoot } from './pi-files.ts';
import { readSettings } from './settings.ts';

export interface SetupOptions {
  version: string;
  packageDir: string;
  typesDir: string | undefined;
  roots: Array<PiRoot>;
  isProjectTrusted: boolean | undefined;
}

export function describeSetup({
  version,
  packageDir,
  typesDir = packageDir,
  roots,
  isProjectTrusted,
}: SetupOptions): string {
  const declarations = join(typesDir, 'dist/core/extensions/types.d.ts');
  return [
    `Installed: pi ${version} in ${packageDir}`,
    'Read there: docs/*.md, examples/, CHANGELOG.md',
    ...(existsSync(declarations) ? [`Types: ${declarations}`] : []),
    ...roots.map(
      (root) =>
        `${root.scope} resources in ${root.dir}: ${countByKind(root)}${describeTrust(root, isProjectTrusted)}`,
    ),
  ].join('\n');
}

function countByKind(root: PiRoot): string {
  const counts = new Map<string, number>();
  for (const { kind } of listPiFiles(root)) {
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return (
    [...counts]
      .map(
        ([kind, count]) =>
          `${String(count)} ${kind} file${count === 1 ? '' : 's'}`,
      )
      .join(', ') || 'none'
  );
}

function describeTrust(
  { scope, dir }: PiRoot,
  isProjectTrusted: boolean | undefined,
): string {
  if (scope !== 'project') {
    return '';
  }
  const decision = isProjectTrusted ?? savedTrustDecision(dirname(dir));
  if (decision === undefined) {
    return ' (trust not decided; pi asks on start and skips them in print, JSON and RPC mode)';
  }
  return decision ? ' (trusted)' : ' (not trusted, so pi skips them)';
}

export function projectTrust(project: string): boolean | undefined {
  const isAlwaysTrusted =
    readSettings(agentDir()).defaultProjectTrust === 'always';
  return savedTrustDecision(project) ?? (isAlwaysTrusted ? true : undefined);
}

export function savedTrustDecision(project: string): boolean | undefined {
  const decisions = readTrustDecisions();
  return ancestors(realpathSync(project))
    .map((path) => decisions[path])
    .find((value) => typeof value === 'boolean');
}

function readTrustDecisions(): JsonObject {
  const file = join(agentDir(), 'trust.json');
  if (!existsSync(file)) {
    return {};
  }
  try {
    const decisions = asObject(parseJson(readFileSync(file, 'utf8')));
    const isReadByPi = Object.values(decisions).every(
      (value) => value === null || typeof value === 'boolean',
    );
    return isReadByPi ? decisions : {};
  } catch {
    return {};
  }
}
