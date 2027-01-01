import type {
  ExtensionAPI,
  ExtensionCommandContext,
} from '@earendil-works/pi-coding-agent';
import { UsageError } from '../../commands.ts';
import type { CommandResult, Workbench } from '../../commands.ts';
import type { Activation } from '../activation.ts';

export interface SlashCall {
  pi: ExtensionAPI;
  ctx: ExtensionCommandContext;
  args: Array<string>;
  activation: Activation;
  bench: Workbench;
  askToRun: (dir: string) => Promise<boolean>;
}

export interface SlashCommand {
  name: string;
  completions?: Array<{ value: string; description: string }>;
  description: string;
  run: (call: SlashCall) => Promise<CommandResult | undefined>;
}

export function requireUi(
  { hasUI }: ExtensionCommandContext,
  name: string,
): void {
  if (!hasUI) {
    throw new UsageError(`/pi-dev ${name} needs an interactive session`);
  }
}
