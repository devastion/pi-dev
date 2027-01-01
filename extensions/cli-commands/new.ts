import { UsageError } from '../commands.ts';
import { create, parseRequest, rootsFor } from '../scaffold.ts';
import type { CliCommand } from './command.ts';

export const newCommand: CliCommand = {
  name: 'new',
  usage:
    'new <kind> <name> [--user] [--tested] | new mcp <name> [--user] (-- <command...> | --url <url> [--bearer-token-env-var <NAME>])',
  description:
    "Create an extension, skill, prompt, agent, theme or package, or add an MCP server. Goes into the enclosing pi package, otherwise into .pi/; --user means pi's user folder; --tested gives an extension or package a test",
  options: {
    user: { type: 'boolean' },
    tested: { type: 'boolean' },
    url: { type: 'string' },
    'bearer-token-env-var': { type: 'string' },
  },
  run: async ({ cwd, args, text, flag, openWorkbench }) => {
    const request = parseRequest(args, {
      tested: flag('tested'),
      url: text('url'),
      bearerTokenEnvVar: text('bearer-token-env-var'),
    });
    const roots = rootsFor(request.kind, cwd);
    const root = flag('user') ? roots.at(-1) : roots[0];
    if (!root) {
      throw new UsageError('No place to create it in');
    }
    return create(await openWorkbench(), request, root);
  },
};
