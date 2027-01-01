import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { asObject, isObject, isStringList, parseJson } from './json.ts';
import type { JsonObject, JsonValue } from './json.ts';

const RESOURCE_LISTS = ['extensions', 'skills', 'prompts', 'themes'] as const;

export type ResourceList = (typeof RESOURCE_LISTS)[number];

export interface PackageManifest {
  keywords: Array<string>;
  hasPiField: boolean;
  resources: Partial<Record<ResourceList, Array<string>>>;
  invalidLists: Array<ResourceList>;
  agents: Array<string>;
  isPrivate: boolean;
  dependencies: Array<string>;
}

export function readManifest(dir: string): PackageManifest | undefined {
  const path = join(dir, 'package.json');
  if (!existsSync(path)) {
    return undefined;
  }
  let manifest: JsonValue;
  try {
    manifest = parseJson(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
  if (!isObject(manifest)) {
    return undefined;
  }
  const pi = asObject(manifest.pi);
  const declared = RESOURCE_LISTS.filter((list) => pi[list] !== undefined);
  return {
    keywords: strings(manifest.keywords),
    hasPiField: isObject(manifest.pi),
    resources: Object.fromEntries(
      declared.map((list) => [list, strings(pi[list])]),
    ),
    invalidLists: declared.filter((list) => !isStringList(pi[list])),
    agents: [
      ...agentFolders(manifest['pi-subagents']),
      ...agentFolders(pi.subagents),
    ],
    isPrivate: manifest.private === true,
    dependencies: Object.keys(asObject(manifest.dependencies)),
  };
}

export function isPiPackage(dir: string): boolean {
  const manifest = readManifest(dir);
  return (
    manifest !== undefined &&
    (manifest.hasPiField || manifest.keywords.includes('pi-package'))
  );
}

const agentFolders = (value: JsonObject[string]): Array<string> =>
  strings(asObject(value).agents);

const strings = (value: JsonObject[string]): Array<string> =>
  isStringList(value) ? value : [];
