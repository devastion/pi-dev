import { parseArgs } from 'node:util';
import { withFileMutationQueue } from '@earendil-works/pi-coding-agent';
import type { ExtensionCommandContext } from '@earendil-works/pi-coding-agent';
import { UsageError } from '../../commands.ts';
import type { PiRoot } from '../../pi-files.ts';
import { create, parseRequest, rootsFor } from '../../scaffold.ts';
import type { SlashCommand } from './command.ts';

export const newCommand: SlashCommand = {
  name: 'new',
  description:
    'extension|skill|prompt|agent|theme|package|mcp <name>: create one',
  run: async ({ ctx, args, bench }) => {
    const request = parseSlashRequest(args);
    const root = await chooseRoot(request.kind, ctx);
    return root
      ? create(bench, request, root, withFileMutationQueue)
      : { text: 'Nothing was created.' };
  },
};

function parseSlashRequest(args: Array<string>) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      tested: { type: 'boolean' },
      url: { type: 'string' },
      'bearer-token-env-var': { type: 'string' },
    },
  });
  if (args.some((arg) => /^["']|["']$/.test(arg))) {
    throw new UsageError(
      '/pi-dev new splits at spaces and does not read quotes. Leave them out, or use "pi mcp add" in a shell.',
    );
  }
  return parseRequest(positionals, {
    tested: values.tested,
    url: values.url,
    bearerTokenEnvVar: values['bearer-token-env-var'],
  });
}

async function chooseRoot(
  kind: string,
  { cwd, ui, hasUI }: ExtensionCommandContext,
): Promise<PiRoot | undefined> {
  const roots = rootsFor(kind, cwd);
  if (kind === 'package' || !hasUI) {
    return roots[0];
  }
  const labels = roots.map(({ scope, dir }) => `${scope}: ${dir}`);
  const choice = await ui.select(`Where should the ${kind} go?`, labels);
  return roots.find((_root, index) => labels[index] === choice);
}
