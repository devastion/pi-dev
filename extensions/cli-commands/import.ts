import { checkContext } from '../commands.ts';
import {
  applyImport,
  describeImport,
  parseImportRequest,
  planClaudeImport,
} from '../import/claude.ts';
import type { CliCommand } from './command.ts';

export const importCommand: CliCommand = {
  name: 'import',
  usage: 'import claude [--from <dir>] [--user] [--apply]',
  description:
    'Convert Claude Code skills, commands, agents and MCP servers to pi; prints the plan, and writes it with --apply. --user converts ~/.claude. Never overwrites',
  options: {
    from: { type: 'string' },
    user: { type: 'boolean' },
    apply: { type: 'boolean' },
  },
  run: async ({ cwd, args, text, flag, openWorkbench }) => {
    const source = parseImportRequest(cwd, args, {
      from: text('from'),
      isUser: flag('user'),
    });
    const plan = planClaudeImport(source);
    if (!flag('apply') || plan.conversions.length === 0) {
      return {
        ...describeImport(source, plan),
        ...(plan.conversions.length > 0
          ? { text: 'Nothing was written. Add --apply to write it.' }
          : null),
      };
    }
    return applyImport(plan, checkContext(await openWorkbench()));
  },
};
