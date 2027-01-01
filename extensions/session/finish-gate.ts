import type {
  ExtensionAPI,
  ExtensionContext,
} from '@earendil-works/pi-coding-agent';
import { formatFindings } from '../findings.ts';
import type { Finding } from '../findings.ts';
import { writtenPath } from './changed-files.ts';
import { changesSince, takeSnapshot } from './snapshot.ts';
import type { Changes, Snapshot, SnapshotScope } from './snapshot.ts';

const MAX_ATTEMPTS = 3;
const UNCHECKED_CODES = new Set(['types-unavailable', 'type-check-failed']);
const SHELL_TOOLS = new Set(['bash', 'codemode', 'powershell']);

export interface FinishGateOptions {
  mayRecord: (ctx: ExtensionContext) => boolean;
  isEnabled: (ctx: ExtensionContext) => boolean;
  check: (changes: Changes, ctx: ExtensionContext) => Promise<Array<Finding>>;
}

export function registerFinishGate(
  pi: ExtensionAPI,
  { mayRecord, isEnabled, check }: FinishGateOptions,
): void {
  const written = new Set<string>();
  let baseline: Snapshot | undefined;
  let ranShell = false;
  let attempts = 0;

  const endRun = (ctx: ExtensionContext) => {
    if (!baseline || !isEnabled(ctx)) {
      baseline = undefined;
      written.clear();
      return undefined;
    }
    const run = changesSince(baseline, scopeOf(ctx), { written, ranShell });
    baseline = undefined;
    written.clear();
    return run;
  };

  pi.on('agent_start', (_event, ctx) => {
    if (!baseline && mayRecord(ctx)) {
      baseline = takeSnapshot(scopeOf(ctx));
      ranShell = false;
    }
  });

  pi.on('agent_settled', (_event, ctx) => {
    const unchecked = baseline && endRun(ctx)?.changes;
    if (!unchecked) {
      return;
    }
    for (const path of [
      ...unchecked.paths,
      ...unchecked.extensions.map((extension) => extension.path),
    ]) {
      written.add(path);
    }
  });

  pi.on('tool_execution_start', ({ toolName }) => {
    ranShell ||= SHELL_TOOLS.has(toolName);
  });

  pi.on('message_start', ({ message }) => {
    if (message.role === 'user') {
      attempts = 0;
    }
  });

  pi.on('tool_result', (event, ctx) => {
    const path = writtenPath(event, ctx.cwd);
    if (path && baseline) {
      written.add(path);
    }
  });

  pi.on('agent_before_settle', async (event, ctx) => {
    if (event.outcome !== 'completed' || event.continue) {
      return;
    }
    const run = endRun(ctx);
    if (!run) {
      return;
    }
    const { current, changes } = run;
    const { files, extensions } = changes;
    if (files.length === 0 && extensions.length === 0) {
      return;
    }
    const findings = await check(changes, ctx);
    if (findings.length === 0) {
      return;
    }
    const hasFailures = findings.some(
      ({ severity, code }) =>
        severity === 'error' && !UNCHECKED_CODES.has(code),
    );
    if (hasFailures) {
      attempts += 1;
    }
    const canRetry = hasFailures && attempts <= MAX_ATTEMPTS;
    if (canRetry) {
      baseline = current;
      ranShell = false;
    }
    return {
      entries: [
        ...event.entries,
        {
          type: 'custom_message',
          customType: 'pi-dev-finish-check',
          content: `${heading(hasFailures, canRetry)}\n${formatFindings(findings)}`,
          display: true,
        },
      ],
      ...(canRetry ? { continue: true } : null),
    };
  });
}

const scopeOf = (ctx: ExtensionContext): SnapshotScope => ({
  cwd: ctx.cwd,
  isProjectTrusted: ctx.isProjectTrusted(),
});

function heading(hasFailures: boolean, canRetry: boolean): string {
  if (!hasFailures) {
    return 'Notes on the files changed during this run:';
  }
  return canRetry
    ? 'Files changed during this run have problems. Fix the cause, or tell the user what still fails.'
    : `The files changed during this run still fail after ${String(MAX_ATTEMPTS)} attempts to fix them:`;
}
