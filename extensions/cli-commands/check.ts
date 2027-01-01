import { check } from '../commands.ts';
import { fixPaths } from '../fix.ts';
import type { CliCommand } from './command.ts';

export const checkCommand: CliCommand = {
  name: 'check',
  usage: 'check [--fix] <file...>',
  description:
    'Check pi files: schema, frontmatter, types; --fix applies the fixes the checks offer',
  options: { fix: { type: 'boolean' } },
  run: async ({ args, flag, openWorkbench }) => {
    const bench = await openWorkbench();
    return flag('fix') ? fixPaths(bench, args) : check(bench, args);
  },
};
