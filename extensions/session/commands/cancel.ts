import { BorderedLoader } from '@earendil-works/pi-coding-agent';
import type { ExtensionCommandContext } from '@earendil-works/pi-coding-agent';
import type { CommandResult } from '../../commands.ts';

export async function withCancel(
  { mode, ui }: ExtensionCommandContext,
  message: string,
  run: (signal?: AbortSignal) => Promise<CommandResult>,
): Promise<CommandResult> {
  if (mode !== 'tui') {
    ui.setStatus('pi-dev', message);
    try {
      return await run();
    } finally {
      ui.setStatus('pi-dev', undefined);
    }
  }
  return ui.custom<CommandResult>((tui, theme, _keybindings, done) => {
    const loader = new BorderedLoader(tui, theme, message);
    void run(loader.signal).then(done, (error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      done({
        text: loader.signal.aborted ? 'Stopped by you.' : reason,
        failed: !loader.signal.aborted,
      });
    });
    return loader;
  });
}
