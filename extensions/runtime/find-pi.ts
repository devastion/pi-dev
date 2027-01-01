import { existsSync, realpathSync, statSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { formatFindings } from '../findings.ts';
import type { InventoryRequest, LoadedSetup } from '../inventory.ts';
import { agentDir, ancestors } from '../paths.ts';
import { loadCheck } from './load-check.ts';
import type { RunningPi } from './running-pi.ts';

export interface OpenedPi {
  pi: RunningPi;
  inventory: () => Promise<LoadedSetup>;
}

export async function findPi(
  cwd: string,
  command?: string,
  mayUseProjectPi = false,
  signal?: AbortSignal,
): Promise<RunningPi> {
  return identifyPi(choosePi(cwd, command, mayUseProjectPi), signal);
}

export async function openPi(
  cwd: string,
  command: string | undefined,
  isProjectTrusted: boolean,
): Promise<OpenedPi> {
  const chosen = choosePi(cwd, command, isProjectTrusted);
  const request = {
    cwd,
    agentDir: agentDir(),
    projectTrusted: isProjectTrusted,
  };
  return {
    pi: await identifyPi(chosen),
    inventory: () => askForInventory(chosen, request),
  };
}

function choosePi(
  cwd: string,
  command: string | undefined,
  mayUseProjectPi: boolean,
): string {
  const projectBins = ancestors(cwd).map((dir) =>
    join(dir, 'node_modules', '.bin'),
  );
  const chosen =
    resolveCommand(cwd, command) ??
    findIn(
      pathFolders().filter(
        (dir) =>
          mayUseProjectPi || !projectBins.map(realPath).includes(realPath(dir)),
      ),
    );
  if (chosen) {
    return chosen;
  }
  const projectPi = findIn(projectBins);
  if (projectPi && mayUseProjectPi) {
    return projectPi;
  }
  throw new Error(
    projectPi
      ? "No pi outside this project is on PATH, and the pi in this project's node_modules runs only when the project is trusted. Pass --approve, or --pi <command>."
      : 'pi is not on PATH. Install it, or pass --pi <command>.',
  );
}

async function identifyPi(
  command: string,
  signal?: AbortSignal,
): Promise<RunningPi> {
  const report = await loadCheck([], { command, args: [] }, { signal });
  if (!report.pi) {
    throw new Error(
      `${command} did not start as pi 1.12 or later.\n${formatFindings(report.findings)}`,
    );
  }
  return report.pi;
}

async function askForInventory(
  command: string,
  request: InventoryRequest,
): Promise<LoadedSetup> {
  const { inventory, inventoryError, findings } = await loadCheck(
    [],
    { command, args: [] },
    { inventoryOf: request },
  );
  if (inventory) {
    return inventory;
  }
  throw new Error(
    inventoryError ??
      (findings.map(({ message }) => message).join('\n') ||
        'pi sent no inventory'),
  );
}

function resolveCommand(cwd: string, command?: string): string | undefined {
  return command?.includes('/') ? resolve(cwd, command) : command;
}

function pathFolders(): Array<string> {
  return (process.env.PATH ?? '').split(delimiter).filter(Boolean);
}

function findIn(folders: Array<string>): string | undefined {
  return folders.map((dir) => join(dir, 'pi')).find(isFile);
}

function realPath(path: string): string {
  return existsSync(path) ? realpathSync(path) : resolve(path);
}

function isFile(path: string): boolean {
  return existsSync(path) && statSync(path).isFile();
}
