import { join } from 'node:path';
import { findAgentRunner } from '../checks/agent.ts';
import { warning } from '../findings.ts';
import type { Finding } from '../findings.ts';
import type { JsonObject } from '../json.ts';
import { flatMarkdownFiles } from './flat-names.ts';
import type { NamedFile } from './flat-names.ts';
import {
  claudeFeatures,
  listValue,
  parseClaudeMarkdown,
  slug,
  textValue,
  toMarkdown,
} from './markdown.ts';
import type { ClaudeMarkdown } from './markdown.ts';
import { emptyPlan, mergePlans } from './plan.ts';
import type { ImportPlan, ImportSource } from './plan.ts';
import { invalidFrontmatter } from './skills.ts';
import { credentialFinding, readSource } from './source-files.ts';

const PI_TOOLS = new Map([
  ['Read', 'read'],
  ['Write', 'write'],
  ['Edit', 'edit'],
  ['MultiEdit', 'edit'],
  ['Bash', 'bash'],
  ['PowerShell', 'powershell'],
  ['Grep', 'grep'],
  ['Glob', 'find'],
  ['LS', 'ls'],
]);

const MAPPED_FIELDS = new Set([
  'name',
  'description',
  'tools',
  'disallowedTools',
  'model',
  'skills',
  'background',
]);

interface MappedTools {
  tools: Array<string>;
  unmapped: Array<string>;
  narrowed: Array<string>;
}

export function planAgents(source: ImportSource): ImportPlan {
  const { files, findings } = flatMarkdownFiles(source, 'agents', 'agents');
  const plan = mergePlans(
    { ...emptyPlan(), findings },
    ...files.map((file) => planAgent(source, file)),
  );
  const [first] = plan.conversions;
  return first && findAgentRunner(source.cwd) === 'none'
    ? {
        ...plan,
        findings: [
          ...plan.findings,
          warning(
            'import-no-agent-runner',
            join(source.target.dir, 'agents'),
            'no subagent runner is installed, so pi never reads these agents; install one with "pi install npm:pi-subagents"',
          ),
        ],
      }
    : plan;
}

function planAgent(source: ImportSource, file: NamedFile): ImportPlan {
  const read = readSource(file.path);
  if ('finding' in read) {
    return { ...emptyPlan(), findings: [read.finding] };
  }
  const credential = credentialFinding(file.path, read.text);
  if (credential) {
    return { ...emptyPlan(), findings: [credential] };
  }
  let markdown: ClaudeMarkdown;
  try {
    markdown = parseClaudeMarkdown(read.text);
  } catch {
    return { ...emptyPlan(), findings: [invalidFrontmatter(file.path)] };
  }
  const { frontmatter, body } = markdown;
  const name = textValue(frontmatter.name);
  const description = textValue(frontmatter.description);
  if (!name || !description) {
    return skipped(
      'import-agent-incomplete',
      file.path,
      'has no name and description, so neither Claude Code nor a pi runner loads it, and it was not converted; add both and import again',
    );
  }
  const declared = listValue(frontmatter.tools).filter((tool) => tool !== '*');
  const allowed = mapTools(declared);
  if (declared.length > 0 && allowed.tools.length === 0) {
    return skipped(
      'import-agent-tools',
      file.path,
      `pi has none of its tools (${declared.join(', ')}), and without a list it would get every tool, so it was not converted; write the agent by hand with the tools it needs`,
    );
  }
  const denied = mapTools(listValue(frontmatter.disallowedTools));
  const excluded = denied.tools.flatMap(toExcluded);
  const skills = listValue(frontmatter.skills).map(slug);
  const converted: JsonObject = {
    name,
    description,
    ...(allowed.tools.length > 0 ? { tools: allowed.tools.join(', ') } : null),
    ...(excluded.length > 0 ? { excludeTools: excluded.join(', ') } : null),
    ...(skills.length > 0 ? { skills: skills.join(', ') } : null),
    ...(frontmatter.background === true ? { async: true } : null),
  };
  const target = join(source.target.dir, 'agents', `${file.name}.md`);
  return {
    ...emptyPlan(),
    conversions: [
      {
        source: file.path,
        target,
        file: { kind: 'agent', path: target, root: source.target },
        writes: [{ path: target, content: toMarkdown(converted, body) }],
        findings: [
          ...file.findings,
          ...toolFindings(file.path, allowed, denied),
          ...fieldFindings(file.path, frontmatter),
          ...claudeFeatures(file.path, markdown, source.from),
        ],
      },
    ],
  };
}

