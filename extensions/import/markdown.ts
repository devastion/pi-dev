import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { prose } from '../checks/links.ts';
import { warning } from '../findings.ts';
import type { Finding } from '../findings.ts';
import { asObject, toJson } from '../json.ts';
import type { JsonObject, JsonValue } from '../json.ts';

export interface ClaudeMarkdown {
  frontmatter: JsonObject;
  body: string;
  bodyLine: number;
  isRepaired: boolean;
}

export function parseClaudeMarkdown(source: string): ClaudeMarkdown {
  const content = source.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(content);
  if (!match) {
    return { frontmatter: {}, body: content, bodyLine: 1, isRepaired: false };
  }
  const [block, yaml = ''] = match;
  return {
    frontmatter: parseYaml(yaml),
    isRepaired: !isYaml(yaml),
    body: content.slice(block.length),
    bodyLine: block.split('\n').length,
  };
}

function isYaml(yaml: string): boolean {
  try {
    parse(yaml);
    return true;
  } catch {
    return false;
  }
}

function parseYaml(yaml: string): JsonObject {
  const hinted = quoteValues(yaml, /^(argument-hint):[ \t]+(\[.*)$/gm);
  try {
    return asObject(toJson(parse(hinted)));
  } catch {
    const quoted = quoteValues(
      hinted,
      /^(description|argument-hint|when_to_use):[ \t]+(?![|>'"])(.+)$/gm,
    );
    return asObject(toJson(parse(quoted)));
  }
}

const quoteValues = (yaml: string, pattern: RegExp): string =>
  yaml.replaceAll(
    pattern,
    (_line, key: string, value: string) =>
      `${key}: ${JSON.stringify(value.trim())}`,
  );

export const toMarkdown = (frontmatter: JsonObject, body: string): string =>
  `---\n${stringify(frontmatter, { lineWidth: 0 })}---\n${body.startsWith('\n') ? '' : '\n'}${body}`;

export const slug = (name: string): string =>
  name
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .slice(0, 64)
    .replaceAll(/^-+|-+$/g, '');

export const textValue = (value: JsonValue | undefined): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

export function listValue(value: JsonValue | undefined): Array<string> {
  if (Array.isArray(value)) {
    return value.map(String);
  }
  return typeof value === 'string'
    ? (value.match(/[^\s,(]+(?:\([^)]*\))?/g) ?? [])
    : [];
}

export const firstLine = (body: string): string | undefined =>
  body
    .split('\n')
    .map((line) => line.replace(/^\s*#+\s*/, '').trim())
    .find((line) => line !== '');

export function linesMatching(
  { body, bodyLine }: ClaudeMarkdown,
  pattern: RegExp,
  text = body,
): Array<number> {
  const lines = [...text.matchAll(pattern)].map(
    ({ index }) => bodyLine + text.slice(0, index).split('\n').length - 1,
  );
  return [...new Set(lines)];
}

export function lineFinding(
  code: string,
  path: string,
  lines: Array<number>,
  message: string,
): Array<Finding> {
  const [line, ...others] = lines;
  if (line === undefined) {
    return [];
  }
  const also = others.length > 0 ? ` (also on lines ${others.join(', ')})` : '';
  return [warning(code, path, `${message}${also}`, { line })];
}

export function fileReferences(
  markdown: ClaudeMarkdown,
  dir: string,
): Array<{ target: string; line: number }> {
  const text = prose(markdown.body).replaceAll(/`[^`\n]*`/g, (code) =>
    ' '.repeat(code.length),
  );
  return [...text.matchAll(/(?<![^\s(])@([^\s`'"()<>,;]+)/g)].flatMap(
    ({ 1: reference = '', index }) => {
      const target = reference.replace(/[.:!?]+$/, '');
      const isPath =
        /^(?:\$(?:\d|ARGUMENTS)|~\/|\.{1,2}\/)|\.[A-Za-z0-9]{1,8}$/.test(
          target,
        ) ||
        (target !== '' && existsSync(join(dir, target)));
      return isPath
        ? [
            {
              target,
              line:
                markdown.bodyLine + text.slice(0, index).split('\n').length - 1,
            },
          ]
        : [];
    },
  );
}

export function claudeFeatures(
  path: string,
  markdown: ClaudeMarkdown,
  dir: string,
): Array<Finding> {
  const references = fileReferences(markdown, dir);
  return [
    ...lineFinding(
      'import-command-injection',
      path,
      linesMatching(markdown, /(?<![^\s])!`[^`\n]+`|^[ \t]*```!/gm),
      'pi does not run !`command`, so the model sees the command instead of its output; replace it with a request to run the command and use the output',
    ),
    ...lineFinding(
      'import-file-reference',
      path,
      references.map(({ line }) => line),
      `pi does not include @file contents (${[...new Set(references.map(({ target }) => `@${target}`))].join(', ')}); ask the model to read the file instead`,
    ),
    ...lineFinding(
      'import-variable',
      path,
      linesMatching(markdown, /\$\{CLAUDE_\w+\}/g),
      'pi does not fill ${CLAUDE_...} variables, so they stay as text; write paths relative to the file, or ask the model for the value',
    ),
    ...lineFinding(
      'import-claude-path',
      path,
      linesMatching(markdown, /\.claude\//g),
      'names a path under .claude/, which still points at the Claude Code copy; change it to the pi one',
    ),
  ];
}
