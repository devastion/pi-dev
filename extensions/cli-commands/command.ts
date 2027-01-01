import type { ParseArgsOptionsConfig } from 'node:util';
import type { CommandResult, Workbench } from '../commands.ts';
import type { RunningPi } from '../runtime/running-pi.ts';

export interface CliCall {
  cwd: string;
  args: Array<string>;
  text: (option: string) => string | undefined;
  flag: (option: string) => boolean;
  list: (option: string) => Array<string>;
  findPi: () => Promise<RunningPi>;
  openWorkbench: () => Promise<Workbench>;
}

export interface CliCommand {
  name: string;
  usage: string;
  description: string;
  options?: ParseArgsOptionsConfig;
  runsProjectCode?: boolean;
  run: (call: CliCall) => Promise<CommandResult>;
}
