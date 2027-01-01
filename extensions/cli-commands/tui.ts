import { untilInterrupted } from '../runtime/child-processes.ts';
import { parseTuiRequest, tuiSnapshot } from '../tui-snapshot.ts';
import type { CliCommand } from './command.ts';

export const tuiCommand: CliCommand = {
  name: 'tui',
  usage:
    'tui <extension...> [--run "/command args"] [--keys "Down Enter"] [--widths 40,80,120] [--height 24] [--out <dir>]',
  runsProjectCode: true,
  description:
    'Start pi with only these extensions in tmux at each width, run the command, send the keys and print the screen. This runs their code; no model is reachable',
  options: {
    run: { type: 'string' },
    keys: { type: 'string' },
    widths: { type: 'string' },
    height: { type: 'string' },
    out: { type: 'string' },
  },
  run: async ({ cwd, args, text, findPi }) => {
    const request = parseTuiRequest(args, {
      run: text('run'),
      keys: text('keys'),
      widths: text('widths'),
      height: text('height'),
      out: text('out'),
    });
    return untilInterrupted((signal) =>
      tuiSnapshot(async () => (await findPi()).launcher, cwd, request, {
        signal,
      }),
    );
  },
};
