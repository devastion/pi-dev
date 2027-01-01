import type { ResourceKind } from './pi-files.ts';

export type InventoryKind = ResourceKind | 'mcp-server' | 'instructions';
export type InventoryScope =
  | 'user'
  | 'project'
  | 'package'
  | 'shared'
  | 'temporary';
export type InventoryStatus = 'active' | 'disabled' | 'shadowed' | 'untrusted';

export interface InventoryItem {
  kind: InventoryKind;
  name: string;
  path: string;
  scope: InventoryScope;
  source: string;
  status: InventoryStatus;
  shadowedBy?: string | undefined;
  packageRoot?: string | undefined;
}

export interface MissingSource {
  settingsFile: string;
  setting: 'packages' | 'extensions' | 'skills' | 'prompts' | 'themes';
  value: string;
  installedVersion?: string;
}

export interface Inventory {
  items: Array<InventoryItem>;
  missing: Array<MissingSource>;
}

export interface InstalledPackage {
  source: string;
  root: string;
  scope: 'user' | 'project';
}

export type UnloadableFile = Pick<
  InventoryItem,
  'kind' | 'path' | 'scope' | 'source' | 'packageRoot'
>;

export interface LoadedSetup extends Inventory {
  packages: Array<InstalledPackage>;
  unloadable: Array<UnloadableFile>;
}

export interface InventoryRequest {
  cwd: string;
  agentDir: string;
  projectTrusted: boolean;
}

export const INVENTORY_REQUEST_VARIABLE = 'PI_DEV_INVENTORY';

export const isLocalSource = (source: string): boolean =>
  !/^(?:npm|git|github|https?|ssh|builtin):/.test(source.trim());
