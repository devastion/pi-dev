import { existsSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { UsageError } from '../../commands.ts';
import { resolveUserPath } from '../../paths.ts';
import { parseTuiRequest, tuiSnapshot } from '../../tui-snapshot.ts';
import type { TuiOptions } from '../../tui-snapshot.ts';
import { withCancel } from './cancel.ts';
import type { SlashCommand } from './command.ts';

const OPTIONS: Array<keyof TuiOptions> = [
  'run',
  'keys',
  'widths',
  'height',
  'out',
];

export const tuiCommand: SlashCommand = {
  name: 'tui',
  description:
    '<extension...> [--run /command] [--keys …] [--widths …]: show its screen at several widths; runs its code',
  run: async ({ ctx, args, bench, askToRun }) => {
    const { extensions, options } = splitArguments(args);
    const request = parseTuiRequest(extensions, options);
    for (const dir of foldersOf(bench.cwd, request.extensions)) {
      if (!(await askToRun(dir))) {
        throw new UsageError(
          `tui runs the code of the extensions, and you have not allowed that for ${dir}. Use /trust first.`,
        );
      }
    }
    return withCancel(ctx, 'Taking TUI snapshots…', (signal) =>
      tuiSnapshot(async () => bench.pi.launcher, bench.cwd, request, {
        signal,
      }),
    );
  },
};

function splitArguments(args: Array<string>): {
  extensions: Array<string>;
  options: TuiOptions;
} {
  const extensions: Array<string> = [];
  const values = new Map<keyof TuiOptions, Array<string>>();
  let current = extensions;
  for (const argument of args) {
    const option = OPTIONS.find((name) => argument === `--${name}`);
    if (option) {
      current = [];
      values.set(option, current);
    } else {
      current.push(argument);
    }
  }
  const options: TuiOptions = {};
  for (const [name, words] of values) {
    options[name] = words.join(' ');
  }
  return { extensions, options };
}

function foldersOf(cwd: string, extensions: Array<string>): Set<string> {
  return new Set(
    extensions.map((given) => {
      const path = resolveUserPath(cwd, given);
      return existsSync(path) && statSync(path).isDirectory()
        ? path
        : dirname(path);
    }),
  );
}
