import { parseArgs } from 'node:util';
import { checkContext, UsageError } from '../../commands.ts';
import {
  applyImport,
  describeImport,
  parseImportRequest,
  planClaudeImport,
  withoutUntrustedMcp,
} from '../../import/claude.ts';
import { renderText } from '../../render.ts';
import type { SlashCommand } from './command.ts';

export const importCommand: SlashCommand = {
  name: 'import',
  description:
    'claude [--from <dir>] [--user]: convert Claude Code configuration to pi, after showing the plan',
  run: async ({ ctx, args, bench, askToRun }) => {
    const source = parseImportRequest(bench.cwd, ...parseImportArgs(args));
    const plan = planClaudeImport(source);
    const described = describeImport(source, plan);
    if (plan.conversions.length === 0) {
      return described;
    }
    if (!ctx.hasUI) {
      return {
        ...described,
        text: 'Nothing was written. Run "pi-dev import claude --apply" to write it.',
      };
    }
    if (!(await ctx.ui.confirm('Write this import?', renderText(described)))) {
      return { text: 'Nothing was written.' };
    }
    const isMcpAllowed =
      source.isUser ||
      !plan.conversions.some(({ file }) => file.kind === 'mcp') ||
      (await askToRun(source.cwd));
    return applyImport(
      isMcpAllowed ? plan : withoutUntrustedMcp(plan),
      checkContext(bench),
    );
  },
};

function parseImportArgs(
  args: Array<string>,
): [Array<string>, { from: string | undefined; isUser: boolean }] {
  try {
    const { positionals, values } = parseArgs({
      args,
      allowPositionals: true,
      options: { from: { type: 'string' }, user: { type: 'boolean' } },
    });
    return [positionals, { from: values.from, isUser: values.user === true }];
  } catch (error_) {
    throw new UsageError(
      error_ instanceof Error ? error_.message : String(error_),
    );
  }
}
