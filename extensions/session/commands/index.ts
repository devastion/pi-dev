import { offCommand, onCommand, reloadCommand } from './activation.ts';
import { auditCommand } from './audit.ts';
import {
  changelogCommand,
  checkCommand,
  doctorCommand,
  loadCommand,
} from './checks.ts';
import type { SlashCommand } from './command.ts';
import { costCommand } from './cost.ts';
import { evalsCommand } from './evals.ts';
import { importCommand } from './import.ts';
import { explainCommand } from './explain.ts';
import { fixCommand } from './fix.ts';
import { newCommand } from './new.ts';
import { promptCommand } from './prompt.ts';
import { releaseCommand } from './release.ts';
import { scanCommand } from './scan.ts';
import { sessionsCommand } from './sessions.ts';
import { traceCommand } from './trace.ts';
import { triggersCommand } from './triggers.ts';
import { tuiCommand } from './tui.ts';
import { typesCommand, upgradeCommand } from './upgrade.ts';

export const SLASH_COMMANDS: Array<SlashCommand> = [
  onCommand,
  offCommand,
  scanCommand,
  newCommand,
  importCommand,
  costCommand,
  sessionsCommand,
  promptCommand,
  explainCommand,
  doctorCommand,
  checkCommand,
  fixCommand,
  loadCommand,
  traceCommand,
  tuiCommand,
  releaseCommand,
  auditCommand,
  triggersCommand,
  evalsCommand,
  changelogCommand,
  upgradeCommand,
  reloadCommand,
  typesCommand,
];
