import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { error, warning } from '../findings.ts';
import type { Finding } from '../findings.ts';
import { asObject, parseJson } from '../json.ts';
import type { JsonObject, JsonValue } from '../json.ts';
import { contextFilesIn } from '../pi-files.ts';
import { fileReferences, lineFinding } from './markdown.ts';
import { emptyPlan, mergePlans } from './plan.ts';
import type { ImportPlan, ImportSource } from './plan.ts';
import { isSecretText, USER_OPTION } from './secrets.ts';
import { outsideProject, readSource } from './source-files.ts';

const HOOK_EVENTS = new Map([
  ['PreToolUse', 'tool_call, which can block the call'],
  ['PermissionRequest', 'tool_call, which can block the call'],
  ['PostToolUse', 'tool_result'],
  ['PostToolUseFailure', 'tool_result'],
  ['PostToolBatch', 'turn_end'],
  ['UserPromptSubmit', 'input'],
  ['UserPromptExpansion', 'input'],
  ['SessionStart', 'session_start'],
  ['SessionEnd', 'session_shutdown'],
  ['Stop', 'agent_before_settle, which can ask for one more turn'],
  ['PreCompact', 'session_before_compact'],
  ['PostCompact', 'session_compact'],
]);

const PERMISSION_LISTS: Array<[string, string]> = [
  ['deny', 'an extension on tool_call can block these calls'],
  ['ask', 'an extension on tool_call can ask with ctx.ui.confirm'],
  ['allow', 'pi does not ask before a tool call, so nothing is needed'],
];

const PERMISSION_KEYS: Array<[string, string]> = [
  ['defaultMode', 'pi has no permission modes'],
  ['additionalDirectories', 'pi does not limit tools to folders'],
];

export interface ClaudeSettings {
  plan: ImportPlan;
  disabledServers: Set<string>;
}

export function readClaudeSettings(source: ImportSource): ClaudeSettings {
  const disabledServers = new Set<string>();
  const findings: Array<Finding> = [];
  const names = source.isUser ? [] : ['settings.json', 'settings.local.json'];
  for (const path of names.map((name) => join(source.claudeDir, name))) {
    if (!existsSync(path)) {
      continue;
    }
    const outside = outsideProject(source, path);
    const read = outside ? { finding: outside } : readSource(path);
    if ('finding' in read) {
      findings.push(read.finding);
      continue;
    }
    let settings: JsonObject;
    try {
      settings = asObject(parseJson(read.text));
    } catch {
      findings.push(
        error(
          'import-invalid-json',
          path,
          'is not valid JSON, so its hooks and permissions are not listed; fix it and import again',
        ),
      );
      continue;
    }
    for (const name of strings(settings.disabledMcpjsonServers)) {
      disabledServers.add(name);
    }
    findings.push(
      ...hookFindings(path, asObject(settings.hooks)),
      ...permissionFindings(path, asObject(settings.permissions)),
    );
  }
  return { plan: { ...emptyPlan(), findings }, disabledServers };
}

function hookFindings(path: string, hooks: JsonObject): Array<Finding> {
  return Object.entries(hooks).flatMap(([event, groups]) => {
    const replacement = HOOK_EVENTS.get(event);
    return objects(groups).map(({ matcher }) =>
      warning(
        'import-hook',
        path,
        `the ${event} hook${typeof matcher === 'string' && matcher ? ` for "${matcher}"` : ''} is not converted and will not run in pi; ${
          replacement
            ? `write an extension on ${replacement}`
            : 'pi has no matching event'
        }`,
      ),
    );
  });
}

function permissionFindings(
  path: string,
  permissions: JsonObject,
): Array<Finding> {
  return [
    ...PERMISSION_LISTS.flatMap(([key, replacement]) => {
      const rules = strings(permissions[key]).map(hideSecret);
      return rules.length > 0
        ? [
            warning(
              'import-permission',
              path,
              `permissions.${key} is not converted: ${rules.join(', ')}. In pi ${replacement}`,
            ),
          ]
        : [];
    }),
    ...PERMISSION_KEYS.flatMap(([key, replacement]) =>
      permissions[key] === undefined
        ? []
        : [
            warning(
              'import-permission',
              path,
              `permissions.${key} is not converted: ${replacement}, so nothing replaces it`,
            ),
          ],
    ),
  ];
}

const hideSecret = (rule: string): string =>
  isSecretText(rule) || USER_OPTION.test(rule)
    ? `${rule.replace(/\(.*$/s, '')}(hidden, it looks like it holds a credential)`
    : rule;

const strings = (value: JsonValue | undefined): Array<string> =>
  Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];

const objects = (value: JsonValue | undefined): Array<JsonObject> =>
  Array.isArray(value) ? value.map(asObject) : [];

export function planInstructions(source: ImportSource): ImportPlan {
  return source.isUser
    ? userInstructions(source)
    : mergePlans(projectInstructions(source), unreadInstructions(source));
}

function userInstructions({ claudeDir, target }: ImportSource): ImportPlan {
  const path = join(claudeDir, 'CLAUDE.md');
  if (!existsSync(path)) {
    return emptyPlan();
  }
  return {
    ...emptyPlan(),
    findings: [
      warning(
        'import-instructions-unread',
        path,
        `pi does not read this folder; add what you want pi to know to ${join(target.dir, 'AGENTS.md')}`,
      ),
      ...importFindings(path, claudeDir),
    ],
  };
}

function projectInstructions({ from }: ImportSource): ImportPlan {
  const files = contextFilesIn(from);
  const claude = files.find((path) => basename(path).startsWith('CLAUDE.'));
  if (!claude) {
    return emptyPlan();
  }
  const [loaded = claude] = files;
  return loaded === claude
    ? {
        ...emptyPlan(),
        kept: [`${claude} stays as it is: pi reads it when started in ${from}`],
        findings: importFindings(claude, from),
      }
    : {
        ...emptyPlan(),
        findings: [
          warning(
            'import-instructions-unread',
            claude,
            `pi reads ${basename(loaded)} from this folder instead; move what is only here into it`,
          ),
        ],
      };
}

function unreadInstructions({ from, claudeDir }: ImportSource): ImportPlan {
  const unread = [
    join(claudeDir, 'CLAUDE.md'),
    join(from, 'CLAUDE.local.md'),
    join(claudeDir, 'rules'),
  ].filter((path) => existsSync(path));
  return {
    ...emptyPlan(),
    findings: unread.map((path) =>
      warning(
        'import-instructions-unread',
        path,
        'pi does not read this; move what pi should know into AGENTS.md, or into a skill if it applies only to some files',
      ),
    ),
  };
}

function importFindings(path: string, dir: string): Array<Finding> {
  const read = readSource(path);
  if ('finding' in read) {
    return [read.finding];
  }
  const references = fileReferences(
    { frontmatter: {}, body: read.text, bodyLine: 1, isRepaired: false },
    dir,
  );
  return lineFinding(
    'import-instructions-import',
    path,
    references.map(({ line }) => line),
    `pi does not resolve @imports (${[...new Set(references.map(({ target }) => `@${target}`))].join(', ')}), so the model never sees those files; copy what matters into the file, or name the file and ask the model to read it`,
  );
}
