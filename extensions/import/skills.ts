import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { error, warning } from '../findings.ts';
import type { Finding } from '../findings.ts';
import type { JsonObject } from '../json.ts';
import {
  claudeFeatures,
  firstLine,
  lineFinding,
  linesMatching,
  listValue,
  parseClaudeMarkdown,
  slug,
  textValue,
  toMarkdown,
} from './markdown.ts';
import type { ClaudeMarkdown } from './markdown.ts';
import { alreadyLoaded, emptyPlan, isLoadedByPi, mergePlans } from './plan.ts';
import type { ImportPlan, ImportSource, Write } from './plan.ts';
import {
  childDirectories,
  listSourceFiles,
  outsideProject,
  readSource,
} from './source-files.ts';
import type { SourceFile } from './source-files.ts';

const DESCRIPTION_LIMIT = 1024;

const FIELD_NOTES: Array<[string, string, string]> = [
  [
    'allowed-tools',
    'import-allowed-tools',
    'pi ignores "allowed-tools", and never asks before a tool call; remove it, or limit tools with an extension on tool_call',
  ],
  [
    'context',
    'import-context-fork',
    'pi has no "context: fork", so the skill runs in the main conversation; use a subagent if it needs its own context',
  ],
  [
    'hooks',
    'import-hooks',
    'pi has no hooks in skills, so they do not run; write an extension for what they enforce',
  ],
  [
    'model',
    'import-model',
    'pi has no "model" in skills, so the session model is used; choose it with /model before starting the skill',
  ],
];

const IGNORED_FIELDS = [
  'agent',
  'arguments',
  'argument-hint',
  'background',
  'disallowed-tools',
  'effort',
  'paths',
  'shell',
  'user-invocable',
];

export function planSkills(source: ImportSource): ImportPlan {
  return mergePlans(
    ...childDirectories(join(source.claudeDir, 'skills')).map((dir) =>
      planSkill(source, dir),
    ),
  );
}

function planSkill(source: ImportSource, dir: string): ImportPlan {
  const path = join(dir, 'SKILL.md');
  if (!existsSync(path)) {
    return emptyPlan();
  }
  const outside = outsideProject(source, dir) ?? outsideProject(source, path);
  if (outside) {
    return { ...emptyPlan(), findings: [outside] };
  }
  if (isLoadedByPi(dir, skillFolders(source))) {
    return { ...emptyPlan(), findings: [alreadyLoaded(path)] };
  }
  const read = readSource(path);
  if ('finding' in read) {
    return { ...emptyPlan(), findings: [read.finding] };
  }
  let markdown: ClaudeMarkdown;
  try {
    markdown = parseClaudeMarkdown(read.text);
  } catch {
    return { ...emptyPlan(), findings: [invalidFrontmatter(path)] };
  }
  return convertSkill(source, dir, markdown);
}

export const invalidFrontmatter = (path: string): Finding =>
  error(
    'import-invalid-frontmatter',
    path,
    'the frontmatter is not valid YAML, so pi would not load it and it was not converted; fix it and import again',
  );

function convertSkill(
  source: ImportSource,
  dir: string,
  markdown: ClaudeMarkdown,
): ImportPlan {
  const path = join(dir, 'SKILL.md');
  const { frontmatter } = markdown;
  const name = slug(textValue(frontmatter.name) ?? basename(dir));
  const described = description(path, markdown);
  if (!name || !described.text) {
    return {
      ...emptyPlan(),
      findings: [
        warning(
          'import-skill-unnamed',
          path,
          'has no usable name or description, which pi needs to load a skill, so it was not converted; add them and import again',
        ),
      ],
    };
  }
  const clash = sharedSkillFolders(source)
    .map((folder) => join(folder, name))
    .find((folder) => existsSync(folder));
  if (clash) {
    return {
      ...emptyPlan(),
      findings: [
        warning(
          'import-name-clash',
          path,
          `pi already loads a skill of this name from ${clash} and would keep only one, so this was not converted; rename one, or delete the one you do not need`,
        ),
      ],
    };
  }
  const target = join(source.target.dir, 'skills', name);
  const listing = listSourceFiles(source, dir);
  const isRewritten =
    markdown.isRepaired ||
    described.isChanged ||
    (frontmatter.name !== undefined && frontmatter.name !== name);
  const skillFile = isRewritten
    ? toMarkdown(rewritten(frontmatter, name, described.text), markdown.body)
    : undefined;
  return {
    ...emptyPlan(),
    findings: listing.findings,
    conversions: [
      {
        source: dir,
        target,
        file: {
          kind: 'skill',
          path: join(target, 'SKILL.md'),
          root: source.target,
        },
        writes: listing.files.map((file) => toWrite(target, file, skillFile)),
        findings: [
          ...renamed(path, basename(dir), name),
          ...described.findings,
          ...fieldFindings(path, frontmatter),
          ...argumentFindings(path, markdown),
          ...claudeFeatures(path, markdown, source.from),
        ],
      },
    ],
  };
}

