import {
  describePrompt,
  describeSection,
  sentSections,
} from '../../prompt-inspector.ts';
import { requireUi } from './command.ts';
import type { SlashCommand } from './command.ts';

export const promptCommand: SlashCommand = {
  name: 'prompt',
  description:
    '[section]: the system prompt sections and tools the model gets, shown to you only',
  run: async ({ pi, ctx, args: [section] }) => {
    requireUi(ctx, 'prompt');
    const state = {
      sent: sentSections(ctx.sessionManager.buildSessionProjection().messages),
      prompt: ctx.getSystemPrompt(),
      options: ctx.getSystemPromptOptions(),
      activeTools: pi.getActiveTools(),
      tools: pi.getAllTools(),
    };
    return {
      text: section ? describeSection(state, section) : describePrompt(state),
    };
  },
};
