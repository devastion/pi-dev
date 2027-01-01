import { join } from 'node:path';
import { PACKAGE_ROOT } from '../../package-root.ts';
import { requireUi } from './command.ts';
import type { SlashCommand } from './command.ts';

export const scanCommand: SlashCommand = {
  name: 'scan',
  description: '[focus]: propose what .pi/ should contain for this project',
  run: async ({ pi, ctx, args, activation }) => {
    requireUi(ctx, 'scan');
    activation.set(true);
    await ctx.waitForIdle();
    activation.showTools(ctx);
    pi.sendUserMessage(
      [
        `Read ${join(PACKAGE_ROOT, 'skills', 'pi-scan', 'SKILL.md')} and follow it for this project.`,
        ...(args.length > 0 ? [`Focus on: ${args.join(' ')}`] : []),
      ].join('\n'),
    );
    return { text: 'Scanning this project.' };
  },
};
