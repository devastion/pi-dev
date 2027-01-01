import { load } from '../commands.ts';
import type { CliCommand } from './command.ts';

export const loadCommand: CliCommand = {
  name: 'load',
  usage: 'load <file...>',
  runsProjectCode: true,
  description:
    'Start the extensions in a separate pi and list what they register. This runs their code.',
  run: async ({ cwd, args, findPi }) =>
    load({ cwd, pi: await findPi(), types: undefined }, args),
};
