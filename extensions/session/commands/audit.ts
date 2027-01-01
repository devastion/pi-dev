import { audit } from '../../runtime/audit-process.ts';
import { withCancel } from './cancel.ts';
import type { SlashCommand } from './command.ts';

export const auditCommand: SlashCommand = {
  name: 'audit',
  description:
    '<source>: inspect a package before you install it; runs nothing from it',
  run: async ({ ctx, args, bench }) => {
    return withCancel(ctx, 'Auditing the package…', (signal) =>
      audit(bench.cwd, args.length > 0 ? [args.join(' ')] : [], {
        launcher: bench.pi.launcher,
        signal,
      }),
    );
  },
};
