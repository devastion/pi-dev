import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import {
  loadProjectContextFiles,
  parseFrontmatter,
} from '@earendil-works/pi-coding-agent';
import type {
  InstalledPackage,
  InventoryItem,
  InventoryRequest,
} from '../inventory.ts';
import { asObject, isObject, parseJson } from '../json.ts';
import type { JsonObject } from '../json.ts';
import { listPiFiles, SYSTEM_PROMPT_FILES } from '../pi-files.ts';
import type { PiRoot } from '../pi-files.ts';

export function listContextItems(
  request: InventoryRequest,
  packages: Array<InstalledPackage>,
): Array<InventoryItem> {
  return [
    ...agentItems(request, packages),
    ...mcpItems(request),
    ...instructionItems(request),
  ];
}

function agentItems(
  { cwd, agentDir, projectTrusted }: InventoryRequest,
  packages: Array<InstalledPackage>,
): Array<InventoryItem> {
  const project = join(cwd, '.pi');
  const folders: Array<{
    root: PiRoot;
    source: string;
    isProject: boolean;
  }> = [
    {
      root: { scope: 'user', dir: agentDir },
      source: 'auto',
      isProject: false,
    },
    ...(project === dirname(agentDir)
      ? []
      : [
          {
            root: { scope: 'project' as const, dir: project },
            source: 'auto',
            isProject: true,
          },
        ]),
    ...packages.map(({ source, root, scope }) => ({
      root: { scope: 'package' as const, dir: root },
      source,
      isProject: scope === 'project',
    })),
  ];
  return folders.flatMap(({ root, source, isProject }) =>
    listPiFiles(root).flatMap(({ kind, path }): Array<InventoryItem> => {
      const name = kind === 'agent' ? frontmatterName(path) : undefined;
      return name === undefined
        ? []
        : [
            {
              kind: 'agent',
              name,
              path,
              scope: root.scope,
              source,
              status: isProject && !projectTrusted ? 'untrusted' : 'active',
              packageRoot: root.scope === 'package' ? root.dir : undefined,
            },
          ];
    }),
  );
}

function frontmatterName(path: string): string | undefined {
  try {
    const { frontmatter } = parseFrontmatter(readFileSync(path, 'utf8'));
    return typeof frontmatter.name === 'string' ? frontmatter.name : undefined;
  } catch {
    return undefined;
  }
}

function mcpItems({
  cwd,
  agentDir,
  projectTrusted,
}: InventoryRequest): Array<InventoryItem> {
  const userFile = join(agentDir, 'mcp.json');
  const projectFile = join(cwd, '.pi', 'mcp.json');
  const userServers = readServers(userFile);
  const projectServers = readServers(projectFile);
  const replacements = new Map(
    projectServers.filter(([, server]) => isDefinition(server)),
  );
  const overrides = new Map(
    projectTrusted
      ? projectServers.filter(([, server]) => !isDefinition(server))
      : [],
  );
  return [
    ...userServers
      .filter(([, server]) => isDefinition(server))
      .map(([name, server]): InventoryItem => {
        const merged = serverItem(name, userFile, 'user', {
          ...server,
          ...overrides.get(name),
        });
        return projectTrusted && replacements.has(name)
          ? { ...merged, status: 'shadowed', shadowedBy: projectFile }
          : merged;
      }),
    ...[...replacements].map(([name, server]): InventoryItem => {
      const declared = serverItem(name, projectFile, 'project', server);
      return projectTrusted ? declared : { ...declared, status: 'untrusted' };
    }),
  ];
}

function serverItem(
  name: string,
  path: string,
  scope: 'user' | 'project',
  server: JsonObject,
): InventoryItem {
  return {
    kind: 'mcp-server',
    name,
    path,
    scope,
    source: 'auto',
    status: server.enabled === false ? 'disabled' : 'active',
  };
}

function readServers(path: string): Array<[string, JsonObject]> {
  if (!existsSync(path)) {
    return [];
  }
  try {
    const { mcpServers } = asObject(parseJson(readFileSync(path, 'utf8')));
    return Object.entries(asObject(mcpServers)).flatMap(
      ([name, server]): Array<[string, JsonObject]> =>
        isObject(server) ? [[name, server]] : [],
    );
  } catch {
    return [];
  }
}

const isDefinition = ({ command, url, type }: JsonObject): boolean =>
  command !== undefined || url !== undefined || type !== undefined;

function instructionItems({
  cwd,
  agentDir,
  projectTrusted,
}: InventoryRequest): Array<InventoryItem> {
  return [
    ...loadProjectContextFiles({ cwd, agentDir }).map(({ path }) =>
      instructionItem(path, dirname(path) === agentDir ? 'user' : 'project'),
    ),
    ...SYSTEM_PROMPT_FILES.flatMap((name): Array<InventoryItem> => {
      const projectFile = join(cwd, '.pi', name);
      const userFile = join(agentDir, name);
      const hasProjectFile = existsSync(projectFile);
      const replaced = hasProjectFile && projectTrusted;
      return [
        ...(hasProjectFile
          ? [
              {
                ...instructionItem(projectFile, 'project'),
                status: projectTrusted
                  ? ('active' as const)
                  : ('untrusted' as const),
              },
            ]
          : []),
        ...(existsSync(userFile)
          ? [
              replaced
                ? {
                    ...instructionItem(userFile, 'user'),
                    status: 'shadowed' as const,
                    shadowedBy: projectFile,
                  }
                : instructionItem(userFile, 'user'),
            ]
          : []),
      ];
    }),
  ];
}

function instructionItem(
  path: string,
  scope: 'user' | 'project',
): InventoryItem {
  return {
    kind: 'instructions',
    name: basename(path),
    path,
    scope,
    source: 'auto',
    status: 'active',
  };
}
