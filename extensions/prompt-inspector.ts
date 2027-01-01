import type {
  BuildSystemPromptOptions,
  SessionProjection,
  ToolInfo,
} from '@earendil-works/pi-coding-agent';
import { closest } from './checks/closest.ts';
import { UsageError } from './commands.ts';
import { withoutCredentials } from './setup-checks.ts';
import {
  BASE_SECTIONS,
  CHARACTERS_PER_TOKEN,
  format,
  tokensIn,
} from './context-cost.ts';

export interface PromptSection {
  name: string;
  text: string;
}

export interface PromptState {
  sent: Array<PromptSection>;
  prompt: string;
  options: BuildSystemPromptOptions;
  activeTools: Array<string>;
  tools: Array<ToolInfo>;
}

export function sentSections(
  messages: SessionProjection['messages'],
): Array<PromptSection> {
  const sections = new Map<string, string>();
  const unnamed: Array<string> = [];
  for (const message of messages) {
    if (message.role !== 'system') {
      continue;
    }
    const content =
      typeof message.content === 'string'
        ? message.content
        : message.content.map(({ text }) => text).join('\n');
    if (content) {
      unnamed.push(content);
    }
    for (const [name, text] of Object.entries(message.sections ?? {})) {
      if (text === null) {
        sections.delete(name);
      } else {
        sections.set(name, text);
      }
    }
  }
  return [
    ...[...sections].map(([name, text]) => ({ name, text })),
    ...(unnamed.length > 0
      ? [{ name: 'unnamed', text: unnamed.join('\n\n') }]
      : []),
  ];
}

export function describePrompt(state: PromptState): string {
  const { sent, options, activeTools, tools } = state;
  const sections = currentSections(state);
  const skills = sections.some(({ name }) => name === 'skills')
    ? (options.skills ?? []).filter(
        ({ disableModelInvocation }) => !disableModelInvocation,
      )
    : [];
  const total = sections.reduce((sum, { text }) => sum + tokensIn(text), 0);
  return [
    sent.length > 0
      ? `The system prompt as last sent to the model: about ${format(total)} tokens.`
      : `No run has happened yet. The system prompt as it stands: about ${format(total)} tokens. Sections that extensions add when a run starts are not included yet.`,
    '',
    'Sections, in tokens:',
    ...sections.map(({ name, text }) => `- ${name}: ${format(tokensIn(text))}`),
    '',
    'Active tools:',
    ...tools
      .filter(({ name }) => activeTools.includes(name))
      .map(
        ({ name, sourceInfo: { source, path } }) =>
          `- ${name}: ${source === 'builtin' ? source : `${withoutCredentials(source)} (${path})`}`,
      ),
    ...(skills.length > 0
      ? [
          '',
          'Skills:',
          ...skills.map(
            ({ name, filePath, sourceInfo }) =>
              `- ${name}: ${withoutCredentials(sourceInfo.source)} (${filePath})`,
          ),
        ]
      : []),
    '',
    `/pi-dev prompt <section> prints one section. Estimated as ${String(CHARACTERS_PER_TOKEN)} characters per token. This is shown to you only, not sent to the model. Pi does not record a prompt that an extension replaces or rewrites for a request, so that is not shown.`,
  ].join('\n');
}

export function describeSection(state: PromptState, wanted: string): string {
  const sections = currentSections(state);
  const section = sections.find(({ name }) => name === wanted);
  if (section) {
    return section.text;
  }
  const names = sections.map(({ name }) => name);
  const suggestion = closest(wanted, names);
  throw new UsageError(
    `No section "${wanted}"${suggestion ? `; did you mean "${suggestion}"?` : '.'} Sections: ${names.join(', ')}.`,
  );
}

function currentSections({
  sent,
  prompt,
  options,
}: PromptState): Array<PromptSection> {
  return sent.length > 0 ? sent : pendingSections(prompt, options);
}

function pendingSections(
  prompt: string,
  { customPrompt, sections = {} }: BuildSystemPromptOptions,
): Array<PromptSection> {
  const names = [
    ...BASE_SECTIONS.slice(1).filter(
      (name) => !customPrompt || !['tools', 'rules', 'docs'].includes(name),
    ),
    ...Object.keys(sections),
  ];
  const found: Array<PromptSection> = [];
  let end = prompt.length;
  for (const name of names.toReversed()) {
    const start = prompt.lastIndexOf(`\n\n<${name}>\n`, end - 1);
    if (start !== -1) {
      found.unshift({ name, text: prompt.slice(start + 2, end) });
      end = start;
    }
  }
  return [{ name: 'preamble', text: prompt.slice(0, end) }, ...found];
}
