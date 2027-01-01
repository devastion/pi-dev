import { readFileSync } from 'node:fs';
import { isMap, isNode, isScalar, parse, parseDocument } from 'yaml';
import { error, warning } from '../findings.ts';
import type { Finding } from '../findings.ts';
import { asObject, toJson } from '../json.ts';
import type { JsonObject, JsonValue } from '../json.ts';
import { closest } from './closest.ts';
import { lineAt } from './source-range.ts';
import type { SourceRange } from './source-range.ts';

export interface FrontmatterField {
  name: string;
  key: SourceRange;
  value: SourceRange;
}

export interface MarkdownFile {
  frontmatter: JsonObject;
  body: string;
  source: string;
  fields: Array<FrontmatterField>;
}

export function checkMarkdown(
  path: string,
  check: (file: MarkdownFile) => Array<Finding>,
): Array<Finding> {
  const source = readFileSync(path, 'utf8');
  const content = source.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(content);
  if (!match) {
    return check({ frontmatter: {}, body: content, source, fields: [] });
  }
  let frontmatter: JsonValue;
  try {
    frontmatter = toJson(parse(match[1] ?? ''));
  } catch (error_) {
    const reason = error_ instanceof Error ? error_.message : String(error_);
    return [
      error(
        'invalid-frontmatter',
        path,
        `invalid frontmatter: ${reason.split('\n')[0] ?? reason}`,
      ),
    ];
  }
  return check({
    frontmatter: asObject(frontmatter),
    body: content.slice(match[0].length),
    source,
    fields: frontmatterFields(source),
  });
}

export function readFrontmatter(path: string): JsonObject {
  let frontmatter: JsonObject = {};
  checkMarkdown(path, (file) => {
    ({ frontmatter } = file);
    return [];
  });
  return frontmatter;
}

export function unknownKeyFindings(
  path: string,
  { source, fields }: MarkdownFile,
  knownKeys: Set<string>,
  foreignKeys = new Set<string>(),
): Array<Finding> {
  const rename = fieldRenamer(fields);
  return fields.flatMap(({ name, key }) => {
    const suggestion =
      knownKeys.has(name) || foreignKeys.has(name)
        ? undefined
        : closest(name, knownKeys);
    return suggestion
      ? [
          warning(
            'unknown-key',
            path,
            `frontmatter key "${name}" is unknown, so pi ignores it; did you mean "${suggestion}"?`,
            {
              line: lineAt(source, key.start),
              ...rename(key, suggestion),
            },
          ),
        ]
      : [];
  });
}

export function fieldRenamer(
  fields: Array<FrontmatterField>,
): (key: SourceRange, name: string) => Pick<Finding, 'fix'> {
  const taken = new Set(fields.map((field) => field.name));
  return (key, name) => {
    if (taken.has(name)) {
      return {};
    }
    taken.add(name);
    return {
      fix: {
        description: `rename to "${name}"`,
        edits: [{ ...key, text: name }],
      },
    };
  };
}

function frontmatterFields(source: string): Array<FrontmatterField> {
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(source);
  if (!match) {
    return [];
  }
  const [opening, yaml = ''] = match;
  const offset = opening.indexOf('\n') + 1;
  const { contents } = parseDocument(yaml);
  if (!isMap(contents)) {
    return [];
  }
  const rangeOf = (node: unknown): SourceRange | undefined =>
    isNode(node) && node.range
      ? { start: offset + node.range[0], end: offset + node.range[1] }
      : undefined;
  return contents.items.flatMap((pair) => {
    const key = rangeOf(pair.key);
    const value = rangeOf(pair.value);
    return key && value && isScalar(pair.key)
      ? [{ name: String(pair.key.value), key, value }]
      : [];
  });
}
