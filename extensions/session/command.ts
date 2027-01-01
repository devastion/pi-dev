import type {
  ExtensionAPI,
  ExtensionContext,
} from '@earendil-works/pi-coding-agent';
import { UsageError } from '../commands.ts';
import type { CommandResult, Workbench } from '../commands.ts';
import { hasFailed, renderText } from '../render.ts';
import type { Activation } from './activation.ts';
import { SLASH_COMMANDS } from './commands/index.ts';
import type { Trust } from './trust.ts';

const COMPLETIONS = SLASH_COMMANDS.flatMap(
  ({ name, description, completions = [] }) => [
    { value: name, description },
    ...completions,
  ],
);

const SILENT_COMMANDS = new Set(['on', 'off', 'reload']);

export function registerCommand(
  pi: ExtensionAPI,
  activation: Activation,
  openWorkbench: (ctx: ExtensionContext) => Workbench,
  askToRun: Trust['askToRun'],
): void {
  pi.registerCommand('pi-dev', {
    description: 'Build and check pi resources',
    getArgumentCompletions: (prefix) => {
      const matches = COMPLETIONS.filter(({ value }) =>
        value.startsWith(prefix),
      );
      return matches.length > 0
        ? matches.map((item) => ({ ...item, label: item.value }))
        : null;
    },
    handler: async (input, ctx) => {
      const [name, ...args] = input.split(/\s+/).filter(Boolean);
      const command = SLASH_COMMANDS.find(
        (candidate) => candidate.name === name,
      );
      if (!ctx.hasUI && command && !SILENT_COMMANDS.has(command.name)) {
        throw new UsageError(
          `/pi-dev ${command.name} needs an interactive session; doctor, check and most others also work as pi-dev on the command line`,
        );
      }
      try {
        const result = command
          ? await command.run({
              pi,
              ctx,
              args,
              activation,
              bench: openWorkbench(ctx),
              askToRun: (dir) => askToRun(ctx, dir),
            })
          : overview(activation.isActive(ctx));
        if (result) {
          ctx.ui.notify(
            renderText(result),
            hasFailed(result) ? 'error' : 'info',
          );
        }
      } catch (error) {
        if (!ctx.hasUI) {
          throw error;
        }
        ctx.ui.notify(
          error instanceof Error ? error.message : String(error),
          'error',
        );
      }
    },
  });
}

const overview = (isActive: boolean): CommandResult => ({
  text: [
    `pi-dev is ${isActive ? 'on' : 'off'} here.`,
    ...COMPLETIONS.map(
      ({ value, description }) => `/pi-dev ${value}: ${description}`,
    ),
  ].join('\n'),
});
