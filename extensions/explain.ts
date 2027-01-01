import { readFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import type {
  ExtensionAPI,
  SlashCommandInfo,
  ToolInfo,
} from '@earendil-works/pi-coding-agent';
import { closest } from './checks/closest.ts';
import { readFrontmatter } from './checks/frontmatter.ts';
import { readInventory, UsageError } from './commands.ts';
import type { CommandResult, Workbench } from './commands.ts';
import {
  explainSetting,
  isSetting,
  readSettingsFiles,
  readSettingsReference,
} from './explain-setting.ts';
import type { SettingContext, SettingsFile } from './explain-setting.ts';
import type {
  InstalledPackage,
  InventoryItem,
  InventoryKind,
  LoadedSetup,
  UnloadableFile,
} from './inventory.ts';
import { asObject, isObject, parseJson } from './json.ts';
import type { JsonObject } from './json.ts';
import { missingFinding, withoutCredentials } from './setup-checks.ts';

export interface SessionFacts {
  tools: Array<ToolInfo>;
  activeTools: Array<string>;
  commands: Array<SlashCommandInfo>;
  argv: Array<string>;
}

type QueryKind = InventoryKind | 'tool' | 'command' | 'setting';

interface Query {
  text: string;
  name: string;
  kind?: QueryKind;
}

const QUERY_KINDS = new Map<string, QueryKind>([
  ['extension', 'extension'],
  ['skill', 'skill'],
  ['prompt', 'prompt'],
  ['theme', 'theme'],
  ['agent', 'agent'],
  ['mcp', 'mcp-server'],
  ['mcp-server', 'mcp-server'],
  ['instructions', 'instructions'],
  ['tool', 'tool'],
  ['command', 'command'],
  ['setting', 'setting'],
]);

const FIRST_WINS =
  'pi keeps the first of a name: project settings entries, then project folders, then user settings entries, user folders and packages.';

const EMPTY_SETUP: LoadedSetup = {
  items: [],
  missing: [],
  packages: [],
  unloadable: [],
};

export const sessionFacts = (pi: ExtensionAPI): SessionFacts => ({
  tools: pi.getAllTools(),
  activeTools: pi.getActiveTools(),
  commands: pi.getCommands(),
  argv: process.argv.slice(2),
});

export async function explain(
  bench: Workbench,
  input: string,
  session?: SessionFacts,
): Promise<CommandResult> {
  const query = parseQuery(input);
  const { kind, name } = query;
  const isInventoryKind =
    kind !== 'tool' && kind !== 'command' && kind !== 'setting';
  const { inventory, failures } = isInventoryKind
    ? await readInventory(bench)
    : { inventory: EMPTY_SETUP, failures: [] };
  const settings: SettingContext = {
    version: bench.pi.version,
    reference: readSettingsReference(bench.pi.packageDir, bench.types?.piDir),
    files: readSettingsFiles(bench.cwd),
    isProjectTrusted: bench.isProjectTrusted === true,
  };
  const resources = explainResources(query, inventory, settings);
  const found = [
    ...resources,
    ...((kind === undefined || kind === 'setting') && isSetting(name, settings)
      ? [explainSetting(name, settings)]
      : []),
    ...(session ? explainRegistered(query, session, resources, settings) : []),
  ];
  const needsSession =
    !session && (kind === undefined || kind === 'tool' || kind === 'command');
  const isAnswered =
    found.length > 0 || (!session && (kind === 'tool' || kind === 'command'));
  const text = [
    ...(isAnswered
      ? found
      : [describeUnknown(query, inventory, settings, session)]),
    ...(needsSession
      ? [
          `Tools and commands were not searched, because that needs a running pi: use /pi-dev explain ${query.text} there.`,
        ]
      : []),
  ].join('\n\n');
  return {
    text: withoutCredentials(text),
    ...(failures.length > 0 ? { findings: failures } : null),
  };
}

function parseQuery(input: string): Query {
  const text = input.trim();
  if (!text) {
    throw new UsageError(
      'explain needs a name: of a skill, prompt, theme, extension, agent, MCP server, tool, command or setting. kind:name narrows it.',
    );
  }
  const bare = text.replace(/^\//, '');
  const [, prefix = '', rest = ''] = /^([a-z-]+):(.+)$/.exec(bare) ?? [];
  const kind = QUERY_KINDS.get(prefix);
  return kind ? { text, name: rest, kind } : { text, name: bare };
}

function explainResources(
  { kind, name }: Query,
  { items, missing, packages, unloadable }: LoadedSetup,
  settings: SettingContext,
): Array<string> {
  const ofKind = (candidate: InventoryKind) =>
    kind === undefined || kind === candidate;
  const candidates = items.filter(
    (item) => item.name === name && ofKind(item.kind),
  );
  return [
    ...candidates.map((item) =>
      describeCandidate(
        item,
        candidates.filter((other) => other.kind === item.kind),
        settings,
      ),
    ),
    ...unloadable
      .filter((file) => ofKind(file.kind) && isNamed(file.path, name))
      .map(describeUnloadable),
    ...(kind === undefined
      ? packages
          .filter(({ source }) => isSourceNamed(source, name))
          .map((installed) => describePackage(installed, items))
      : []),
    ...missing
      .filter(
        (source) =>
          (kind === undefined ||
            source.setting === 'packages' ||
            source.setting === `${kind}s`) &&
          isSourceNamed(source.value, name),
      )
      .map((source) => {
        const { file, message } = missingFinding(source);
        return `${file}\n  missing: ${message}`;
      }),
  ];
}

function describeCandidate(
  item: InventoryItem,
  rivals: Array<InventoryItem>,
  settings: SettingContext,
): string {
  const { kind, path, scope, source, status } = item;
  const { why, change } = explainStatus(item, rivals, settings);
  return [
    path,
    `  ${kind}, ${status}, ${scope}, source: ${source}`,
    `  Why: ${why}`,
    `  Change: ${change}`,
    ...(kind === 'skill' && status === 'active' && isManualSkill(path)
      ? [
          `  The model is not told about it (disable-model-invocation); run it with /skill:${item.name}.`,
        ]
      : []),
  ].join('\n');
}

function explainStatus(
  item: InventoryItem,
  rivals: Array<InventoryItem>,
  settings: SettingContext,
): { why: string; change: string } {
  switch (item.status) {
    case 'active':
      return explainActive(item, rivals);
    case 'disabled':
      return explainDisabled(item, settings);
    case 'shadowed':
      return explainShadowed(item);
    case 'untrusted':
      return {
        why: 'this project is not trusted, so pi skips what it brings.',
        change: 'run /trust in pi, then restart it.',
      };
  }
}

function explainActive(
  { kind, path, name, source, packageRoot }: InventoryItem,
  rivals: Array<InventoryItem>,
): { why: string; change: string } {
  switch (kind) {
    case 'extension':
      return {
        why: 'pi loads every enabled extension; one name does not hide another.',
        change: 'turn it off with "pi config".',
      };
    case 'skill':
    case 'prompt':
    case 'theme':
      return {
        why: `${rivals.some(({ status }) => status === 'shadowed') ? FIRST_WINS : 'no other enabled file of this name takes its place.'}${kind === 'theme' ? ' The "theme" setting picks the theme in use.' : ''}`,
        change: 'turn it off with "pi config".',
      };
    case 'agent':
      return {
        why: `a subagent extension such as pi-subagents runs agents, not pi itself.${rivals.filter(({ status }) => status === 'active').length > 1 ? ' pi-dev cannot tell which of these it keeps.' : ''}`,
        change:
          packageRoot === undefined
            ? 'edit or delete the file.'
            : `it comes with the package ${source}; remove that from "packages" in settings.json.`,
      };
    case 'mcp-server':
      return {
        why: 'it is defined here and not turned off.',
        change: `set "enabled": false for "${name}" in ${path}, or use /mcp.`,
      };
    case 'instructions':
      return {
        why:
          name === 'SYSTEM.md'
            ? "it replaces pi's default system prompt."
            : 'pi adds every instruction file that applies to the system prompt.',
        change: 'edit or delete the file.',
      };
  }
}

function explainDisabled(
  { kind, name, path, scope, source }: InventoryItem,
  { files, isProjectTrusted }: SettingContext,
): { why: string; change: string } {
  if (kind === 'mcp-server') {
    const file = (isProjectTrusted && projectOverride(files, name)) || path;
    return {
      why: `"enabled": false in ${file} turns it off.`,
      change: `set "enabled": true for it in ${file}`,
    };
  }
  const entries = files.flatMap((file) =>
    file.scope === 'user' || isProjectTrusted || scope === 'project'
      ? exclusions(file, `${kind}s`, source).map(
          (entry) => `"${entry}" in ${file.path}`,
        )
      : [],
  );
  return {
    why: `a "!" or "-" entry or a package filter in settings.json turns it off.${entries.length > 0 ? ` Entries there: ${entries.join(', ')}.` : ''}`,
    change: 'turn it on with "pi config", or remove that entry.',
  };
}

function explainShadowed({ kind, name, shadowedBy = '' }: InventoryItem): {
  why: string;
  change: string;
} {
  switch (kind) {
    case 'mcp-server':
      return {
        why: `the project's definition in ${shadowedBy} replaces it.`,
        change: `remove or rename "${name}" in ${shadowedBy}.`,
      };
    case 'instructions':
      return {
        why: `the project file ${shadowedBy} replaces it; pi does not combine them.`,
        change: `delete or rename ${shadowedBy}.`,
      };
    default:
      return {
        why: `${shadowedBy} has the same name and comes first. ${FIRST_WINS}`,
        change:
          'turn off the winner with "pi config", or give one of the two another name.',
      };
  }
}

function projectOverride(
  files: Array<SettingsFile>,
  name: string,
): string | undefined {
  const project = files.find(({ scope }) => scope === 'project');
  if (!project) {
    return undefined;
  }
  const path = join(dirname(project.path), 'mcp.json');
  const server = asObject(asObject(readJson(path).mcpServers)[name]);
  return server.enabled === false ? path : undefined;
}

function readJson(path: string): JsonObject {
  try {
    return asObject(parseJson(readFileSync(path, 'utf8')));
  } catch {
    return {};
  }
}

function exclusions(
  file: SettingsFile,
  list: string,
  source: string,
): Array<string> {
  if (file.state !== 'read') {
    return [];
  }
  const { packages } = file.value;
  const filters = (Array.isArray(packages) ? packages : []).flatMap((entry) =>
    isObject(entry) && entry.source === source ? [entry[list]] : [],
  );
  return [file.value[list], ...filters].flatMap((entries) =>
    Array.isArray(entries)
      ? entries.filter(
          (entry): entry is string =>
            typeof entry === 'string' && /^[!-]/.test(entry),
        )
      : [],
  );
}

function describeUnloadable({ kind, path, scope }: UnloadableFile): string {
  return [
    path,
    `  ${kind}, missing, ${scope}`,
    '  Why: pi finds this file but cannot load it.',
    `  Change: fix what "pi-dev check ${path}" reports.`,
  ].join('\n');
}

function describePackage(
  { source, root, scope }: InstalledPackage,
  items: Array<InventoryItem>,
): string {
  const provided = items.flatMap(({ kind, name, status, source: from }) =>
    from === source ? [`    ${kind}:${name}, ${status}`] : [],
  );
  return [
    `package ${source}`,
    `  installed, ${scope}, in ${root}`,
    ...(provided.length > 0
      ? ['  Provides:', ...provided]
      : ['  pi finds no resources in it.']),
    `  Change: turn parts off with "pi config", or remove it with "pi remove ${source}${scope === 'project' ? ' -l' : ''}".`,
  ].join('\n');
}

function isNamed(path: string, name: string): boolean {
  const file = basename(path, extname(path));
  return (
    file === name ||
    ((file === 'SKILL' || file === 'index') && basename(dirname(path)) === name)
  );
}

function isSourceNamed(source: string, name: string): boolean {
  return source
    .split(/[/\\:]/)
    .map((part) => part.replace(/(?<=.)@.*$/, ''))
    .some((part) => part === name || basename(part, extname(part)) === name);
}

function isManualSkill(path: string): boolean {
  return readFrontmatter(path)['disable-model-invocation'] === true;
}

function explainRegistered(
  { kind, name }: Query,
  session: SessionFacts,
  resources: Array<string>,
  settings: SettingContext,
): Array<string> {
  const tools =
    kind === undefined || kind === 'tool'
      ? session.tools.filter((tool) => tool.name === name)
      : [];
  const isOnlyListedAsCommand =
    (kind === 'skill' || kind === 'prompt') && resources.length === 0;
  const commands =
    kind === undefined || kind === 'command' || isOnlyListedAsCommand
      ? session.commands.filter(
          (command) =>
            isCommandNamed(command, name) &&
            (!isOnlyListedAsCommand || command.source === kind),
        )
      : [];
  return [
    ...tools.map((tool) => describeTool(tool, session, settings)),
    ...commands.map(describeCommand),
  ];
}

const isCommandNamed = ({ name }: SlashCommandInfo, wanted: string): boolean =>
  name === wanted ||
  name === `skill:${wanted}` ||
  name.replace(/:\d+$/, '') === wanted;

function describeTool(
  { name, exposure, sourceInfo }: ToolInfo,
  { activeTools, argv }: SessionFacts,
  { files, isProjectTrusted }: SettingContext,
): string {
  const lines = [
    `tool ${name}`,
    `  source: ${sourceInfo.source} (${sourceInfo.path})`,
  ];
  if (activeTools.includes(name)) {
    return [
      ...lines,
      '  Active: the model sees it.',
      sourceInfo.source === 'builtin'
        ? `  Change: add "-${name}" to "defaultTools" in settings.json, or start pi with --exclude-tools ${name}.`
        : `  Change: start pi with --exclude-tools ${name}.`,
    ].join('\n');
  }
  return [
    ...lines,
    ...describeInactive(
      name,
      exposure,
      files.filter(({ scope }) => scope === 'user' || isProjectTrusted),
      argv,
    ),
  ].join('\n');
}

function describeInactive(
  name: string,
  exposure: ToolInfo['exposure'],
  files: Array<SettingsFile>,
  argv: Array<string>,
): Array<string> {
  switch (exposure) {
    case 'hidden':
      return [
        '  Inactive: its exposure is hidden, so the model never sees it.',
        '  Change: only the extension that registers it can change that.',
      ];
    case 'codemode':
      return [
        '  Not shown to the model: its exposure is codemode, so codemode scripts call it.',
        '  Change: add "+codemode" to "defaultTools" in settings.json to turn codemode on.',
      ];
    case 'deferred':
      return [
        '  Not shown to the model: its exposure is deferred, so tool_search loads it when needed.',
        '  Change: add "+tool_search" to "defaultTools" in settings.json to turn that on.',
      ];
    default: {
      const flags = toolFlags(argv);
      return [
        '  Inactive: pi does not say why. It was registered with "defaultActive" false, "defaultTools" or a --tools flag leaves it out, or an extension turned it off.',
        ...files.flatMap((file) =>
          file.state === 'read' && file.value.defaultTools !== undefined
            ? [
                `  "defaultTools" in ${file.path}: ${JSON.stringify(file.value.defaultTools)}`,
              ]
            : [],
        ),
        ...(flags ? [`  pi was started with ${flags}.`] : []),
        `  Change: add "+${name}" to "defaultTools" in settings.json, or start pi with --tools +${name}.`,
      ];
    }
  }
}

function describeCommand({
  name,
  source,
  sourceInfo,
}: SlashCommandInfo): string {
  return [
    `command /${name}`,
    `  source: ${source} from ${sourceInfo.source} (${sourceInfo.path})`,
    '  Available: pi lists it.',
    `  Change: turn off its ${source} with "pi config".`,
  ].join('\n');
}

function toolFlags(argv: Array<string>): string {
  return argv
    .flatMap((argument, index) => {
      if (/^(?:--tools|-t|--exclude-tools|-xt)$/.test(argument)) {
        return [`${argument} ${argv[index + 1] ?? ''}`];
      }
      return /^(?:--no-tools|-nt|--no-builtin-tools|-nbt)$/.test(argument)
        ? [argument]
        : [];
    })
    .join(' ');
}

function describeUnknown(
  { name, kind }: Query,
  { items }: LoadedSetup,
  { reference }: SettingContext,
  session: SessionFacts | undefined,
): string {
  const isWanted = (candidate: QueryKind) =>
    kind === undefined || kind === candidate;
  const names = new Set([
    ...items.flatMap((item) => (isWanted(item.kind) ? [item.name] : [])),
    ...(isWanted('setting') ? reference.keys : []),
    ...(isWanted('tool')
      ? (session?.tools ?? []).map((tool) => tool.name)
      : []),
    ...(isWanted('command')
      ? (session?.commands ?? []).map((command) => command.name)
      : []),
  ]);
  const close = [...names]
    .filter(
      (candidate) =>
        closest(name, [candidate]) !== undefined ||
        (name.length > 2 && candidate.includes(name)),
    )
    .slice(0, 5);
  const flags = session && isWanted('tool') ? toolFlags(session.argv) : '';
  return [
    `Nothing here is called "${name}".`,
    close.length > 0
      ? `Close matches: ${close.join(', ')}`
      : `Searched: ${kind ?? `extensions, skills, prompts, themes, agents, MCP servers and instruction files that pi lists here, pi's settings and both settings files${session ? ', tools and commands' : ''}`}.`,
    ...(flags
      ? [
          `pi was started with ${flags}; tools left out that way are not listed.`,
        ]
      : []),
  ].join('\n');
}
