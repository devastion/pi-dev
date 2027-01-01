import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { removeAddedVariables } from './given-variables.ts';

export const TUI_FOLDER_VARIABLE = 'PI_DEV_TUI';
export const TUI_OWNER_VARIABLE = 'PI_DEV_TUI_OWNER';

export default function tuiGuard(pi: ExtensionAPI): void {
  removeAddedVariables();
  pi.on('context', () => new Promise<never>(() => {}));
  stopWithOwner();
}

function stopWithOwner(): void {
  const folder = process.env[TUI_FOLDER_VARIABLE];
  const owner = Number(process.env[TUI_OWNER_VARIABLE]);
  if (!folder || !owner) {
    return;
  }
  setInterval(() => {
    try {
      process.kill(owner, 0);
    } catch {
      const server = ['-S', join(folder, 's'), 'kill-server'];
      spawnSync('tmux', server, { timeout: 5000 });
      rmSync(folder, { recursive: true, force: true });
      process.exit(1);
    }
  }, 1000).unref();
}