function toWrite(
  target: string,
  { path, name }: SourceFile,
  skillFile: string | undefined,
): Write {
  return name === 'SKILL.md' && skillFile !== undefined
    ? { path: join(target, name), content: skillFile }
    : { path: join(target, name), copyOf: path };
}

function rewritten(
  frontmatter: JsonObject,
  name: string,
  text: string,
): JsonObject {
  const { when_to_use: _merged, ...kept } = frontmatter;
  return { ...kept, name, description: text };
}

function description(
  path: string,
  { frontmatter, body }: ClaudeMarkdown,
): { text: string; isChanged: boolean; findings: Array<Finding> } {
  const declared = textValue(frontmatter.description);
  const when = textValue(frontmatter.when_to_use);
  const full = [declared ?? firstLine(body), when]
    .filter((part) => part !== undefined)
    .join(' ');
  const text = full.slice(0, DESCRIPTION_LIMIT).trim();
  const findings = [
    ...(declared
      ? []
      : [
          warning(
            'import-description',
            path,
            'had no description, which pi needs, so the first line was used; say there what the skill does and when to use it',
          ),
        ]),
    ...(full.length > DESCRIPTION_LIMIT
      ? [
          warning(
            'import-description',
            path,
            `the description was cut to ${String(DESCRIPTION_LIMIT)} characters, the limit of pi; shorten it so that nothing important is lost`,
          ),
        ]
      : []),
  ];
  return { text, isChanged: text !== declared, findings };
}

const renamed = (path: string, folder: string, name: string): Array<Finding> =>
  folder === name
    ? []
    : [
        warning(
          'import-renamed',
          path,
          `is the skill "${name}" in pi, taken from its name, because pi names are lowercase with hyphens and should match the folder; use /skill:${name}`,
        ),
      ];

function fieldFindings(path: string, frontmatter: JsonObject): Array<Finding> {
  const ignored = IGNORED_FIELDS.filter((field) => field in frontmatter);
  return [
    ...FIELD_NOTES.flatMap(([field, code, message]) =>
      field in frontmatter ? [warning(code, path, message)] : [],
    ),
    ...(ignored.length > 0
      ? [
          warning(
            'import-ignored-fields',
            path,
            `pi ignores ${ignored.join(', ')}, so the skill behaves differently there; remove them or say it in the text`,
          ),
        ]
      : []),
  ];
}

function argumentFindings(
  path: string,
  markdown: ClaudeMarkdown,
): Array<Finding> {
  const names = listValue(markdown.frontmatter.arguments).map(
    (name) => `|${name.replaceAll(/\W/g, '')}\\b`,
  );
  return lineFinding(
    'import-skill-arguments',
    path,
    linesMatching(
      markdown,
      new RegExp(String.raw`(?<!\\)\$(?:ARGUMENTS|\d+${names.join('')})`, 'g'),
    ),
    'pi does not fill argument placeholders in skills, it appends what follows /skill:name as a request; reword to "the arguments given"',
  );
}

const sharedSkillFolders = ({ cwd, isUser }: ImportSource): Array<string> => [
  join(isUser ? homedir() : cwd, '.agents', 'skills'),
];

const skillFolders = (source: ImportSource): Array<string> => [
  join(source.target.dir, 'skills'),
  ...sharedSkillFolders(source),
  join(homedir(), '.agents', 'skills'),
];
