import { AUDIT_FROM_VARIABLE, auditInThisProcess } from '../audit.ts';
import { audit } from '../runtime/audit-process.ts';
import { untilInterrupted } from '../runtime/child-processes.ts';
import type { CliCommand } from './command.ts';

export const auditCommand: CliCommand = {
  name: 'audit',
  usage: 'audit <source>',
  description:
    'Inspect a pi package before you install it: npm:<name>[@version], a git URL, a folder or a .tgz. Runs nothing from it',
  run: async ({ cwd, args }) => {
    const from = process.env[AUDIT_FROM_VARIABLE];
    const [given] = args;
    if (from !== undefined && given !== undefined) {
      return auditInThisProcess(from, given);
    }
    return untilInterrupted((signal) => audit(cwd, args, { signal }));
  },
};
