import { release } from '../release-check.ts';
import type { CliCommand } from './command.ts';

export const releaseCommand: CliCommand = {
  name: 'release',
  usage: 'release [dir]',
  runsProjectCode: true,
  description:
    "Pack a package with npm, compare the archive with the folder, install it and load its extensions. This runs the package's prepack and prepare scripts and its code. Never publishes",
  run: async ({ args, openWorkbench }) => release(await openWorkbench(), args),
};