const skipped = (code: string, path: string, message: string): ImportPlan => ({
  ...emptyPlan(),
  findings: [warning(code, path, message)],
});

function mapTools(declared: Array<string>): MappedTools {
  const mapped: MappedTools = { tools: [], unmapped: [], narrowed: [] };
  for (const entry of declared) {
    const [, name = entry, specifier] = /^([^(]+)(\(.*\))?$/.exec(entry) ?? [];
    const tool = PI_TOOLS.get(name) ?? mcpTool(name);
    if (!tool) {
      mapped.unmapped.push(entry);
      continue;
    }
    if (specifier) {
      mapped.narrowed.push(entry);
    }
    if (!mapped.tools.includes(tool)) {
      mapped.tools.push(tool);
    }
  }
  return mapped;
}

function mcpTool(name: string): string | undefined {
  const [, server, tool] = /^mcp__(.+?)(?:__(.+))?$/.exec(name) ?? [];
  if (!server) {
    return undefined;
  }
  return tool && tool !== '*' ? `mcp:${server}/${tool}` : `mcp:${server}`;
}

function toExcluded(tool: string): Array<string> {
  if (!tool.startsWith('mcp:')) {
    return [tool];
  }
  const [server = '', name] = tool.slice('mcp:'.length).split('/');
  return name
    ? [`mcp__${server}__${name}`.replaceAll(/[^A-Za-z0-9_]/g, '_')]
    : [];
}

function toolFindings(
  path: string,
  allowed: MappedTools,
  denied: MappedTools,
): Array<Finding> {
  const unmapped = [
    ...allowed.unmapped,
    ...denied.unmapped,
    ...denied.tools.filter((tool) => toExcluded(tool).length === 0),
  ];
  return [
    ...(unmapped.length > 0
      ? [
          warning(
            'import-agent-tools',
            path,
            `pi has no tool for ${unmapped.join(', ')}, so it was left out; add an extension or MCP tool that does the same, if the agent needs it`,
          ),
        ]
      : []),
    ...(allowed.narrowed.length > 0
      ? [
          warning(
            'import-agent-tool-scope',
            path,
            `pi cannot limit a tool to some calls, so the agent gets all of it instead of ${allowed.narrowed.join(', ')}; guard it with an extension on tool_call`,
          ),
        ]
      : []),
    ...(allowed.tools.some((tool) => tool.startsWith('mcp:'))
      ? [
          warning(
            'import-agent-mcp',
            path,
            'its mcp: tools work only when a server of that name is in the mcp.json of pi; check with "pi mcp list"',
          ),
        ]
      : []),
  ];
}

function fieldFindings(path: string, frontmatter: JsonObject): Array<Finding> {
  const { model } = frontmatter;
  const dropped = Object.keys(frontmatter).filter(
    (field) => !MAPPED_FIELDS.has(field),
  );
  return [
    ...(typeof model === 'string' && model !== 'inherit'
      ? [
          warning(
            'import-model',
            path,
            `the model "${model}" is a Claude Code name, so it was left out and the agent uses the session model; add a "provider/id" model if it needs another`,
          ),
        ]
      : []),
    ...(dropped.length > 0
      ? [
          warning(
            'import-ignored-fields',
            path,
            `pi-subagents has no matching ${dropped.join(', ')}, so it was left out; check its docs/agents.md for what the agent still needs`,
          ),
        ]
      : []),
  ];
}
