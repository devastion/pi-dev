import { UsageError } from '../../commands.ts';
import { downloadWithStatus } from '../types-offer.ts';
import { startUpgrade } from '../upgrade.ts';
import { requireUi } from './command.ts';
import type { SlashCommand } from './command.ts';

export const upgradeCommand: SlashCommand = {
  name: 'upgrade',
  description:
    '[version]: what a newer pi breaks here, or what broke since an older one',
  run: async ({ pi, ctx, args, activation, bench }) => {
    if (!activation.isActive(ctx)) {
      throw new UsageError('Turn pi-dev on first: /pi-dev on');
    }
    requireUi(ctx, 'upgrade');
    return { text: await startUpgrade(pi, ctx, bench.pi.version, args[0]) };
  },
};

export const typesCommand: SlashCommand = {
  name: 'types',
  description: 'Download the type files and schemas of this pi version',
  run: async ({ ctx, bench }) => {
    const types =
      bench.types ?? (await downloadWithStatus(bench.pi.version, ctx));
    return types
      ? { text: `Types and schemas: ${types.piDir}` }
      : { text: 'Types are still missing.', failed: true };
  },
};
