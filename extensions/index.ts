import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import type {
  ExtensionAPI,
  ExtensionContext,
} from '@earendil-works/pi-coding-agent';
import { checkContext } from './commands.ts';
import type { Workbench } from './commands.ts';
import { registerActivation } from './session/activation.ts';
import { checkChanges, checkReadable } from './session/check-changes.ts';
import { changedPiFile } from './session/changed-files.ts';
import { registerCommand } from './session/command.ts';
import { registerEditCheck } from './session/edit-check.ts';
import { registerFinishGate } from './session/finish-gate.ts';
import { registerReloadOffer } from './session/reload-offer.ts';
import type { Changes } from './session/snapshot.ts';
import { registerTool, TOOL_NAME } from './session/tool.ts';
import { registerTrust } from './session/trust.ts';
import { hasErrors } from './findings.ts';
import type { Finding } from './findings.ts';
import { readListedPaths } from './listed-paths.ts';
import { buildInventory } from './runtime/build-inventory.ts';
import { agentDir, isWithin } from './paths.ts';
import { findActiveRoots, findPiRoots } from './pi-files.ts';
import type { PiFile, PiFileKind, PiRoot } from './pi-files.ts';
import { findDownload, findPiTypes } from './runtime/pi-types.ts';
import { runningPi } from './runtime/running-pi.ts';
import { readPiDevSettings } from './settings.ts';
import type { PiDevSettings } from './settings.ts';

export default function piDev(pi: ExtensionAPI): void {
  const running = runningPi();
  const trust = registerTrust(pi);
  const openWorkbench = (ctx: ExtensionContext): Workbench => ({
    cwd: ctx.cwd,
    pi: running,
    types: trust.mayRun(ctx, ctx.cwd)
      ? findPiTypes(running.version, ctx.cwd)
      : findDownload(running.version),
    isProjectTrusted: ctx.isProjectTrusted(),
    inventory: () =>
      buildInventory({
        cwd: ctx.cwd,
        agentDir: agentDir(),
        projectTrusted: ctx.isProjectTrusted(),
      }),
  });
  const activation = registerActivation(pi, {
    isPiWork,
    toolNames: [TOOL_NAME],
  });

  const reload = registerReloadOffer(pi, 'pi-dev reload');
  const wantsReload = (file: PiFile, ctx: ExtensionContext) =>
    activation.isActive(ctx) &&
    settings(ctx).offerReload &&
    (isLoaded(pi, file.root, ctx) || isListed(file, ctx));

  registerTool(pi, (ctx) => ({
    ...openWorkbench(ctx),
    askToRun: (dir) => trust.askToRun(ctx, dir),
  }));
  registerCommand(pi, activation, openWorkbench, trust.askToRun);

  pi.on('before_agent_start', ({ systemPromptOptions }, ctx) => {
    if (activation.isActive(ctx)) {
      systemPromptOptions.sections['pi-dev'] =
        `This session works on resources of the pi coding agent. Take facts about pi from the installed version ${running.version}, not from memory: its docs are in ${join(running.packageDir, 'docs')}.`;
    }
  });

  const editCheck = registerEditCheck(pi, {
    isEnabled: (ctx) => activation.isActive(ctx) && settings(ctx).checkEdits,
    check: (file, ctx) => checkReadable(file, checkContext(openWorkbench(ctx))),
  });

  const checkChangedFiles = (
    files: Array<PiFile>,
    ctx: ExtensionContext,
  ): Array<Finding> => {
    const reloaded = files.filter(({ kind }) => RELOADED_KINDS.has(kind));
    if (reloaded.some((file) => wantsReload(file, ctx))) {
      reload.offer();
    }
    const context = checkContext(openWorkbench(ctx));
    return files
      .flatMap((file) => checkReadable(file, context))
      .filter((finding) => !editCheck.wasShown(finding));
  };

  const checkChangedExtensions = async (
    { paths, extensions }: Changes,
    ctx: ExtensionContext,
  ): Promise<Array<Finding>> => {
    if (extensions.length === 0) {
      return [];
    }
    const loaded = extensions.filter((file) => wantsReload(file, ctx));
    for (const { path } of loaded) {
      reload.holdFor(path);
    }
    const { findings, isLoadTested } = await checkChanges(
      pi,
      running,
      trust,
      extensions,
      ctx,
    );
    if (isLoadTested && !hasErrors(findings)) {
      reload.release([...paths, ...extensions.map(({ path }) => path)]);
      if (loaded.length > 0) {
        reload.offer();
      }
    }
    return findings;
  };

  registerFinishGate(pi, {
    mayRecord: (ctx) => settings(ctx).checkBeforeFinish,
    isEnabled: (ctx) =>
      activation.isActive(ctx) && settings(ctx).checkBeforeFinish,
    check: async (changes, ctx) => [
      ...checkChangedFiles(changes.files, ctx),
      ...(await checkChangedExtensions(changes, ctx)),
    ],
  });

  pi.on('tool_result', (event, ctx) => {
    if (!activation.isActive(ctx)) {
      return;
    }
    const file = changedPiFile(event, ctx.cwd);
    if (!file || !wantsReload(file, ctx)) {
      return;
    }
    if (file.kind === 'extension') {
      if (settings(ctx).checkBeforeFinish) {
        reload.holdFor(file.path);
      }
    } else if (RELOADED_KINDS.has(file.kind)) {
      reload.offer();
    }
  });
}

const RELOADED_KINDS = new Set<PiFileKind>([
  'skill',
  'prompt',
  'theme',
  'settings',
  'keybindings',
  'mcp',
  'instructions',
]);

function isLoaded(
  pi: ExtensionAPI,
  { scope, dir }: PiRoot,
  ctx: ExtensionContext,
): boolean {
  const project = join(ctx.cwd, '.pi');
  if (
    isWithin(agentDir(), dir) ||
    (isWithin(project, dir) && ctx.isProjectTrusted())
  ) {
    return true;
  }
  if (scope === 'project') {
    return false;
  }
  return [...pi.getAllTools(), ...pi.getCommands()].some(({ sourceInfo }) =>
    isWithin(dir, sourceInfo.path),
  );
}

function isListed({ path }: PiFile, ctx: ExtensionContext): boolean {
  return (
    existsSync(path) &&
    readListedPaths(ctx.cwd, ctx.isProjectTrusted()).files.has(
      realpathSync(path),
    )
  );
}

const settings = (ctx: ExtensionContext): PiDevSettings =>
  readPiDevSettings(ctx.cwd, ctx.isProjectTrusted());

function isPiWork(cwd: string): boolean {
  return (
    findPiRoots(cwd).some(({ scope }) => scope !== 'shared') ||
    findActiveRoots(cwd).some(({ scope }) => scope === 'project')
  );
}
