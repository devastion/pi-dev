import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { INVENTORY_REQUEST_VARIABLE } from '../inventory.ts';
import type { InventoryRequest, LoadedSetup } from '../inventory.ts';
import { asObject, parseJson } from '../json.ts';
import { buildInventory } from './build-inventory.ts';
import { runningPi } from './running-pi.ts';

type InventoryReport =
  | { inventory: LoadedSetup }
  | { inventoryError: string }
  | undefined;

export default function probe(pi: ExtensionAPI): void {
  pi.registerCommand('pi-dev-probe', {
    description: 'Report registered tools',
    handler: async (_args, ctx) => {
      const tools = pi
        .getAllTools()
        .filter((tool) => tool.sourceInfo.source !== 'builtin')
        .map((tool) => tool.name);
      const report = await inventoryReport();
      ctx.ui.notify(
        `pi-dev-probe:${JSON.stringify({ pi: runningPi(), tools, ...report })}`,
      );
    },
  });
}

async function inventoryReport(): Promise<InventoryReport> {
  const source = process.env[INVENTORY_REQUEST_VARIABLE];
  if (source === undefined) {
    return undefined;
  }
  try {
    const request = parseRequest(source);
    letPiAskBeforeInstalling();
    return { inventory: await buildInventory(request) };
  } catch (error) {
    return {
      inventoryError: error instanceof Error ? error.message : String(error),
    };
  }
}

function letPiAskBeforeInstalling(): void {
  delete process.env.PI_OFFLINE;
}

function parseRequest(source: string): InventoryRequest {
  const { cwd, agentDir, projectTrusted } = asObject(parseJson(source));
  if (
    typeof cwd !== 'string' ||
    typeof agentDir !== 'string' ||
    typeof projectTrusted !== 'boolean'
  ) {
    throw new TypeError(
      'the inventory request needs cwd, agentDir and projectTrusted',
    );
  }
  return { cwd, agentDir, projectTrusted };
}
