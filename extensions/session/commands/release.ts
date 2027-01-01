import { release } from '../../release-check.ts';
import type { SlashCommand } from './command.ts';

export const releaseCommand: SlashCommand = {
  name: 'release',
  description:
    '[dir]: check a package as npm would publish it; runs its scripts and code',
  run: async ({ ctx, args, bench, askToRun }) => {
    ctx.ui.setStatus('pi-dev', 'Checking the release…');
    try {
      return await release({ ...bench, askToRun }, args);
    } finally {
      ctx.ui.setStatus('pi-dev', undefined);
    }
  },
};
