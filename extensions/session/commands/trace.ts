import { extensionsToRun } from '../../commands.ts';
import { trace } from '../../runtime/trace-process.ts';
import { parseTraceWords } from '../../trace.ts';
import { withCancel } from './cancel.ts';
import type { SlashCommand } from './command.ts';

export const traceCommand: SlashCommand = {
  name: 'trace',
  description:
    '<extension...> [--prompt <text>] [--call <json>]: which handlers run and what they change; calls really run with your permissions, starting in a temporary folder',
  run: async ({ ctx, args, bench, askToRun }) => {
    const { paths, script } = parseTraceWords(args);
    const { cwd, pi } = bench;
    const entries = await extensionsToRun({ cwd, askToRun }, paths, 'trace');
    return withCancel(ctx, 'Tracing…', (signal) =>
      trace({ cwd, entries, launcher: pi.launcher, script, signal }),
    );
  },
};
