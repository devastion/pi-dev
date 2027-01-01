import { existsSync, realpathSync } from 'node:fs';
import { hasTrustRequiringProjectResources } from '@earendil-works/pi-coding-agent';
import type {
  ExtensionAPI,
  ExtensionContext,
} from '@earendil-works/pi-coding-agent';
import { savedTrustDecision } from '../describe-setup.ts';
import { agentDir, isWithin } from '../paths.ts';

const DIALOG_TIMEOUT_MS = 60_000;

const STATE = Symbol.for('pi-dev.trust');

interface FolderState {
  wasAsked: boolean;
  isSavedByPi: boolean;
}

interface ProcessState {
  answers: Map<string, boolean>;
  folders: Map<string, FolderState>;
}

export interface Trust {
  mayRun: (ctx: ExtensionContext, dir: string) => boolean;
  askToRun: (ctx: ExtensionContext, dir: string) => Promise<boolean>;
}

export function registerTrust(
  pi: ExtensionAPI,
  dialogTimeoutMs = DIALOG_TIMEOUT_MS,
): Trust {
  const { answers, folders } = processState();

  pi.on('session_start', ({ reason }, { cwd }) => {
    const dir = realPath(cwd);
    const known = folders.get(dir);
    const hasResources = hasTrustRequiringProjectResources(cwd);
    const isReload = reason === 'reload';
    const wasAsked = known?.wasAsked ?? (hasResources && !isReload);
    const isSavedByPi =
      known?.isSavedByPi === true ||
      (isReload &&
        !wasAsked &&
        hasResources &&
        savedTrustDecision(dir) === undefined);
    folders.set(dir, { wasAsked, isSavedByPi });
    for (const [folder, accepted] of answers) {
      if (!accepted || !isReload) {
        answers.delete(folder);
      }
    }
  });

  const savedByUser = (dir: string): boolean | undefined => {
    const saved = savedTrustDecision(dir);
    const isSavedByPi = [...folders].some(
      ([folder, state]) => state.isSavedByPi && isWithin(folder, dir),
    );
    return saved === true && isSavedByPi ? undefined : saved;
  };

  const decision = (
    ctx: ExtensionContext,
    dir: string,
  ): boolean | undefined => {
    if (isWithin(realPath(agentDir()), dir)) {
      return true;
    }
    if (isWithin(realPath(ctx.cwd), dir)) {
      if (!ctx.isProjectTrusted()) {
        return false;
      }
      if (folders.get(realPath(ctx.cwd))?.wasAsked) {
        return true;
      }
    }
    return savedByUser(dir) ?? answers.get(dir);
  };

  return {
    mayRun: (ctx, dir) => decision(ctx, realPath(dir)) === true,
    askToRun: async (ctx, given) => {
      const dir = realPath(given);
      const decided = decision(ctx, dir);
      if (decided !== undefined || !ctx.hasUI) {
        return decided === true;
      }
      const unanswered = new AbortController();
      const timer = setTimeout(() => {
        unanswered.abort();
      }, dialogTimeoutMs);
      const accepted = await ctx.ui
        .confirm(
          `Run code from ${dir}?`,
          'This runs extensions, MCP servers, package scripts or eval commands from this folder with your permissions. The answer counts for this session.',
          { timeout: dialogTimeoutMs, signal: unanswered.signal },
        )
        .finally(() => {
          clearTimeout(timer);
        });
      if (accepted || !unanswered.signal.aborted) {
        answers.set(dir, accepted);
      }
      return accepted;
    },
  };
}

function processState(): ProcessState {
  const shared: typeof globalThis & { [STATE]?: ProcessState } = globalThis;
  return (shared[STATE] ??= { answers: new Map(), folders: new Map() });
}

function realPath(path: string): string {
  return existsSync(path) ? realpathSync(path) : path;
}
