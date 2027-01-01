import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { checkFiles } from '../checks/index.ts';
import type { CheckContext } from '../checks/index.ts';
import { UsageError } from '../commands.ts';
import type { CommandResult } from '../commands.ts';
import { error, warning } from '../findings.ts';
import type { Finding } from '../findings.ts';
import { agentDir, resolveUserPath } from '../paths.ts';
import { planAgents } from './agents.ts';
import { planMcp } from './mcp.ts';
import { mergePlans, withoutTaken } from './plan.ts';
import type { Conversion, ImportPlan, ImportSource, Write } from './plan.ts';
import { planPrompts } from './prompts.ts';
import { planSkills } from './skills.ts';
import { planInstructions, readClaudeSettings } from './unconverted.ts';

export function parseImportRequest(
  cwd: string,
  what: Array<string>,
  { from, isUser }: { from: string | undefined; isUser: boolean },
): ImportSource {
  if (what.length !== 1 || what[0] !== 'claude') {
    throw new UsageError('import needs what to import from: import claude');
  }
  const folder =
    from === undefined
      ? isUser
        ? join(homedir(), '.claude')
        : cwd
      : resolveUserPath(cwd, from);
  if (from !== undefined && !existsSync(folder)) {
    throw new UsageError(`${from} does not exist`);
  }
  const target = isUser
    ? { scope: 'user' as const, dir: agentDir() }
    : { scope: 'project' as const, dir: join(cwd, '.pi') };
  if (
    !isUser &&
    (isSameFolder(folder, homedir()) ||
      isSameFolder(target.dir, dirname(agentDir())))
  ) {
    throw new UsageError(
      "The home folder holds your own Claude Code configuration, not a project's. Use --user.",
    );
  }
  return {
    cwd,
    from: folder,
    claudeDir: isUser ? folder : join(folder, '.claude'),
    isUser,
    target,
  };
}

export function planClaudeImport(source: ImportSource): ImportPlan {
  const settings = readClaudeSettings(source);
  return withoutTaken(
    source,
    mergePlans(
      planSkills(source),
      planPrompts(source),
      planAgents(source),
      planMcp(source, settings.disabledServers),
      planInstructions(source),
      settings.plan,
    ),
  );
}

export function describeImport(
  { from, target }: ImportSource,
  { conversions, findings, kept }: ImportPlan,
): CommandResult {
  const lines = [
    ...conversions.map(
      (conversion) => `- ${conversion.source} -> ${conversion.target}`,
    ),
    ...kept.map((line) => `- ${line}`),
  ];
  const all = [
    ...findings,
    ...conversions.flatMap((conversion) => conversion.findings),
  ];
  return {
    heading:
      lines.length === 0 && all.length === 0
        ? `No Claude Code configuration to convert in ${from}.`
        : [`Import from ${from} into ${target.dir}:`, ...lines].join('\n'),
    ...(all.length > 0 ? { findings: all } : null),
  };
}

export async function applyImport(
  plan: ImportPlan,
  context: CheckContext,
): Promise<CommandResult> {
  const written: Array<Conversion> = [];
  const failures: Array<Finding> = [];
  for (const conversion of plan.conversions) {
    const failure = writeConversion(conversion);
    if (failure) {
      failures.push(failure);
    } else {
      written.push(conversion);
    }
  }
  const findings = [
    ...plan.findings,
    ...written.flatMap((conversion) => conversion.findings),
    ...failures,
    ...(await checkFiles(
      written.map(({ file }) => file),
      context,
    )),
  ];
  const hasSkills = written.some(({ file }) => file.kind === 'skill');
  return {
    heading: [
      written.length === 0 ? 'Nothing was written.' : 'Written:',
      ...written.map(({ target }) => `- ${target}`),
      ...plan.kept.map((line) => `- ${line}`),
    ].join('\n'),
    findings,
    ...(written.length > 0
      ? {
          text: [
            'Run /reload in pi to load them.',
            ...(hasSkills
              ? [
                  'To share skills with other tools, move them into .agents/skills/, which pi reads too.',
                ]
              : []),
          ].join('\n'),
        }
      : null),
  };
}

export function withoutUntrustedMcp(plan: ImportPlan): ImportPlan {
  const conversions = plan.conversions.filter(
    ({ file }) => file.kind !== 'mcp',
  );
  const untrusted = plan.conversions
    .filter(({ file }) => file.kind === 'mcp')
    .map(({ source }) =>
      warning(
        'import-mcp-untrusted',
        source,
        'its servers start programs in pi and the project is not trusted, so they were not converted; trust it with /trust and import again',
      ),
    );
  return {
    ...plan,
    conversions,
    findings: [...plan.findings, ...untrusted],
  };
}

function writeConversion({ source, writes }: Conversion): Finding | undefined {
  try {
    for (const write of writes) {
      writeNew(write);
    }
    return undefined;
  } catch (error_) {
    const reason = error_ instanceof Error ? error_.message : String(error_);
    return error(
      'import-write-failed',
      source,
      `was not converted completely: ${reason}. Remove what was written and import again`,
    );
  }
}

function writeNew(write: Write): void {
  mkdirSync(dirname(write.path), { recursive: true });
  if ('content' in write) {
    writeFileSync(write.path, write.content, { flag: 'wx' });
  } else {
    copyFileSync(write.copyOf, write.path, constants.COPYFILE_EXCL);
  }
}

const isSameFolder = (a: string, b: string): boolean =>
  existsSync(a) && existsSync(b) && realpathSync(a) === realpathSync(b);
