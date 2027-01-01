import { withFileMutationQueue } from '@earendil-works/pi-coding-agent';
import { describeFixes, fixPaths, fixSetup } from '../../fix.ts';
import type { FixOptions } from '../../fix.ts';
import { requireUi } from './command.ts';
import type { SlashCommand } from './command.ts';

export const fixCommand: SlashCommand = {
  name: 'fix',
  description:
    '[file...]: apply the fixes the checks offer, after you confirm them',
  run: async ({ ctx, args, bench }) => {
    requireUi(ctx, 'fix');
    await ctx.waitForIdle();
    let isWriting = false;
    const options: FixOptions = {
      queue: withFileMutationQueue,
      confirm: async (planned) => {
        isWriting = await ctx.ui.confirm(
          'Apply these fixes?',
          describeFixes(planned),
        );
        return isWriting;
      },
    };
    const result = await (args.length > 0
      ? fixPaths(bench, args, options)
      : fixSetup(bench, { load: false, user: false }, options));
    return isWriting
      ? {
          ...result,
          text: [result.text, 'Run /reload to load the changes.']
            .filter(Boolean)
            .join('\n'),
        }
      : result;
  },
};
