import { existsSync, realpathSync } from 'node:fs';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

const DIALOG_TIMEOUT_MS = 30_000;

export interface ReloadOffer {
  offer: () => void;
  holdFor: (path: string) => void;
  release: (paths: Array<string>) => void;
}

export function registerReloadOffer(
  pi: ExtensionAPI,
  command: string,
): ReloadOffer {
  const unverified = new Set<string>();
  let pending = false;

  pi.on('agent_settled', async ({ aborted }, ctx) => {
    const isHeld = [...unverified].some((path) => existsSync(path));
    if (!pending || aborted || isHeld) {
      return;
    }
    pending = false;
    if (!ctx.hasUI) {
      return;
    }
    const accepted = await ctx.ui.confirm(
      'Reload pi?',
      'The changed resources load only after a reload.',
      { timeout: DIALOG_TIMEOUT_MS },
    );
    if (accepted) {
      pi.sendUserMessage(`/${command}`, { expandPromptTemplates: true });
    }
  });

  return {
    offer: () => {
      pending = true;
    },
    holdFor: (path) => {
      unverified.add(realPath(path));
    },
    release: (paths) => {
      for (const path of paths) {
        unverified.delete(realPath(path));
      }
    },
  };
}

const realPath = (path: string): string =>
  existsSync(path) ? realpathSync(path) : path;
