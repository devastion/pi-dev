import { describeContextCost } from '../../context-cost.ts';
import { sentSections } from '../../prompt-inspector.ts';
import type { SlashCommand } from './command.ts';

export const costCommand: SlashCommand = {
  name: 'cost',
  description: 'What tools, skills and instructions add to every request',
  run: async ({ pi, ctx }) => ({
    text: describeContextCost(
      ctx.getSystemPromptOptions(),
      pi.getAllTools(),
      sentSections(ctx.sessionManager.buildSessionProjection().messages),
    ),
  }),
};
