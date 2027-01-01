import { error, warning } from '../findings.ts';
import type { Finding } from '../findings.ts';
import { isObject } from '../json.ts';
import type { JsonValue } from '../json.ts';
import { findActiveRoots, listPiFiles, readIfReadable } from '../pi-files.ts';
import type { PiFile } from '../pi-files.ts';
import { readSettings } from '../settings.ts';
import { closest } from './closest.ts';
import {
  checkMarkdown,
  fieldRenamer,
  unknownKeyFindings,
} from './frontmatter.ts';
import type { MarkdownFile } from './frontmatter.ts';
import { lineAt } from './source-range.ts';
import type { SourceRange } from './source-range.ts';

export type AgentRunner = 'pi-subagents' | 'other' | 'none';

const EXAMPLE_FIELDS = new Set(['name', 'description', 'tools', 'model']);

const SUBAGENT_FIELDS = new Set([
  ...EXAMPLE_FIELDS,
  'package',
  'alias',
  'aliases',
  'excludeTools',
  'allowNestedSubagents',
  'allowedAgents',
  'fast',
  'thinking',
  'systemPromptMode',
  'inheritProjectContext',
  'inheritGlobalContext',
  'inheritSkills',
  'defaultContext',
  'async',
  'timeoutMs',
  'toolTimeoutMs',
  'acceptance',
  'acceptanceRole',
  'skill',
  'skills',
  'skillPath',
  'extensions',
  'subagentOnlyExtensions',
  'mutationTools',
  'machine',
  'launcher',
  'output',
  'outputMode',
  'outputSchema',
  'defaultReads',
  'defaultProgress',
  'interactive',
  'maxSubagentDepth',
  'toolBudget',
  'permission',
  'permissions',
  'memory',
  'runner',
]);

const FIELDS_OF_OTHER_AGENTS = new Set(['mode']);

const BUILTIN_TOOLS = new Set([
  'read',
  'bash',
  'powershell',
  'edit',
  'write',
  'grep',
  'find',
  'ls',
  'codemode',
  'tool_search',
]);

const SUGGESTED_TOOLS = [...BUILTIN_TOOLS].filter((tool) => tool.length > 2);

export function findAgentRunner(cwd: string): AgentRunner {
  const roots = findActiveRoots(cwd);
  const sources = roots.flatMap(({ dir }) => packageSources(dir));
  if (sources.some((source) => /\bpi-subagents\b/.test(source))) {
    return 'pi-subagents';
  }
  const registersRunner = roots
    .flatMap(listPiFiles)
    .some(
      ({ kind, path }) =>
        kind === 'extension' &&
        /name:\s*["']subagent["']/.test(String(readIfReadable(path) ?? '')),
    );
  return registersRunner ? 'other' : 'none';
}

export function checkAgent(
  { path }: PiFile,
  runner: AgentRunner,
): Array<Finding> {
  return checkMarkdown(path, (file) => {
    const { frontmatter, body } = file;
    const findings = ['name', 'description'].flatMap((field) =>
      typeof frontmatter[field] === 'string'
        ? []
        : [
            error(
              'agent-missing-field',
              path,
              `no ${field}, so the runner skips this agent`,
            ),
          ],
    );
    findings.push(...checkTools(path, file));
    if (!body.trim()) {
      findings.push(
        warning(
          'agent-empty',
          path,
          'empty body, so the agent has no instructions of its own',
        ),
      );
    }
    findings.push(
      ...(runner === 'other'
        ? checkExampleFormat(path, file)
        : unknownKeyFindings(
            path,
            file,
            SUBAGENT_FIELDS,
            FIELDS_OF_OTHER_AGENTS,
          )),
    );
    return findings;
  });
}

function checkTools(
  path: string,
  { frontmatter, source, fields }: MarkdownFile,
): Array<Finding> {
  const field = fields.find(({ name }) => name === 'tools');
  const tools = toolNames(frontmatter.tools);
  const starts = field ? toolStarts(source, field.value, tools) : [];
  return tools.flatMap((tool, index) => {
    const replace = (builtin: string) => {
      const start = starts[index];
      return start === undefined
        ? {}
        : {
            line: lineAt(source, start),
            fix: {
              description: `use "${builtin}"`,
              edits: [{ start, end: start + tool.length, text: builtin }],
            },
          };
    };
    if (/^[A-Z]/.test(tool)) {
      const lowercase = tool.toLowerCase();
      const isBuiltin = BUILTIN_TOOLS.has(lowercase);
      return [
        error(
          'agent-tool-name',
          path,
          `tool "${tool}" is not a pi name; built-in tools are lowercase, such as "${isBuiltin ? lowercase : 'read'}"`,
          isBuiltin ? replace(lowercase) : {},
        ),
      ];
    }
    const suggestion = BUILTIN_TOOLS.has(tool)
      ? undefined
      : closest(tool, SUGGESTED_TOOLS);
    return suggestion
      ? [
          warning(
            'agent-tool-name',
            path,
            `no built-in tool "${tool}"; did you mean "${suggestion}"? The agent starts without it unless an extension adds it`,
            replace(suggestion),
          ),
        ]
      : [];
  });
}

function toolStarts(
  source: string,
  { start, end }: SourceRange,
  tools: Array<string>,
): Array<number | undefined> {
  const value = source
    .slice(start, end)
    .replaceAll(/(?<=\s)#.*/g, (comment) => ' '.repeat(comment.length));
  let from = 0;
  return tools.map((tool) => {
    const escaped = tool.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
    const pattern = new RegExp(`(?<![\\w-])${escaped}(?![\\w-])`, 'g');
    pattern.lastIndex = from;
    const found = pattern.exec(value);
    if (!found) {
      return undefined;
    }
    from = pattern.lastIndex;
    return start + found.index;
  });
}

function checkExampleFormat(
  path: string,
  { frontmatter, source, fields }: MarkdownFile,
) {
  const rename = fieldRenamer(fields);
  const findings = fields.flatMap(({ name, key }) => {
    if (EXAMPLE_FIELDS.has(name)) {
      return [];
    }
    const suggestion = FIELDS_OF_OTHER_AGENTS.has(name)
      ? undefined
      : closest(name, EXAMPLE_FIELDS);
    return [
      warning(
        'agent-ignored-field',
        path,
        `the installed runner ignores "${name}"${suggestion ? `; did you mean "${suggestion}"?` : ''}`,
        {
          line: lineAt(source, key.start),
          ...(suggestion ? rename(key, suggestion) : null),
        },
      ),
    ];
  });
  return frontmatter.model === 'inherit'
    ? [
        ...findings,
        error(
          'agent-model-inherit',
          path,
          'remove "model: inherit"; the installed runner uses the session model when it is omitted',
        ),
      ]
    : findings;
}

function toolNames(tools: JsonValue | undefined): Array<string> {
  if (typeof tools === 'string') {
    return tools.split(',').map((tool) => tool.trim());
  }
  return Array.isArray(tools) ? tools.map(String) : [];
}

function packageSources(dir: string): Array<string> {
  const { packages } = readSettings(dir);
  return Array.isArray(packages)
    ? packages.flatMap((entry) => {
        const source = isObject(entry) ? entry.source : entry;
        return typeof source === 'string' ? [source] : [];
      })
    : [];
}
