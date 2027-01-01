import { extensionsToRun } from '../commands.ts';
import { untilInterrupted } from '../runtime/child-processes.ts';
import { trace } from '../runtime/trace-process.ts';
import { DEFAULT_PROMPT, parseToolCall } from '../trace.ts';
import type { CliCommand } from './command.ts';

export const traceCommand: CliCommand = {
  name: 'trace',
  usage: 'trace <extension...> [--prompt <text>] [--call <json>]...',
  runsProjectCode: true,
  description:
    'Run one conversation with pi\'s fake model and list which handlers ran, how long they took and what they changed. This runs their code; each --call, such as {"tool": "bash", "arguments": {"command": "ls"}}, really runs with your permissions, starting in a temporary folder',
  options: {
    prompt: { type: 'string' },
    call: { type: 'string', multiple: true },
  },
  run: async ({ cwd, args, text, list, findPi }) => {
    const script = {
      prompt: text('prompt') ?? DEFAULT_PROMPT,
      calls: list('call').map(parseToolCall),
    };
    const entries = await extensionsToRun({ cwd }, args, 'trace');
    const { launcher } = await findPi();
    return untilInterrupted((signal) =>
      trace({ cwd, entries, launcher, script, signal }),
    );
  },
};
