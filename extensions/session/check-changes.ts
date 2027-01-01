import type {
  ExtensionAPI,
  ExtensionContext,
} from '@earendil-works/pi-coding-agent';
import { checkFile, checkTypes } from '../checks/index.ts';
import type { CheckContext } from '../checks/index.ts';
import { entriesOf } from '../commands.ts';
import { warning } from '../findings.ts';
import type { Finding } from '../findings.ts';
import { readListedPaths } from '../listed-paths.ts';
import type { PiFile } from '../pi-files.ts';
import { loadCheck } from '../runtime/load-check.ts';
import type { RunningPi } from '../runtime/running-pi.ts';
import type { Trust } from './trust.ts';
import { offerPiTypes } from './types-offer.ts';

export interface CheckedChanges {
  findings: Array<Finding>;
  isLoadTested: boolean;
}

export function checkReadable(
  file: PiFile,
  context: CheckContext,
): Array<Finding> {
  try {
    return checkFile(file, context);
  } catch (error_) {
    const reason = error_ instanceof Error ? error_.message : String(error_);
    return [warning('check-failed', file.path, `not checked: ${reason}`)];
  }
}

export async function checkChanges(
  pi: ExtensionAPI,
  running: RunningPi,
  trust: Trust,
  files: Array<PiFile>,
  ctx: ExtensionContext,
): Promise<CheckedChanges> {
  const runnable: Array<PiFile> = [];
  for (const file of files) {
    if (await trust.askToRun(ctx, file.root.dir)) {
      runnable.push(file);
    }
  }
  const listed = readListedPaths(ctx.cwd, ctx.isProjectTrusted());
  const types = await offerPiTypes(
    pi,
    running.version,
    ctx,
    trust.mayRun(ctx, ctx.cwd),
  );
  ctx.ui.setStatus('pi-dev', 'Checking the changed extensions…');
  try {
    const typeFindings = await checkTypes(
      files,
      types,
      running.packageDir,
    ).catch((error_: unknown) => {
      const reason = error_ instanceof Error ? error_.message : String(error_);
      return [
        warning(
          'type-check-failed',
          'types',
          `not checked: the type check could not run: ${reason}`,
        ),
      ];
    });
    const entries = entriesOf(runnable, listed);
    const { findings } =
      entries.length > 0
        ? await loadCheck(entries, running.launcher)
        : { findings: [] };
    return {
      findings: [...notStarted(files, runnable), ...typeFindings, ...findings],
      isLoadTested:
        findings.length === 0 &&
        files.every(
          (file) =>
            runnable.includes(file) && entriesOf([file], listed).length > 0,
        ),
    };
  } finally {
    ctx.ui.setStatus('pi-dev', undefined);
  }
}

function notStarted(
  files: Array<PiFile>,
  runnable: Array<PiFile>,
): Array<Finding> {
  const skipped = files.filter((file) => !runnable.includes(file));
  return [...new Set(skipped.map(({ root }) => root.dir))].map((dir) => {
    const count = skipped.filter(({ root }) => root.dir === dir).length;
    return warning(
      'extensions-not-started',
      dir,
      `${String(count)} changed extension(s) were not load-tested, because the user has not allowed code from this folder to run, so pi-dev offers no reload for them. The user can allow it with /trust, or run pi-dev load in a terminal`,
    );
  });
}
