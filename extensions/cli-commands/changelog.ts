import { changelog } from '../commands.ts';
import type { CliCommand } from './command.ts';

export const changelogCommand: CliCommand = {
  name: 'changelog',
  usage: 'changelog --from <version> [--to <version>]',
  description: 'Changes in pi that can affect existing extensions and config',
  options: { from: { type: 'string' }, to: { type: 'string' } },
  run: async ({ text, findPi }) =>
    changelog(await findPi(), text('from') ?? '', text('to')),
};
