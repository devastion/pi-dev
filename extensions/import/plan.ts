import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { dirname } from 'node:path';
import { warning } from '../findings.ts';
import type { Finding } from '../findings.ts';
import { ancestors, isWithin } from '../paths.ts';
import type { PiFile, PiRoot } from '../pi-files.ts';

export type Write =
  | { path: string; content: string }
  | { path: string; copyOf: string };

export interface Conversion {
  source: string;
  target: string;
  file: PiFile;
  writes: Array<Write>;
  findings: Array<Finding>;
}

export interface ImportPlan {
  conversions: Array<Conversion>;
  findings: Array<Finding>;
  kept: Array<string>;
}

export interface ImportSource {
  cwd: string;
  from: string;
  claudeDir: string;
  isUser: boolean;
  target: PiRoot;
}

export const emptyPlan = (): ImportPlan => ({
  conversions: [],
  findings: [],
  kept: [],
});

export const mergePlans = (...plans: Array<ImportPlan>): ImportPlan => ({
  conversions: plans.flatMap(({ conversions }) => conversions),
  findings: plans.flatMap(({ findings }) => findings),
  kept: plans.flatMap(({ kept }) => kept),
});

export function isLoadedByPi(path: string, piDirs: Array<string>): boolean {
  const real = realpathSync(path);
  return piDirs.some(
    (dir) => existsSync(dir) && isWithin(realpathSync(dir), real),
  );
}

export const alreadyLoaded = (path: string): Finding =>
  warning(
    'import-already-loaded',
    path,
    'pi already loads this file, so a second copy would clash with it; nothing to do',
  );

function leavesProject({ cwd, isUser }: ImportSource, target: string): boolean {
  const parent = ancestors(dirname(target)).find((dir) =>
    lstatSync(dir, { throwIfNoEntry: false }),
  );
  return (
    !isUser &&
    parent !== undefined &&
    !(existsSync(parent) && isWithin(realpathSync(cwd), realpathSync(parent)))
  );
}

export function withoutTaken(
  source: ImportSource,
  plan: ImportPlan,
): ImportPlan {
  const claimed = new Map<string, string>();
  const conversions: Array<Conversion> = [];
  const findings = [...plan.findings];
  for (const conversion of plan.conversions) {
    const { source: origin, target } = conversion;
    const first = claimed.get(target);
    if (leavesProject(source, target)) {
      findings.push(
        warning(
          'import-target-outside',
          origin,
          `${target} would be written outside the project through a link, where pi could load it without asking for trust, so this was not converted; remove the link and import again`,
        ),
      );
    } else if (first !== undefined) {
      findings.push(
        warning(
          'import-name-clash',
          origin,
          `has the same pi name as ${first}, and pi keeps only one, so it was not converted; rename one and import again`,
        ),
      );
    } else if (lstatSync(target, { throwIfNoEntry: false })) {
      findings.push(
        warning(
          'import-target-exists',
          origin,
          `${target} already exists and is never overwritten, so this was not converted; merge by hand, or move it and import again`,
        ),
      );
    } else {
      claimed.set(target, origin);
      conversions.push(conversion);
    }
  }
  return { ...plan, conversions, findings };
}
