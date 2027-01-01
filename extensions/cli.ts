#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { ParseArgsOptionsConfig } from 'node:util';
import type { CliCall } from './cli-commands/command.ts';
import { CLI_COMMANDS } from './cli-commands/index.ts';
import { UsageError } from './commands.ts';
import type { CommandResult, Workbench } from './commands.ts';
import { projectTrust } from './describe-setup.ts';
import { error } from './findings.ts';
import { ancestors } from './paths.ts';
import {
  githubError,
  hasFailed,
  renderGithub,
  renderJson,
  renderJsonError,
  renderText,
  stopCommands,
} from './render.ts';
import { exitOnSignals } from './runtime/child-processes.ts';
import { findPi, openPi } from './runtime/find-pi.ts';
import {
  downloadPiTypes,
  findDownload,
  findPiTypes,
} from './runtime/pi-types.ts';

const USAGE = `Usage: pi-dev <command> [options]

${CLI_COMMANDS.map(({ usage, description }) => describe(usage, description)).join('\n')}

Options:
  --pi <command>      The pi to check against, instead of the one on PATH
  --approve           Trust this project for this run, like pi's own flag. Without it, or a saved trust
                      decision, or defaultProjectTrust "always", nothing of the project runs: not its pi,
                      TypeScript, extensions or npmCommand. load, trace, tui and release run the project's code anyway
  --download          Download pi's type files and TypeScript from npm when they are missing (about 200 MB)
  --json              Print one JSON document instead of text, also when the command could not run:
                      { ok, findings: [{ severity, code, file, line?, message, fixable }], heading?, text?, error? }
  --github            Also print the findings as GitHub Actions annotations, with paths from the repository root
  --help              Show this text

Exit codes: 0 no errors, 1 errors found, 2 the command could not run.`;

const OUTPUT_OPTIONS = {
  json: { type: 'boolean' },
  github: { type: 'boolean' },
} satisfies ParseArgsOptionsConfig;

const cwd = process.cwd();
const { json, github } = parseArgs({
  strict: false,
  options: OUTPUT_OPTIONS,
}).values;

exitOnSignals();

try {
  const result = await main();
  console.log(render(result));
  process.exitCode = hasFailed(result) ? 1 : 0;
} catch (error_) {
  if (!(error_ instanceof Error)) {
    throw error_;
  }
  if (json) {
    console.log(renderJsonError(error_.message));
  } else {
    if (github) {
      console.log(githubError(error_.message));
    }
    console.error(github ? stopCommands(error_.message) : error_.message);
  }
  process.exitCode = 2;
}

function render(result: CommandResult): string {
  if (json) {
    return renderJson(result);
  }
  return github ? renderGithub(result, repositoryRoot()) : renderText(result);
}

function repositoryRoot(): string {
  return ancestors(cwd).find((dir) => existsSync(join(dir, '.git'))) ?? cwd;
}

async function main(): Promise<CommandResult> {
  const options: ParseArgsOptionsConfig = Object.fromEntries([
    ...CLI_COMMANDS.flatMap((command) => Object.entries(command.options ?? {})),
    ['pi', { type: 'string' }],
    ['download', { type: 'boolean' }],
    ['approve', { type: 'boolean' }],
    ['help', { type: 'boolean' }],
    ...Object.entries(OUTPUT_OPTIONS),
  ]);
  const parsed = parseArgs({ allowPositionals: true, options });
  const { positionals } = parsed;
  const values = new Map<string, unknown>(Object.entries(parsed.values));
  if (json && github) {
    throw new UsageError('--json and --github cannot be combined');
  }
  if (values.get('help') === true) {
    return { text: USAGE };
  }
  const [name, ...args] = positionals;
  const command = CLI_COMMANDS.find((candidate) => candidate.name === name);
  if (!command) {
    throw new UsageError(USAGE);
  }
  const text: CliCall['text'] = (option) => {
    const value = values.get(option);
    return typeof value === 'string' ? value : undefined;
  };
  const flag: CliCall['flag'] = (option) => values.get(option) === true;
  const list: CliCall['list'] = (option) => {
    const value = values.get(option);
    return Array.isArray(value) ? value.map(String) : [];
  };
  const isProjectTrusted =
    flag('approve') || command.runsProjectCode === true
      ? true
      : projectTrust(cwd);
  return command.run({
    cwd,
    args,
    text,
    flag,
    list,
    findPi: () => findPi(cwd, text('pi'), isProjectTrusted === true),
    openWorkbench: () =>
      openWorkbench(text('pi'), flag('download'), isProjectTrusted),
  });
}

function describe(usage: string, description: string): string {
  return usage.length < 20
    ? `  ${usage.padEnd(20)}${description}`
    : `  ${usage}\n${' '.repeat(22)}${description}`;
}

async function openWorkbench(
  command: string | undefined,
  download: boolean,
  isProjectTrusted: boolean | undefined,
): Promise<Workbench> {
  const opened = await openPi(cwd, command, isProjectTrusted === true);
  const bench = { cwd, ...opened, isProjectTrusted };
  const { version } = opened.pi;
  const types =
    isProjectTrusted === true
      ? findPiTypes(version, cwd)
      : findDownload(version);
  if (types || !download) {
    return { ...bench, types };
  }
  try {
    return { ...bench, types: await downloadPiTypes(version) };
  } catch (error_) {
    const reason = error_ instanceof Error ? error_.message : String(error_);
    return {
      ...bench,
      types: undefined,
      failedDownload: error('download-failed', 'download', reason),
    };
  }
}
