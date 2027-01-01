import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { TUI_FOLDER_VARIABLE } from './tui-guard.ts';

export const READY_FILE = 'ready';
export const UNKNOWN_COMMANDS_FILE = 'unknown-commands';

export default function tuiReady(pi: ExtensionAPI): void {
  const folder = process.env[TUI_FOLDER_VARIABLE] ?? '';

  pi.on('session_start', () => {
    writeFileSync(join(folder, READY_FILE), '');
  });

  pi.on('input', ({ text, source }) => {
    const name = /^\/(\S*)/.exec(text)?.[1];
    if (
      source !== 'interactive' ||
      name === undefined ||
      pi.getCommands().some((command) => command.name === name)
    ) {
      return;
    }
    appendFileSync(join(folder, UNKNOWN_COMMANDS_FILE), `${name}\n`);
    return { action: 'handled' };
  });
}
