import { auditCommand } from './audit.ts';
import { changelogCommand } from './changelog.ts';
import { checkCommand } from './check.ts';
import type { CliCommand } from './command.ts';
import { doctorCommand } from './doctor.ts';
import { evalsCommand } from './evals.ts';
import { importCommand } from './import.ts';
import { explainCommand } from './explain.ts';
import { loadCommand } from './load.ts';
import { newCommand } from './new.ts';
import { releaseCommand } from './release.ts';
import { traceCommand } from './trace.ts';
import { triggersCommand } from './triggers.ts';
import { tuiCommand } from './tui.ts';

export const CLI_COMMANDS: Array<CliCommand> = [
  checkCommand,
  loadCommand,
  doctorCommand,
  explainCommand,
  newCommand,
  importCommand,
  triggersCommand,
  evalsCommand,
  changelogCommand,
  releaseCommand,
  auditCommand,
  traceCommand,
  tuiCommand,
];
