import { changelog, check, doctor, load } from '../../commands.ts';
import type { SlashCommand } from './command.ts';

export const doctorCommand: SlashCommand = {
  name: 'doctor',
  description: 'Check everything pi loads here',
  completions: [
    {
      value: 'doctor load',
      description: 'Also start the extensions, which runs their code',
    },
  ],
  run: ({ args, bench, askToRun }) =>
    doctor({ ...bench, askToRun }, { load: args[0] === 'load' }),
};

export const checkCommand: SlashCommand = {
  name: 'check',
  description: '<file...>: check single files',
  run: ({ args, bench }) => check(bench, args),
};

export const loadCommand: SlashCommand = {
  name: 'load',
  description: '<file...>: start extensions in a separate pi',
  run: ({ args, bench, askToRun }) => load({ ...bench, askToRun }, args),
};

export const changelogCommand: SlashCommand = {
  name: 'changelog',
  description: '<from> [to]: changes in pi that can affect your files',
  run: async ({ args, bench }) => changelog(bench.pi, args[0] ?? '', args[1]),
};
