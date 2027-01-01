import { explain } from '../explain.ts';
import type { CliCommand } from './command.ts';

export const explainCommand: CliCommand = {
  name: 'explain',
  usage: 'explain <name>',
  description:
    'Why a skill, prompt, theme, extension, agent, MCP server or setting is active, overridden, disabled, untrusted or missing; kind:name narrows it',
  run: async ({ args, openWorkbench }) =>
    explain(await openWorkbench(), args.join(' ')),
};
