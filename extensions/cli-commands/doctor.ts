import { doctor } from '../commands.ts';
import { fixSetup } from '../fix.ts';
import type { CliCommand } from './command.ts';

export const doctorCommand: CliCommand = {
  name: 'doctor',
  usage: 'doctor [--load] [--fix [--user]]',
  description:
    "Check all pi files that apply here; --load also starts the extensions; --fix applies fixes to project and package files, with --user also to pi's user folder",
  options: {
    load: { type: 'boolean' },
    fix: { type: 'boolean' },
    user: { type: 'boolean' },
  },
  run: async ({ flag, openWorkbench }) => {
    const bench = await openWorkbench();
    const load = flag('load');
    return flag('fix')
      ? fixSetup(bench, { load, user: flag('user') })
      : doctor(bench, { load });
  },
};
