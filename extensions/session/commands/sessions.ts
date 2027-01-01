import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type {
  ExtensionAPI,
  ExtensionCommandContext,
} from '@earendil-works/pi-coding-agent';
import { UsageError } from '../../commands.ts';
import { PACKAGE_ROOT } from '../../package-root.ts';
import { agentDir, resolveUserPath } from '../../paths.ts';
import { findInstructionFiles, readIfReadable } from '../../pi-files.ts';
import { readSessionFiles } from '../../runtime/session-files.ts';
import { describeSuggestions, mineSessions } from '../../session-mining.ts';
import type { CoveredBy } from '../../session-mining.ts';
import { readSettings } from '../../settings.ts';
import type { SlashCommand } from './command.ts';

const DEFAULT_DAYS = 90;

export const sessionsCommand: SlashCommand = {
  name: 'sessions',
  description:
    '[--all] [--days <n>]: requests and corrections you repeat in saved sessions, shown to you only',
  run: async ({ pi, ctx, args }) => {
    if (ctx.mode !== 'tui') {
      throw new UsageError(
        "/pi-dev sessions needs pi's terminal UI, because its output quotes your private sessions",
      );
    }
    const { all, days } = parseRequest(args);
    ctx.ui.setStatus('pi-dev', 'Reading saved sessions…');
    try {
      const defaultRoot = join(agentDir(), 'sessions');
      const { messages, brokenLines, unreadableFiles } = await readSessionFiles(
        {
          sessionDir: sessionDirOf(ctx) ?? defaultRoot,
          defaultRoot,
          cwd: all ? undefined : ctx.cwd,
          since: Date.now() - days * 86_400_000,
        },
      );
      return {
        text: describeSuggestions({
          ...mineSessions(messages, coveredBy(pi, ctx)),
          scope: all ? 'every folder' : 'this folder',
          days,
          brokenLines,
          unreadableFiles,
          userInstructionsFile: join(agentDir(), 'AGENTS.md'),
        }),
      };
    } finally {
      ctx.ui.setStatus('pi-dev', undefined);
    }
  },
};

function parseRequest(args: Array<string>): { all: boolean; days: number } {
  const { values } = parseArgs({
    args,
    options: { all: { type: 'boolean' }, days: { type: 'string' } },
  });
  const days = values.days === undefined ? DEFAULT_DAYS : Number(values.days);
  if (!Number.isInteger(days) || days < 1 || days > 100_000) {
    throw new UsageError('--days needs a whole number of days, such as 30');
  }
  return { all: values.all === true, days };
}

function sessionDirOf(ctx: ExtensionCommandContext): string | undefined {
  const own = ctx.sessionManager.getSessionDir();
  if (own) {
    return own;
  }
  const { sessionDir } = {
    ...readSettings(agentDir()),
    ...(ctx.isProjectTrusted() ? readSettings(join(ctx.cwd, '.pi')) : null),
  };
  const configured =
    process.env.PI_CODING_AGENT_SESSION_DIR ||
    (typeof sessionDir === 'string' ? sessionDir : undefined);
  return configured ? resolveUserPath(ctx.cwd, configured) : undefined;
}

function coveredBy(pi: ExtensionAPI, ctx: ExtensionCommandContext): CoveredBy {
  const commands = pi
    .getCommands()
    .filter(({ source }) => source !== 'extension');
  const loadedPrompts = commands.flatMap(({ source, sourceInfo }) =>
    source === 'prompt' ? [sourceInfo.path] : [],
  );
  return {
    templates: (cwd) =>
      [...loadedPrompts, ...promptFilesIn(join(cwd, '.pi', 'prompts'))].flatMap(
        templateText,
      ),
    generatedText: [PACKAGE_ROOT],
    resources: commands.map(
      ({ name, description = '' }) =>
        `${name.replace(/^skill:/, '')} ${description}`,
    ),
    instructions: (cwd) =>
      findInstructionFiles(cwd, cwd === ctx.cwd && ctx.isProjectTrusted()).map(
        ({ path }) => readIfReadable(path)?.toString('utf8') ?? '',
      ),
  };
}

function promptFilesIn(folder: string): Array<string> {
  try {
    return readdirSync(folder).flatMap((name) =>
      name.endsWith('.md') ? [join(folder, name)] : [],
    );
  } catch {
    return [];
  }
}

function templateText(path: string): Array<string> {
  const content = readIfReadable(path)?.toString('utf8');
  return content === undefined
    ? []
    : [content.replace(/^\uFEFF?---\r?\n[\s\S]*?\n---\r?\n/, '')];
}
