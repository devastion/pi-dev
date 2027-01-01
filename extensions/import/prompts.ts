import { join } from 'node:path';
import { warning } from '../findings.ts';
import type { Finding } from '../findings.ts';
import type { JsonObject } from '../json.ts';
import { argumentHint, mapArguments } from './arguments.ts';
import type { MappedArguments } from './arguments.ts';
import { flatMarkdownFiles } from './flat-names.ts';
import type { NamedFile } from './flat-names.ts';
import {
  claudeFeatures,
  firstLine,
  listValue,
  parseClaudeMarkdown,
  textValue,
  toMarkdown,
} from './markdown.ts';
import type { ClaudeMarkdown } from './markdown.ts';
import { emptyPlan, mergePlans } from './plan.ts';
import type { ImportPlan, ImportSource } from './plan.ts';
import { invalidFrontmatter } from './skills.ts';
import { credentialFinding, readSource } from './source-files.ts';

const KEPT_BEHAVIOR = new Set([
  'description',
  'argument-hint',
  'arguments',
  'disable-model-invocation',
]);

export function planPrompts(source: ImportSource): ImportPlan {
  const { files, findings } = flatMarkdownFiles(source, 'commands', 'prompts');
  return mergePlans(
    { ...emptyPlan(), findings },
    ...files.map((file) => planPrompt(source, file)),
  );
}

function planPrompt(source: ImportSource, file: NamedFile): ImportPlan {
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
  const { frontmatter } = markdown;
  const names = listValue(frontmatter.arguments);
  const mapped = mapArguments(markdown.body, names);
  const declaredHint = textValue(frontmatter['argument-hint']);
  const isAppended = declaredHint !== undefined && !mapped.takesArguments;
  const hint =
    declaredHint ??
    (mapped.takesArguments ? argumentHint(names, mapped.positions) : undefined);
  const body = isAppended
    ? `${mapped.body.trimEnd()}\n\nARGUMENTS: $ARGUMENTS\n`
    : mapped.body;
  const description =
    textValue(frontmatter.description) ?? firstLine(markdown.body);
  const converted: JsonObject = {
    ...(description ? { description: description.slice(0, 200) } : null),
    ...(hint ? { 'argument-hint': hint } : null),
  };
  const target = join(source.target.dir, 'prompts', `${file.name}.md`);
  return {
    ...emptyPlan(),
    conversions: [
      {
        source: file.path,
        target,
        file: { kind: 'prompt', path: target, root: source.target },
        writes: [{ path: target, content: toMarkdown(converted, body) }],
        findings: [
          ...file.findings,
          ...droppedFields(file.path, frontmatter),
          ...argumentFindings(file.path, mapped, isAppended),
          ...claudeFeatures(file.path, markdown, source.from),
        ],
      },
    ],
  };
}

function droppedFields(path: string, frontmatter: JsonObject): Array<Finding> {
  const dropped = Object.keys(frontmatter).filter(
    (field) => !KEPT_BEHAVIOR.has(field),
  );
  return dropped.length > 0
    ? [
        warning(
          'import-ignored-fields',
          path,
          `pi prompts have no ${dropped.join(', ')}, so it was left out; if the command depends on it, use a skill, a subagent or an extension`,
        ),
      ]
    : [];
}

function argumentFindings(
  path: string,
  { isRenumbered, hasEscapes, hasPiOnlySyntax }: MappedArguments,
  isAppended: boolean,
): Array<Finding> {
  return [
    ...(isRenumbered
      ? [
          warning(
            'import-argument-numbers',
            path,
            'Claude Code counts arguments from $0 and pi from $1, so the numbers moved up by one; check them, above all in a command written for a Claude Code that counted from $1',
          ),
        ]
      : []),
    ...(hasEscapes
      ? [
          warning(
            'import-argument-escape',
            path,
            String.raw`pi has no \$ escape and still replaces what follows it; reword that text`,
          ),
        ]
      : []),
    ...(hasPiOnlySyntax
      ? [
          warning(
            'import-argument-syntax',
            path,
            'pi replaces $@ and ${1}-style text that Claude Code leaves alone, such as in shell examples; reword or move them into a script',
          ),
        ]
      : []),
    ...(isAppended
      ? [
          warning(
            'import-arguments-appended',
            path,
            'uses no placeholder, and pi drops arguments then, so "ARGUMENTS: $ARGUMENTS" was added at the end; move it where it fits',
          ),
        ]
      : []),
  ];
}
