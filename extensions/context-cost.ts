import type {
  BuildSystemPromptOptions,
  ToolInfo,
} from '@earendil-works/pi-coding-agent';
import type { PromptSection } from './prompt-inspector.ts';
import { withoutCredentials } from './setup-checks.ts';

export const CHARACTERS_PER_TOKEN = 4;
const SKILL_MARKUP = 100;
const LARGEST = 10;

export const BASE_SECTIONS = [
  'preamble',
  'tools',
  'rules',
  'docs',
  'addendum',
  'project_context',
  'skills',
  'model',
  'cwd',
];

interface Item {
  label: string;
  source: string;
  tokens: number;
}

export function describeContextCost(
  options: BuildSystemPromptOptions,
  tools: Array<ToolInfo>,
  sent: Array<PromptSection>,
): string {
  const items = [
    ...toolItems(options, tools),
    ...skillItems(options),
    ...textItems(options),
    ...runTimeItems(options, sent),
  ].toSorted((a, b) => b.tokens - a.tokens);
  const bySource = [...new Set(items.map(({ source }) => source))]
    .map((source) => {
      const group = items.filter((item) => item.source === source);
      return { source, count: group.length, tokens: sum(group) };
    })
    .toSorted((a, b) => b.tokens - a.tokens);
  return [
    `Every request carries about ${format(sum(items))} tokens of tools, skills and instructions.`,
    '',
    'By source:',
    ...bySource.map(
      ({ source, count, tokens }) =>
        `- ${format(tokens)}: ${source}, ${String(count)} item${count === 1 ? '' : 's'}`,
    ),
    '',
    'Largest:',
    ...items
      .slice(0, LARGEST)
      .map(
        ({ label, source, tokens }) =>
          `- ${format(tokens)}: ${label} (${source})`,
      ),
    '',
    `Estimated as ${String(CHARACTERS_PER_TOKEN)} characters per token. ${
      sent.length > 0
        ? "Sections added when a run starts are counted as last sent. Not included: pi's own instructions and the conversation."
        : "Not included: pi's own instructions, sections that extensions add when a run starts, such as the list of MCP servers, which appear here after the first run, and the conversation."
    }`,
  ].join('\n');
}

function toolItems(
  {
    selectedTools = [],
    hiddenTools = [],
    toolSnippets = {},
    toolGuidelines = {},
    customPrompt,
  }: BuildSystemPromptOptions,
  tools: Array<ToolInfo>,
): Array<Item> {
  return tools.flatMap(({ name, description, parameters, sourceInfo }) =>
    selectedTools.includes(name) && !hiddenTools.includes(name)
      ? [
          {
            label: `tool ${name}`,
            source: withoutCredentials(sourceInfo.source),
            tokens: tokensIn(
              name,
              description,
              JSON.stringify(parameters),
              ...(customPrompt
                ? []
                : [toolSnippets[name] ?? '', ...(toolGuidelines[name] ?? [])]),
            ),
          },
        ]
      : [],
  );
}

function skillItems({
  skills = [],
  selectedTools = [],
}: BuildSystemPromptOptions): Array<Item> {
  if (!selectedTools.includes('read') && !selectedTools.includes('bash')) {
    return [];
  }
  return skills.flatMap(
    ({ name, description, filePath, sourceInfo, disableModelInvocation }) =>
      disableModelInvocation
        ? []
        : [
            {
              label: `skill ${name}`,
              source: withoutCredentials(sourceInfo.source),
              tokens: tokensIn(
                name,
                description,
                filePath,
                ' '.repeat(SKILL_MARKUP),
              ),
            },
          ],
  );
}

function textItems({
  contextFiles = [],
  customPrompt,
  appendSystemPrompt,
  sections = {},
}: BuildSystemPromptOptions): Array<Item> {
  const texts: Array<[string, string | undefined]> = [
    ...contextFiles.map(({ path, content }): [string, string] => [
      path,
      content,
    ]),
    ['SYSTEM.md or --system-prompt', customPrompt],
    ['APPEND_SYSTEM.md or --append-system-prompt', appendSystemPrompt],
    ...Object.entries(sections).map(([name, content]): [string, string] => [
      `section ${name}`,
      content,
    ]),
  ];
  return texts.flatMap(([label, text]) =>
    text ? [{ label, source: 'instructions', tokens: tokensIn(text) }] : [],
  );
}

function runTimeItems(
  { sections = {} }: BuildSystemPromptOptions,
  sent: Array<PromptSection>,
): Array<Item> {
  return sent.flatMap(({ name, text }) =>
    BASE_SECTIONS.includes(name) || Object.hasOwn(sections, name)
      ? []
      : [
          {
            label: `section ${name}`,
            source: 'sections added when a run starts',
            tokens: tokensIn(text),
          },
        ],
  );
}

export const tokensIn = (...texts: Array<string>): number =>
  Math.ceil(texts.join('').length / CHARACTERS_PER_TOKEN);

const sum = (items: Array<Item>): number =>
  items.reduce((total, { tokens }) => total + tokens, 0);

export const format = (tokens: number): string => tokens.toLocaleString('en');
