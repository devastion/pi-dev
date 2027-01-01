import { explain, sessionFacts } from '../../explain.ts';
import type { SlashCommand } from './command.ts';

export const explainCommand: SlashCommand = {
  name: 'explain',
  description:
    '<name>: why a resource, tool, command or setting is or is not active',
  run: async ({ pi, args, bench }) =>
    explain(bench, args.join(' '), sessionFacts(pi)),
};
